'use strict';
/**
 * 專案檔與方案檔的「最小改動」編輯
 *
 * 原則：不把整份 XML 解析後重新輸出，只在文字上插入或刪除需要的那幾行，
 * 保留原本的縮排、換行（CRLF/LF）、屬性順序與註解；讀寫時保留編碼與 BOM。
 * 這樣改過的 .vbproj / .sln 拿回 Visual Studio 開啟沒有問題，Git 差異也只有那幾行。
 */
const fsp = require('fs/promises');
const path = require('path');
const crypto = require('crypto');
const enc = require('./encoding');

// ------------------------------------------------------------------ 讀寫（保留編碼）

async function readDoc(file) {
  const buf = await fsp.readFile(file);
  const d = enc.decodeFile(buf);
  return { text: d.text, encoding: d.encoding, bom: d.bom, eol: d.eol };
}

async function writeDoc(file, doc, text) {
  const out = enc.encodeFile(text, doc.encoding, doc.bom);
  await fsp.writeFile(file, out.buffer);
}

/** 讀檔 → 修改 → 有變更才寫回 */
async function editFile(file, fn) {
  const doc = await readDoc(file);
  const next = fn(doc.text, doc);
  if (next !== doc.text) await writeDoc(file, doc, next);
  return next !== doc.text;
}

// ------------------------------------------------------------------ 共用

function detectEol(text) {
  return /\r\n/.test(text) ? '\r\n' : '\n';
}

/** 專案檔的縮排單位（例如兩個空白） */
function detectIndent(text) {
  const m = text.match(/^([ \t]+)<(PropertyGroup|ItemGroup|Import|Target)\b/m);
  return m ? m[1] : '  ';
}

const xmlEsc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const xmlUnesc = (s) => String(s).replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

/** 專案檔內的路徑一律用反斜線 */
function msPath(p) {
  return String(p).replace(/\//g, '\\');
}

function newGuid() {
  return crypto.randomUUID().toUpperCase();
}

// ------------------------------------------------------------------ MSBuild 項目

/**
 * 找出所有 ItemGroup 與其中的項目（含在原文中的位置）
 */
function scanItems(text) {
  const groups = [];
  const groupRe = /^([ \t]*)<ItemGroup\b([^>]*)>([\s\S]*?)^([ \t]*)<\/ItemGroup>[ \t]*(\r?\n)?/gm;
  let g;
  while ((g = groupRe.exec(text))) {
    const bodyStart = g.index + g[0].indexOf('>') + 1;
    const group = {
      start: g.index,
      end: g.index + g[0].length,
      bodyStart,
      bodyEnd: g.index + g[0].lastIndexOf('</ItemGroup>') - g[4].length,
      attrs: g[2],
      conditional: /\bCondition\s*=/.test(g[2]),
      items: [],
    };
    const body = text.slice(group.bodyStart, group.bodyEnd);
    const itemRe = /^([ \t]*)<([\w.]+)\b([^>]*?)(\/>|>([\s\S]*?)<\/\2\s*>)[ \t]*(\r?\n)?/gm;
    let it;
    while ((it = itemRe.exec(body))) {
      const attrs = {};
      for (const a of it[3].matchAll(/([\w:]+)\s*=\s*"([^"]*)"/g)) attrs[a[1]] = xmlUnesc(a[2]);
      const meta = {};
      if (it[5]) for (const m of it[5].matchAll(/<([\w.]+)\b[^>]*>([\s\S]*?)<\/\1\s*>/g)) meta[m[1]] = xmlUnesc(m[2].trim());
      group.items.push({
        type: it[2],
        attrs,
        meta,
        include: attrs.Include ?? attrs.Update ?? attrs.Remove ?? null,
        start: group.bodyStart + it.index,
        end: group.bodyStart + it.index + it[0].length,
        raw: it[0],
        indent: it[1],
      });
    }
    groups.push(group);
  }
  return groups;
}

/** 依副檔名決定舊式專案的項目類型（同 Visual Studio 預設） */
function defaultItemType(file) {
  const ext = path.extname(file).toLowerCase();
  if (['.vb', '.cs', '.fs'].includes(ext)) return 'Compile';
  if (ext === '.resx') return 'EmbeddedResource';
  if (ext === '.xaml') return 'Page';
  if (['.ts', '.tsx'].includes(ext)) return 'TypeScriptCompile';
  return 'None';
}

function itemText(item, ind, eol) {
  const inc = xmlEsc(msPath(item.include));
  const metas = Object.entries(item.meta || {}).filter(([, v]) => v != null && v !== '');
  const attrs = Object.entries(item.attrs || {})
    .map(([k, v]) => ` ${k}="${xmlEsc(v)}"`)
    .join('');
  const attrName = item.attrName || 'Include';
  if (!metas.length) return `${ind}${ind}<${item.type} ${attrName}="${inc}"${attrs} />${eol}`;
  return (
    `${ind}${ind}<${item.type} ${attrName}="${inc}"${attrs}>${eol}` +
    metas.map(([k, v]) => `${ind}${ind}${ind}<${k}>${xmlEsc(v)}</${k}>${eol}`).join('') +
    `${ind}${ind}</${item.type}>${eol}`
  );
}

/**
 * 加入項目（已存在就略過）
 * @param {string} text 專案檔內容
 * @param {Array<{type:string, include:string, meta?:object, attrs?:object}>} items
 */
function addItems(text, items) {
  for (const item of items) text = addItem(text, item);
  return text;
}

function addItem(text, item) {
  const eol = detectEol(text);
  const ind = detectIndent(text);
  const incKey = msPath(item.include).toLowerCase();
  const groups = scanItems(text);
  const attrName = item.attrName || 'Include';
  for (const g of groups) {
    for (const it of g.items) {
      if (it.type === item.type && it.attrs[attrName] != null && msPath(it.attrs[attrName]).toLowerCase() === incKey) return text;
    }
  }
  const line = itemText(item, ind, eol);
  // 找同類型項目所在的 ItemGroup（不帶 Condition），依字母順序插入
  const target = groups.find((g) => !g.conditional && g.items.some((it) => it.type === item.type));
  if (target) {
    const same = target.items.filter((it) => it.type === item.type);
    const after = same.find((it) => (it.include || '').toLowerCase() > incKey);
    let pos;
    if (after) pos = after.start;
    else {
      const last = same[same.length - 1];
      pos = last.end;
      if (!/\n$/.test(text.slice(last.start, last.end))) {
        // 最後一個項目後面沒有換行（少見）
        return text.slice(0, pos) + eol + line.replace(new RegExp(`${eol}$`), '') + text.slice(pos);
      }
    }
    return text.slice(0, pos) + line + text.slice(pos);
  }
  // 沒有同類型的項目：新增一個 ItemGroup，放在最後一個 ItemGroup 後面，或 </Project> 之前的 Import 前面
  const block = `${ind}<ItemGroup>${eol}${line}${ind}</ItemGroup>${eol}`;
  const uncond = groups.filter((g) => !g.conditional);
  if (uncond.length) {
    const last = uncond[uncond.length - 1];
    return text.slice(0, last.end) + block + text.slice(last.end);
  }
  const imp = text.match(/^[ \t]*<Import\b[^>]*Project="[^"]*\.(targets)"[^>]*\/>[ \t]*\r?\n/m);
  if (imp) return text.slice(0, imp.index) + block + text.slice(imp.index);
  const endIdx = text.search(/^[ \t]*<\/Project>/m);
  if (endIdx < 0) throw new Error('專案檔沒有 </Project> 結尾');
  return text.slice(0, endIdx) + block + text.slice(endIdx);
}

/** 刪除符合條件的項目；變空的 ItemGroup 一併刪除 */
function removeItems(text, predicate) {
  const groups = scanItems(text);
  const spans = [];
  for (const g of groups) {
    const removed = g.items.filter(predicate);
    if (!removed.length) continue;
    if (removed.length === g.items.length && !/\S/.test(stripItems(text, g))) spans.push([g.start, g.end]);
    else for (const it of removed) spans.push([it.start, it.end]);
  }
  spans.sort((a, b) => b[0] - a[0]);
  for (const [s, e] of spans) text = text.slice(0, s) + text.slice(e);
  return text;
}

/** ItemGroup 內除了項目之外的內容（例如註解）；有內容就不刪除整個群組 */
function stripItems(text, g) {
  let body = text.slice(g.bodyStart, g.bodyEnd);
  for (const it of [...g.items].reverse()) body = body.slice(0, it.start - g.bodyStart) + body.slice(it.end - g.bodyStart);
  return body;
}

/**
 * 改名 / 搬移：把 Include、Update、Remove 與 DependentUpon 中的舊路徑換成新路徑
 * @param {string} oldRel 舊的相對路徑（檔案或資料夾，資料夾時連同底下的項目）
 * @param {string} newRel 新的相對路徑
 */
function renameItems(text, oldRel, newRel) {
  const oldP = msPath(oldRel).replace(/\\$/, '');
  const newP = msPath(newRel).replace(/\\$/, '');
  const oldL = oldP.toLowerCase();
  const oldName = path.win32.basename(oldP);
  const newName = path.win32.basename(newP);
  const oldDir = path.win32.dirname(oldP).toLowerCase();
  const sameDir = oldDir === path.win32.dirname(newP).toLowerCase();
  const groups = scanItems(text);
  const edits = [];
  for (const g of groups) {
    for (const it of g.items) {
      let raw = it.raw;
      // 屬性
      raw = raw.replace(/\b(Include|Update|Remove)="([^"]*)"/g, (all, k, v) => {
        const val = xmlUnesc(v);
        const parts = val.split(';').map((p) => {
          const pl = p.toLowerCase();
          if (pl === oldL || pl === oldL + '\\') return newP + (p.endsWith('\\') ? '\\' : '');
          if (pl.startsWith(oldL + '\\')) return newP + p.slice(oldP.length);
          return p;
        });
        return `${k}="${xmlEsc(parts.join(';'))}"`;
      });
      // DependentUpon：值是同一資料夾內的檔名
      const itDir = it.include ? path.win32.dirname(msPath(it.include)).toLowerCase() : null;
      if (sameDir && itDir === oldDir) {
        raw = raw.replace(/<DependentUpon>([^<]*)<\/DependentUpon>/g, (all, v) =>
          xmlUnesc(v).toLowerCase() === oldName.toLowerCase() ? `<DependentUpon>${xmlEsc(newName)}</DependentUpon>` : all
        );
      }
      if (raw !== it.raw) edits.push([it.start, it.end, raw]);
    }
  }
  edits.sort((a, b) => b[0] - a[0]);
  for (const [s, e, r] of edits) text = text.slice(0, s) + r + text.slice(e);
  return text;
}

/** 檔案加進資料夾後，該資料夾（與上層）的 <Folder Include> 不再需要 */
function removeFolderItemsFor(text, fileRel) {
  const parts = msPath(fileRel).split('\\').slice(0, -1);
  const dirs = new Set();
  for (let i = 1; i <= parts.length; i++) dirs.add(parts.slice(0, i).join('\\').toLowerCase());
  return removeItems(text, (it) => it.type === 'Folder' && dirs.has(msPath(it.include || '').replace(/\\$/, '').toLowerCase()));
}

/** 專案檔是否為 SDK 型 */
function isSdkProject(text) {
  return /<Project\b[^>]*\bSdk\s*=/.test(text) || /<Sdk\b[^>]*Name=/.test(text) || /<Import\b[^>]*\bSdk\s*=/.test(text);
}

function projectGuidOf(text) {
  const m = text.match(/<ProjectGuid>\s*\{?([0-9A-Fa-f-]{36})\}?\s*<\/ProjectGuid>/);
  return m ? m[1].toUpperCase() : null;
}

// ------------------------------------------------------------------ .sln

const SLN_TYPE = {
  folder: '2150E333-8FDC-42A3-9474-1A3956D46DE8',
  vb: 'F184B08F-C81C-45F6-A57F-5ABD9991F28F',
  vbSdk: '778DAE3C-4631-46EA-AA77-85C1314464D9',
  cs: 'FAE04EC0-301F-11D3-BF4B-00C04F79EFBC',
  csSdk: '9A19103F-16F7-4668-BE54-9A1E7A4F7556',
  fs: 'F2A71F9B-5D33-465A-A702-920D77279786',
  fsSdk: '6EC3EE1D-3C4E-46DD-8F32-0CC8E7565705',
  node: '9092AA53-FB77-4645-B42D-1CCCA6BD08BD',
  php: 'A0786B88-2ADB-4C21-ABE8-AA2D79766269',
};

function slnTypeFor(projFile, sdk) {
  const ext = path.extname(projFile).toLowerCase();
  if (ext === '.vbproj') return sdk ? SLN_TYPE.vbSdk : SLN_TYPE.vb;
  if (ext === '.csproj') return sdk ? SLN_TYPE.csSdk : SLN_TYPE.cs;
  if (ext === '.fsproj') return sdk ? SLN_TYPE.fsSdk : SLN_TYPE.fs;
  if (ext === '.njsproj') return SLN_TYPE.node;
  if (ext === '.phpproj') return SLN_TYPE.php;
  return SLN_TYPE.csSdk;
}

function slnConfigs(text) {
  const m = text.match(/GlobalSection\(SolutionConfigurationPlatforms\)[^\n]*\n([\s\S]*?)\s*EndGlobalSection/);
  if (!m) return [];
  return [...m[1].matchAll(/^\s*([^=\r\n]+?)\s*=/gm)].map((x) => x[1]);
}

/** 在 Global 區段內的某個 GlobalSection 尾端加入幾行；沒有該區段就建立 */
function appendToGlobalSection(text, name, when, lines, eol) {
  const re = new RegExp(`^([ \\t]*)GlobalSection\\(${name}\\)[^\\n]*\\n([\\s\\S]*?)^([ \\t]*)EndGlobalSection`, 'm');
  const m = text.match(re);
  if (m) {
    const pos = m.index + m[0].length - m[0].split(/\r?\n/).pop().length;
    return text.slice(0, pos) + lines.map((l) => `\t\t${l}${eol}`).join('') + text.slice(pos);
  }
  const block = `\tGlobalSection(${name}) = ${when}${eol}` + lines.map((l) => `\t\t${l}${eol}`).join('') + `\tEndGlobalSection${eol}`;
  // 放在 SolutionProperties 前面（VS 的順序），否則 EndGlobal 前面
  const props = text.search(/^[ \t]*GlobalSection\((SolutionProperties|ExtensibilityGlobals)\)/m);
  const nested = name === 'NestedProjects' ? -1 : text.search(/^[ \t]*GlobalSection\(NestedProjects\)/m);
  const at = nested >= 0 ? nested : props >= 0 ? props : text.search(/^[ \t]*EndGlobal\b/m);
  if (at < 0) return text;
  return text.slice(0, at) + block + text.slice(at);
}

function ensureGlobal(text, eol) {
  if (/^Global\s*$/m.test(text)) return text;
  return text.replace(/\s*$/, '') + eol + `Global${eol}EndGlobal${eol}`;
}

/**
 * 方案加入專案（.sln）
 * @param {{name:string, relPath:string, typeGuid:string, guid?:string, parentGuid?:string}} p
 * @returns {{text:string, guid:string}}
 */
function slnAddProject(text, p) {
  const eol = detectEol(text);
  const guid = (p.guid || newGuid()).toUpperCase();
  if (new RegExp(`"\\{${guid}\\}"`, 'i').test(text)) return { text, guid };
  text = ensureGlobal(text, eol);
  const block = `Project("{${p.typeGuid}}") = "${p.name}", "${msPath(p.relPath)}", "{${guid}}"${eol}EndProject${eol}`;
  const g = text.search(/^Global\s*$/m);
  text = text.slice(0, g) + block + text.slice(g);
  if (p.typeGuid !== SLN_TYPE.folder) {
    let configs = slnConfigs(text);
    if (!configs.length) {
      configs = ['Debug|Any CPU', 'Release|Any CPU'];
      text = appendToGlobalSection(text, 'SolutionConfigurationPlatforms', 'preSolution', configs.map((c) => `${c} = ${c}`), eol);
    }
    const lines = [];
    for (const c of configs) {
      const [cfg] = c.split('|');
      lines.push(`{${guid}}.${c}.ActiveCfg = ${cfg}|Any CPU`, `{${guid}}.${c}.Build.0 = ${cfg}|Any CPU`);
    }
    text = appendToGlobalSection(text, 'ProjectConfigurationPlatforms', 'postSolution', lines, eol);
  }
  if (p.parentGuid) text = appendToGlobalSection(text, 'NestedProjects', 'preSolution', [`{${guid}} = {${p.parentGuid.toUpperCase()}}`], eol);
  return { text, guid };
}

/** 從方案移除專案（或方案資料夾）；連同組態與巢狀設定 */
function slnRemoveProject(text, guid) {
  guid = guid.toUpperCase();
  const blockRe = new RegExp(`^Project\\("\\{[^}]+\\}"\\)\\s*=\\s*"[^"]*"\\s*,\\s*"[^"]*"\\s*,\\s*"\\{${guid}\\}"[\\s\\S]*?^EndProject[ \\t]*\\r?\\n`, 'mi');
  text = text.replace(blockRe, '');
  text = text.replace(new RegExp(`^[ \\t]*\\{${guid}\\}[^\\r\\n]*\\r?\\n`, 'gmi'), ''); // 組態行、巢狀（子）
  text = text.replace(new RegExp(`^[ \\t]*\\{[0-9A-F-]+\\}\\s*=\\s*\\{${guid}\\}[ \\t]*\\r?\\n`, 'gmi'), ''); // 巢狀（父）
  // 變空的 NestedProjects 區段一併移除
  text = text.replace(/^[ \t]*GlobalSection\(NestedProjects\)[^\r\n]*\r?\n[ \t]*EndGlobalSection[ \t]*\r?\n/m, '');
  return text;
}

/** 方案資料夾內的專案 GUID（移除資料夾時一起處理） */
function slnChildren(text, parentGuid) {
  const m = text.match(/GlobalSection\(NestedProjects\)[^\n]*\n([\s\S]*?)EndGlobalSection/);
  if (!m) return [];
  return [...m[1].matchAll(/\{([0-9A-Fa-f-]+)\}\s*=\s*\{([0-9A-Fa-f-]+)\}/g)].filter((x) => x[2].toUpperCase() === parentGuid.toUpperCase()).map((x) => x[1].toUpperCase());
}

function slnRenameProject(text, guid, newName) {
  return text.replace(new RegExp(`^(Project\\("\\{[^}]+\\}"\\)\\s*=\\s*")[^"]*("\\s*,\\s*"[^"]*"\\s*,\\s*"\\{${guid}\\}")`, 'mi'), `$1${newName}$2`);
}

// .slnx（XML）
function slnxAddProject(text, relPath, folderName) {
  const eol = detectEol(text);
  const p = relPath.replace(/\\/g, '/');
  if (new RegExp(`Path="${p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"`, 'i').test(text)) return text;
  if (folderName) {
    const fname = `/${folderName.replace(/^\/|\/$/g, '')}/`;
    const fre = new RegExp(`^([ \\t]*)<Folder Name="${fname.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"\\s*>`, 'm');
    const m = text.match(fre);
    if (m) {
      const pos = m.index + m[0].length;
      return text.slice(0, pos) + `${eol}${m[1]}  <Project Path="${p}" />` + text.slice(pos);
    }
  }
  const end = text.search(/^[ \t]*<\/Solution>/m);
  return text.slice(0, end) + `  <Project Path="${p}" />${eol}` + text.slice(end);
}

function slnxRemoveProject(text, relPath) {
  const p = relPath.replace(/\\/g, '/').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return text.replace(new RegExp(`^[ \\t]*<Project Path="${p}"[^>]*?(\\/>|>[\\s\\S]*?<\\/Project>)[ \\t]*\\r?\\n`, 'mi'), '');
}

function slnxAddFolder(text, name) {
  const eol = detectEol(text);
  const end = text.search(/^[ \t]*<\/Solution>/m);
  return text.slice(0, end) + `  <Folder Name="/${name}/" />${eol}` + text.slice(end);
}

// ------------------------------------------------------------------ 參考與套件（MSBuild）

function addReference(text, name, hintPath) {
  return addItem(text, { type: 'Reference', include: name, meta: hintPath ? { HintPath: msPath(hintPath) } : {} });
}

function addProjectReference(text, relPath, name, guid) {
  const meta = {};
  if (!isSdkProject(text)) {
    if (guid) meta.Project = `{${guid.toLowerCase()}}`;
    meta.Name = name;
  }
  return addItem(text, { type: 'ProjectReference', include: relPath, meta });
}

function addPackageReference(text, id, version) {
  // 已有同名套件：只改版本
  const groups = scanItems(text);
  for (const g of groups) {
    for (const it of g.items) {
      if (it.type === 'PackageReference' && (it.attrs.Include || '').toLowerCase() === id.toLowerCase()) {
        let raw = it.raw;
        if (/\bVersion="[^"]*"/.test(raw)) raw = raw.replace(/\bVersion="[^"]*"/, `Version="${xmlEsc(version)}"`);
        else if (/<Version>[^<]*<\/Version>/.test(raw)) raw = raw.replace(/<Version>[^<]*<\/Version>/, `<Version>${xmlEsc(version)}</Version>`);
        return text.slice(0, it.start) + raw + text.slice(it.end);
      }
    }
  }
  return addItem(text, { type: 'PackageReference', include: id, attrs: version ? { Version: version } : {} });
}

function removeReference(text, type, name) {
  const key = name.toLowerCase();
  return removeItems(text, (it) => {
    if (it.type !== type) return false;
    const inc = (it.attrs.Include || '').toLowerCase();
    if (type === 'Reference') return inc.split(',')[0].trim() === key;
    if (type === 'ProjectReference') return inc === msPath(name).toLowerCase() || path.win32.basename(inc).replace(/\.[^.]+$/, '') === key;
    return inc === key;
  });
}

// ------------------------------------------------------------------ 其他專案格式的相依性

/** package.json / composer.json：照原本的縮排重新輸出（npm 本身也是這樣） */
function editJsonDeps(text, section, name, version, remove = false) {
  const indent = (text.match(/^([ \t]+)"/m) || [, '  '])[1];
  const eol = detectEol(text);
  const obj = JSON.parse(text.replace(/^﻿/, ''));
  if (remove) {
    for (const s of [section, 'dependencies', 'devDependencies', 'peerDependencies', 'require', 'require-dev']) if (obj[s]) delete obj[s][name];
  } else {
    obj[section] = obj[section] || {};
    obj[section][name] = version;
    // 依名稱排序（npm / composer 的慣例）
    obj[section] = Object.fromEntries(Object.entries(obj[section]).sort(([a], [b]) => a.localeCompare(b)));
  }
  const out = JSON.stringify(obj, null, indent).replace(/\n/g, eol);
  return out + (/\r?\n$/.test(text) ? eol : '');
}

/** pom.xml：在 <dependencies> 結尾前插入 */
function pomAddDependency(text, groupId, artifactId, version, scope) {
  const eol = detectEol(text);
  const exists = new RegExp(`<groupId>\\s*${groupId.replace(/\./g, '\\.')}\\s*</groupId>\\s*<artifactId>\\s*${artifactId}\\s*</artifactId>`);
  if (exists.test(text)) return text;
  // 專案層級的 <dependencies>（不是 dependencyManagement 裡的）
  const dm = text.indexOf('<dependencyManagement>');
  const dmEnd = text.indexOf('</dependencyManagement>');
  const re = /^([ \t]*)<\/dependencies>/gm;
  let m;
  let target = null;
  while ((m = re.exec(text))) {
    if (dm >= 0 && m.index > dm && m.index < dmEnd) continue;
    target = m;
  }
  const ind = target ? target[1] : '    ';
  const unit = (text.match(/^([ \t]+)<modelVersion>/m) || [, '    '])[1];
  const di = ind + unit;
  const dep =
    `${di}<dependency>${eol}${di}${unit}<groupId>${groupId}</groupId>${eol}${di}${unit}<artifactId>${artifactId}</artifactId>${eol}` +
    (version ? `${di}${unit}<version>${version}</version>${eol}` : '') +
    (scope && scope !== 'compile' ? `${di}${unit}<scope>${scope}</scope>${eol}` : '') +
    `${di}</dependency>${eol}`;
  if (target) return text.slice(0, target.index) + dep + text.slice(target.index);
  const end = text.search(/^[ \t]*<\/project>/m);
  return text.slice(0, end) + `${unit}<dependencies>${eol}${dep.replace(new RegExp(`^${di}`, 'gm'), unit + unit)}${unit}</dependencies>${eol}` + text.slice(end);
}

function pomRemoveDependency(text, groupId, artifactId) {
  const re = new RegExp(`^[ \\t]*<dependency>\\s*<groupId>\\s*${groupId.replace(/\./g, '\\.')}\\s*</groupId>\\s*<artifactId>\\s*${artifactId}\\s*</artifactId>[\\s\\S]*?</dependency>[ \\t]*\\r?\\n`, 'm');
  return text.replace(re, '');
}

/** build.gradle：在 dependencies { } 區塊結尾前加一行 */
function gradleAddDependency(text, config, coord, kts) {
  const eol = detectEol(text);
  const line = kts ? `${config}("${coord}")` : `${config} '${coord}'`;
  if (text.includes(coord)) return text;
  const m = text.match(/^([ \t]*)dependencies\s*\{[\s\S]*?^\1\}/m);
  if (m) {
    const closeIdx = m.index + m[0].lastIndexOf('}');
    const lineStart = text.lastIndexOf('\n', closeIdx) + 1;
    return text.slice(0, lineStart) + `${m[1]}    ${line}${eol}` + text.slice(lineStart);
  }
  return text.replace(/\s*$/, '') + `${eol}${eol}dependencies {${eol}    ${line}${eol}}${eol}`;
}

function gradleRemoveDependency(text, coordPrefix) {
  const esc = coordPrefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return text.replace(new RegExp(`^[ \\t]*\\w+\\s*\\(?\\s*['"]${esc}(:[^'"]*)?['"]\\s*\\)?[ \\t]*\\r?\\n`, 'm'), '');
}

module.exports = {
  readDoc,
  writeDoc,
  editFile,
  scanItems,
  defaultItemType,
  addItems,
  addItem,
  removeItems,
  renameItems,
  removeFolderItemsFor,
  isSdkProject,
  projectGuidOf,
  msPath,
  newGuid,
  SLN_TYPE,
  slnTypeFor,
  slnAddProject,
  slnRemoveProject,
  slnRenameProject,
  slnChildren,
  slnxAddProject,
  slnxRemoveProject,
  slnxAddFolder,
  addReference,
  addProjectReference,
  addPackageReference,
  removeReference,
  editJsonDeps,
  pomAddDependency,
  pomRemoveDependency,
  gradleAddDependency,
  gradleRemoveDependency,
};
