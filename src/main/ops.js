'use strict';
/**
 * 方案總管的檔案與專案操作（第 4 階段）
 * 檔案系統操作完成後，同步更新專案檔 / 方案檔 / 套件清單（只改需要的那幾行）。
 *
 * project 參數（由前端傳入，描述檔案所屬的專案）：
 *   { path: 專案檔或 package.json 等, dir, sdk, lang, kind: undefined(MSBuild)|'maven'|'gradle'|'npm'|'composer', rootNamespace }
 */
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const picomatch = require('picomatch');
const pe = require('./projectEdit');
const tpl = require('./templates');
const enc = require('./encoding');
const solution = require('./solution');

const SYNC_SKIP_DIRS = new Set(['bin', 'obj', '.vs', '.git', '.svn', '.hg', '.idea', 'node_modules', 'packages', 'TestResults']);
const SYNC_SKIP_FILES = /(\.(?:user|suo|vspscc|vssscc|sln|slnx)|\.DS_Store|Thumbs\.db|desktop\.ini)$/i;
const SYNC_NON_FILE_ITEMS = new Set([
  'Reference', 'ProjectReference', 'PackageReference', 'Import', 'BootstrapperPackage', 'Service', 'WCFMetadata',
  'WCFMetadataStorage', 'COMReference', 'COMFileReference', 'Analyzer', 'ProjectCapability', 'SupportedPlatform',
  'InternalsVisibleTo', 'Using', 'FrameworkReference', 'DotNetCliToolReference', 'PackageVersion', 'AssemblyAttribute',
  'ProjectConfiguration', 'WebReferences', 'WebReferenceUrl', 'CodeAnalysisDependentAssemblyPaths', 'PublishFile',
  'ClCompile_', 'Protobuf_', 'Watch', 'TrimmerRootAssembly', 'RuntimeHostConfigurationOption',
]);
const SYNC_FILE_ITEM_TYPES = new Set(['Compile', 'Content', 'None', 'TypeScriptCompile', 'EmbeddedResource', 'Page']);
const SYNC_MAX_FILES = 20000;

const exists = (p) => fs.existsSync(p);

function isMsbuild(project) {
  return !!(project && project.path && solution.PROJECT_EXT[path.extname(project.path).toLowerCase()]);
}
/** 舊式專案：每個檔案都要寫進專案檔 */
function oldStyle(project) {
  return isMsbuild(project) && !project.sdk;
}
function relTo(project, abs) {
  return pe.msPath(path.relative(project.dir, abs));
}

function validateName(name) {
  if (!name || !name.trim()) throw new Error('名稱不可空白');
  if (/[\\/:*?"<>|]/.test(name)) throw new Error('名稱不可包含 \\ / : * ? " < > |');
  if (name === '.' || name === '..') throw new Error('名稱不正確');
}

async function writeNewFile(file, content, bom) {
  if (exists(file)) throw new Error(`「${path.basename(file)}」已經存在`);
  await fsp.mkdir(path.dirname(file), { recursive: true });
  await fsp.writeFile(file, enc.encodeFile(content, 'utf8', bom).buffer);
}

/** 檔名在 Windows / macOS 不分大小寫；只改大小寫時要經過暫存名稱 */
async function safeRename(from, to) {
  if (from === to) return;
  if (from.toLowerCase() === to.toLowerCase()) {
    const tmp = `${from}.__fvs_tmp__`;
    await fsp.rename(from, tmp);
    await fsp.rename(tmp, to);
    return;
  }
  if (exists(to)) throw new Error(`「${path.basename(to)}」已經存在`);
  await fsp.mkdir(path.dirname(to), { recursive: true });
  try {
    await fsp.rename(from, to);
  } catch (e) {
    if (e.code !== 'EXDEV') throw e;
    await fsp.cp(from, to, { recursive: true });
    await fsp.rm(from, { recursive: true });
  }
}

// ------------------------------------------------------------------ 命名空間 / Java 套件

function namespaceFor(project, dir) {
  if (!project) return null;
  if (isMsbuild(project)) {
    const root = project.rootNamespace || path.basename(project.path, path.extname(project.path));
    const rel = path.relative(project.dir, dir);
    const parts = rel ? rel.split(path.sep).filter((p) => p && p !== '..') : [];
    return [root, ...parts].map((p) => p.replace(/[^\w]/g, '_').replace(/^(\d)/, '_$1')).join('.');
  }
  return null;
}

/** 依資料夾位置推算 Java 套件名稱（src/main/java/com/abc → com.abc） */
function javaPackageFor(dir) {
  const norm = dir.split(path.sep).join('/');
  const m = norm.match(/\/src\/(?:main|test)\/(?:java|kotlin)(?:\/(.*))?$/);
  if (!m) return null;
  return m[1] ? m[1].split('/').join('.') : '';
}

/** 依副檔名找出相依檔：Form1.vb → Form1.Designer.vb、Form1.resx */
function dependentsOf(file) {
  const ext = path.extname(file).toLowerCase();
  if (!['.vb', '.cs'].includes(ext)) return [];
  const dir = path.dirname(file);
  const base = path.basename(file, path.extname(file));
  let names = [];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  const out = [];
  for (const n of names) {
    const l = n.toLowerCase();
    const b = base.toLowerCase();
    if (l === `${b}.designer${ext}` || l === `${b}.resx` || (l.startsWith(`${b}.`) && l.endsWith('.resx') && /^\w{2}(-\w{2,4})?\.resx$/.test(l.slice(b.length + 1)))) {
      out.push(path.join(dir, n));
    }
  }
  return out;
}

/** 檔案改名後，同步類別名稱（VB：Class / Module / Interface；C#、Java：class / interface / enum / record） */
async function renameTypeInFile(file, oldName, newName) {
  if (!exists(file) || oldName === newName) return;
  const ext = path.extname(file).toLowerCase();
  const doc = await pe.readDoc(file);
  let t = doc.text;
  const esc = oldName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (ext === '.vb') {
    t = t.replace(new RegExp(`\\b(Class|Module|Interface|Structure|Enum)(\\s+)${esc}\\b`, 'gi'), `$1$2${newName}`);
  } else if (['.cs', '.java', '.kt'].includes(ext)) {
    t = t.replace(new RegExp(`\\b(class|interface|enum|record|struct)(\\s+)${esc}\\b`, 'g'), `$1$2${newName}`);
    // 建構函式
    t = t.replace(new RegExp(`(\\b(?:public|private|protected|internal)\\s+)${esc}(\\s*\\()`, 'g'), `$1${newName}$2`);
  } else return;
  if (t !== doc.text) await pe.writeDoc(file, doc, t);
}

/** Java 檔案搬到另一個套件資料夾後，更新 package 宣告 */
async function updateJavaPackage(file, pkg) {
  if (pkg == null || !/\.(java|kt)$/i.test(file)) return;
  const doc = await pe.readDoc(file);
  let t;
  if (/^\s*package\s+[\w.]+\s*;?/m.test(doc.text)) {
    t = pkg ? doc.text.replace(/^(\s*package\s+)[\w.]+(\s*;?)/m, `$1${pkg}$2`) : doc.text.replace(/^\s*package\s+[\w.]+\s*;?[ \t]*\r?\n(\r?\n)?/m, '');
  } else if (pkg) {
    t = `package ${pkg};${doc.eol}${doc.eol}${doc.text}`;
  } else return;
  if (t !== doc.text) await pe.writeDoc(file, doc, t);
}

// ------------------------------------------------------------------ 新增

async function newItem({ dir, template, name, project }) {
  const t = tpl.ITEM_TEMPLATES.find((x) => x.id === template);
  if (!t) throw new Error('沒有這個範本');
  let base = (t.fixedName ? t.name : name || '').trim();
  if (t.ext && base.toLowerCase().endsWith(t.ext.toLowerCase())) base = base.slice(0, -t.ext.length);
  validateName(base);
  const files = tpl.renderItem(template, { name: base, namespace: namespaceFor(project, dir), pkg: javaPackageFor(dir) });
  for (const f of files) if (exists(path.join(dir, f.name))) throw new Error(`「${f.name}」已經存在`);
  for (const f of files) await writeNewFile(path.join(dir, f.name), f.content, f.bom);
  if (oldStyle(project)) {
    await pe.editFile(project.path, (text) => {
      for (const f of files) {
        const rel = relTo(project, path.join(dir, f.name));
        text = pe.addItem(text, { type: (f.item && f.item.type) || pe.defaultItemType(f.name), include: rel, meta: f.item && f.item.meta });
      }
      return pe.removeFolderItemsFor(text, relTo(project, path.join(dir, files[0].name)));
    });
  }
  const main = files.find((f) => f.main) || files[0];
  return { created: files.map((f) => path.join(dir, f.name)), main: path.join(dir, main.name) };
}

async function newFolder({ dir, name, project }) {
  validateName(name);
  const p = path.join(dir, name);
  if (exists(p)) throw new Error(`「${name}」已經存在`);
  await fsp.mkdir(p, { recursive: true });
  if (oldStyle(project)) await pe.editFile(project.path, (t) => pe.addItem(t, { type: 'Folder', include: relTo(project, p) + '\\' }));
  return { created: [p] };
}

// ------------------------------------------------------------------ 改名 / 搬移

async function renamePath({ path: from, newName, project }) {
  validateName(newName);
  const dir = path.dirname(from);
  const to = path.join(dir, newName);
  if (from === to) return { renamed: [] };
  const st = await fsp.stat(from);
  const pairs = [[from, to]];
  // Form1.vb → MainForm.vb 時，Form1.Designer.vb、Form1.resx 跟著改
  if (st.isFile()) {
    const oldBase = path.basename(from, path.extname(from));
    const newBase = path.basename(to, path.extname(to));
    if (path.extname(from).toLowerCase() === path.extname(to).toLowerCase() && oldBase !== newBase) {
      for (const dep of dependentsOf(from)) {
        const depName = path.basename(dep);
        pairs.push([dep, path.join(dir, newBase + depName.slice(oldBase.length))]);
      }
    }
  }
  for (const [a, b] of pairs) if (exists(b) && a.toLowerCase() !== b.toLowerCase()) throw new Error(`「${path.basename(b)}」已經存在`);
  for (const [a, b] of pairs) await safeRename(a, b);

  // 類別名稱
  if (st.isFile()) {
    const oldBase = path.basename(from, path.extname(from));
    const newBase = path.basename(to, path.extname(to));
    if (/^[A-Za-z_]\w*$/.test(newBase)) for (const [, b] of pairs) if (/\.(vb|cs|java|kt)$/i.test(b)) await renameTypeInFile(b, oldBase, newBase);
  }
  if (isMsbuild(project)) {
    await pe.editFile(project.path, (t) => {
      for (const [a, b] of pairs) t = pe.renameItems(t, relTo(project, a), relTo(project, b));
      return t;
    });
  }
  return { renamed: pairs };
}

/** 剪下 / 貼上：搬到另一個資料夾（同一個專案內） */
async function movePaths({ sources, targetDir, project }) {
  const pairs = [];
  for (const src of sources) {
    if (path.dirname(src) === targetDir) continue;
    if (targetDir === src || targetDir.startsWith(src + path.sep)) throw new Error('不能把資料夾搬到它自己的子資料夾');
    const list = [src, ...((await fsp.stat(src)).isFile() ? dependentsOf(src) : [])];
    for (const a of list) if (!pairs.some(([x]) => x === a)) pairs.push([a, path.join(targetDir, path.basename(a))]);
  }
  for (const [, b] of pairs) if (exists(b)) throw new Error(`目的資料夾已經有「${path.basename(b)}」`);
  for (const [a, b] of pairs) await safeRename(a, b);
  const pkg = javaPackageFor(targetDir);
  for (const [, b] of pairs) if (pkg != null) await updateJavaPackage(b, pkg);
  if (isMsbuild(project)) {
    await pe.editFile(project.path, (t) => {
      for (const [a, b] of pairs) t = pe.renameItems(t, relTo(project, a), relTo(project, b));
      if (oldStyle(project) && pairs.length) t = pe.removeFolderItemsFor(t, relTo(project, pairs[0][1]));
      return t;
    });
  }
  return { renamed: pairs };
}

/**
 * Java 套件改名：資料夾搬移、package 宣告、整個專案的 import
 * @param {{srcRoot:string, oldPkg:string, newPkg:string, projectDir:string}} o
 */
async function renameJavaPackage({ srcRoot, oldPkg, newPkg, projectDir }) {
  if (!/^[a-zA-Z_][\w]*(\.[a-zA-Z_][\w]*)*$/.test(newPkg)) throw new Error('套件名稱不正確（例如 com.abc.mes.dao）');
  const fromDir = path.join(srcRoot, ...oldPkg.split('.'));
  const toDir = path.join(srcRoot, ...newPkg.split('.'));
  if (exists(toDir) && fs.readdirSync(toDir).some((n) => /\.(java|kt)$/i.test(n))) throw new Error(`套件 ${newPkg} 已經存在`);
  const files = fs.readdirSync(fromDir).filter((n) => fs.statSync(path.join(fromDir, n)).isFile());
  await fsp.mkdir(toDir, { recursive: true });
  const pairs = [];
  for (const n of files) {
    const a = path.join(fromDir, n);
    const b = path.join(toDir, n);
    await safeRename(a, b);
    pairs.push([a, b]);
    await updateJavaPackage(b, newPkg);
  }
  // 舊資料夾空了就移除
  try {
    if (!fs.readdirSync(fromDir).length) await fsp.rmdir(fromDir);
  } catch {
    /* 忽略 */
  }
  // 專案內所有 Java 檔的 import
  const esc = oldPkg.replace(/\./g, '\\.');
  const re = new RegExp(`^(\\s*import\\s+(?:static\\s+)?)${esc}(\\.[\\w*]+\\s*;)`, 'gm');
  const walk = async (d) => {
    for (const e of await fsp.readdir(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) {
        if (!['target', 'build', 'node_modules', '.git', '.gradle'].includes(e.name)) await walk(p);
      } else if (/\.(java|kt)$/i.test(e.name)) {
        const doc = await pe.readDoc(p);
        const t = doc.text.replace(re, `$1${newPkg}$2`);
        if (t !== doc.text) await pe.writeDoc(p, doc, t);
      }
    }
  };
  await walk(projectDir || srcRoot);
  return { renamed: pairs };
}

// ------------------------------------------------------------------ 刪除 / 排除 / 加入

/**
 * @param {{paths:string[], project:any, mode:'trash'|'exclude'}} o
 * @param {(p:string)=>Promise<void>} trash 丟到垃圾桶（由 Electron 提供）
 */
async function deletePaths({ paths, project, mode }, trash) {
  const all = new Set(paths);
  // 刪除 Form1.vb 時一併處理 Form1.Designer.vb、Form1.resx
  for (const p of paths) if (exists(p) && fs.statSync(p).isFile()) for (const d of dependentsOf(p)) all.add(d);
  if (mode === 'trash') {
    for (const p of all) if (exists(p)) await trash(p);
  }
  if (isMsbuild(project)) {
    const rels = [...all].map((p) => relTo(project, p).toLowerCase().replace(/\\$/, ''));
    await pe.editFile(project.path, (t) =>
      pe.removeItems(t, (it) => {
        const inc = pe.msPath(it.include || '').toLowerCase().replace(/\\$/, '');
        if (!inc || ['Reference', 'ProjectReference', 'PackageReference', 'Import'].includes(it.type)) return false;
        return rels.some((r) => inc === r || inc.startsWith(r + '\\'));
      })
    );
  }
  return { removed: [...all] };
}

/** 「加入至專案」：顯示所有檔案時，把不在專案中的檔案加進舊式專案檔 */
async function includeInProject({ paths, project }) {
  if (!oldStyle(project)) return { added: [] };
  const files = [];
  const walk = (p) => {
    const st = fs.statSync(p);
    if (st.isDirectory()) {
      const kids = fs.readdirSync(p).filter((n) => !['bin', 'obj', '.vs'].includes(n));
      if (!kids.length) files.push({ dir: p });
      for (const n of kids) walk(path.join(p, n));
    } else files.push({ file: p });
  };
  for (const p of paths) walk(p);
  await pe.editFile(project.path, (t) => {
    for (const f of files) {
      if (f.dir) t = pe.addItem(t, { type: 'Folder', include: relTo(project, f.dir) + '\\' });
      else {
        const rel = relTo(project, f.file);
        const meta = {};
        // Form1.Designer.vb / Form1.resx 自動設定 DependentUpon
        const m = path.basename(f.file).match(/^(.+?)(\.Designer)?\.(vb|cs|resx)$/i);
        if (m && (m[2] || m[3].toLowerCase() === 'resx')) {
          const parentName = ['vb', 'cs'].map((x) => `${m[1]}.${x}`).find((n) => exists(path.join(path.dirname(f.file), n)));
          if (parentName) meta.DependentUpon = parentName;
        }
        t = pe.addItem(t, { type: pe.defaultItemType(f.file), include: rel, meta });
        t = pe.removeFolderItemsFor(t, rel);
      }
    }
    return t;
  });
  return { added: files.map((f) => f.file || f.dir) };
}

/** 加入現有項目：資料夾外的檔案先複製進來 */
async function addExisting({ files, targetDir, project }) {
  const created = [];
  for (const f of files) {
    let dest = f;
    if (path.resolve(path.dirname(f)).toLowerCase() !== path.resolve(targetDir).toLowerCase()) {
      dest = path.join(targetDir, path.basename(f));
      if (exists(dest)) throw new Error(`「${path.basename(dest)}」已經存在`);
      await fsp.copyFile(f, dest);
    }
    created.push(dest);
  }
  await includeInProject({ paths: created, project });
  return { created };
}

/** 加入現有的資料夾：將選取的資料夾複製進目標目錄，舊式專案同時寫入專案檔 */
async function addExistingFolders({ folders, targetDir, project }) {
  const created = [];
  const normTarget = path.resolve(targetDir);
  for (const src of folders) {
    const normSrc = path.resolve(src);
    if (normTarget === normSrc || normTarget.toLowerCase().startsWith((normSrc + path.sep).toLowerCase())) {
      throw new Error(`無法將資料夾「${path.basename(normSrc)}」複製到自己內部`);
    }
    let dest = normSrc;
    if (path.resolve(path.dirname(normSrc)).toLowerCase() !== normTarget.toLowerCase()) {
      dest = path.join(normTarget, path.basename(normSrc));
      if (exists(dest)) throw new Error(`「${path.basename(dest)}」已經存在`);
      await fsp.cp(normSrc, dest, { recursive: true });
    }
    created.push(dest);
  }
  await includeInProject({ paths: created, project });
  return { created };
}

/**
 * 自動同步資料夾內容：掃描專案資料夾，將磁碟上尚未關聯進專案檔的檔案與空資料夾補進專案。
 * 預設略過 bin / obj / node_modules / .git / .vs 等建置與隱藏目錄，以及專案檔本身與系統暫存檔。
 */
async function syncProjectFolder({ project }) {
  if (!project || !project.dir || !exists(project.dir)) throw new Error('找不到專案資料夾');
  if (!oldStyle(project)) return { synced: false, autoManaged: true, addedFiles: [], addedFolders: [] };
  if (!exists(project.path)) throw new Error('找不到專案檔');

  const doc = await pe.readDoc(project.path);
  const groups = pe.scanItems(doc.text);
  const existingFiles = new Set();
  const existingFolders = new Set();
  const dirsWithFiles = new Set();
  const wildcardMatchers = [];
  const extTypeCounts = new Map();

  const markAncestors = (msRel) => {
    const parts = msRel.split('\\').slice(0, -1);
    for (let i = 1; i <= parts.length; i++) dirsWithFiles.add(parts.slice(0, i).join('\\').toLowerCase());
  };

  for (const g of groups) {
    for (const it of g.items) {
      if (SYNC_NON_FILE_ITEMS.has(it.type) || !it.attrs.Include) continue;
      for (const rawInc of String(it.attrs.Include).split(';').map((s) => s.trim()).filter(Boolean)) {
        if (/^\$\(/.test(rawInc)) continue;
        const norm = pe.msPath(rawInc).replace(/^\.\\+/, '').replace(/\\+$/, '');
        if (!norm) continue;
        if (/[*?]/.test(norm)) {
          wildcardMatchers.push(picomatch(norm.replace(/\\/g, '/'), { nocase: true, dot: true }));
          continue;
        }
        const key = norm.toLowerCase();
        if (it.type === 'Folder') {
          existingFolders.add(key);
        } else {
          existingFiles.add(key);
          markAncestors(norm);
          if (SYNC_FILE_ITEM_TYPES.has(it.type)) {
            const ext = path.extname(norm).toLowerCase();
            if (ext) {
              let map = extTypeCounts.get(ext);
              if (!map) {
                map = new Map();
                extTypeCounts.set(ext, map);
              }
              map.set(it.type, (map.get(it.type) || 0) + 1);
            }
          }
        }
      }
    }
  }

  const selfName = path.basename(project.path).toLowerCase();
  const projExt = path.extname(project.path).toLowerCase();
  const filesToAdd = [];
  const emptyDirsToAdd = [];
  let scanned = 0;

  const walk = (dir, rel = '', depth = 0) => {
    if (scanned >= SYNC_MAX_FILES || depth > 30) return false;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return false;
    }
    let hasValidChild = false;
    for (const e of entries) {
      if (scanned >= SYNC_MAX_FILES) break;
      if (e.isSymbolicLink()) continue;
      const abs = path.join(dir, e.name);
      const childRel = rel ? `${rel}\\${e.name}` : e.name;
      if (e.isDirectory()) {
        if (SYNC_SKIP_DIRS.has(e.name) || e.name.startsWith('.')) continue;
        hasValidChild = true;
        const childHasContent = walk(abs, childRel, depth + 1);
        if (!childHasContent) {
          const key = childRel.toLowerCase();
          if (!existingFolders.has(key) && !dirsWithFiles.has(key)) {
            emptyDirsToAdd.push({ abs, rel: childRel });
          }
        }
      } else if (e.isFile()) {
        if (SYNC_SKIP_FILES.test(e.name)) continue;
        if (!rel && e.name.toLowerCase() === selfName) continue;
        hasValidChild = true;
        scanned++;
        const key = childRel.toLowerCase();
        const posixRel = childRel.replace(/\\/g, '/');
        if (!existingFiles.has(key) && !wildcardMatchers.some((m) => m(posixRel))) {
          filesToAdd.push({ abs, rel: childRel });
          markAncestors(childRel);
        }
      }
    }
    return hasValidChild;
  };

  walk(project.dir);

  const pickItemType = (filePath) => {
    const ext = path.extname(filePath).toLowerCase();
    const counts = ext && extTypeCounts.get(ext);
    if (counts && counts.size) {
      let best = null;
      let bestCount = -1;
      for (const [type, cnt] of counts.entries()) {
        if (cnt > bestCount) {
          best = type;
          bestCount = cnt;
        }
      }
      if (best) return best;
    }
    if (projExt === '.njsproj' || projExt === '.esproj') {
      if (['.js', '.jsx', '.mjs', '.cjs'].includes(ext)) return 'Compile';
      if (['.ts', '.tsx'].includes(ext)) return 'TypeScriptCompile';
      return 'Content';
    }
    if (projExt === '.phpproj') {
      return ext === '.php' ? 'Compile' : 'Content';
    }
    return pe.defaultItemType(filePath);
  };

  const finalEmptyDirs = emptyDirsToAdd.filter((d) => !dirsWithFiles.has(d.rel.toLowerCase()));
  if (filesToAdd.length || finalEmptyDirs.length) {
    await pe.editFile(project.path, (t) => {
      for (const f of filesToAdd) {
        const meta = {};
        const m = path.basename(f.abs).match(/^(.+?)(\.Designer)?\.(vb|cs|resx)$/i);
        if (m && (m[2] || m[3].toLowerCase() === 'resx')) {
          const parentName = ['vb', 'cs'].map((x) => `${m[1]}.${x}`).find((n) => exists(path.join(path.dirname(f.abs), n)));
          if (parentName) meta.DependentUpon = parentName;
        }
        t = pe.addItem(t, { type: pickItemType(f.abs), include: f.rel, meta });
        t = pe.removeFolderItemsFor(t, f.rel);
      }
      for (const d of finalEmptyDirs) {
        t = pe.addItem(t, { type: 'Folder', include: d.rel + '\\' });
      }
      return t;
    });
  }

  return {
    synced: true,
    autoManaged: false,
    addedFiles: filesToAdd.map((f) => f.abs),
    addedFolders: finalEmptyDirs.map((d) => d.abs),
  };
}

// ------------------------------------------------------------------ 方案

async function slnAddExistingProject({ slnPath, projPath, parentGuid, parentName }) {
  const proj = await pe.readDoc(projPath);
  const rel = path.relative(path.dirname(slnPath), projPath);
  const name = path.basename(projPath, path.extname(projPath));
  if (path.extname(slnPath).toLowerCase() === '.slnx') {
    await pe.editFile(slnPath, (t) => pe.slnxAddProject(t, rel, parentName));
    return { name };
  }
  let guid = null;
  await pe.editFile(slnPath, (t) => {
    const r = pe.slnAddProject(t, {
      name,
      relPath: rel,
      typeGuid: pe.slnTypeFor(projPath, pe.isSdkProject(proj.text)),
      guid: pe.projectGuidOf(proj.text) || undefined,
      parentGuid,
    });
    guid = r.guid;
    return r.text;
  });
  return { name, guid };
}

async function slnRemoveProject({ slnPath, guid, relPath, isFolder, name }) {
  if (path.extname(slnPath).toLowerCase() === '.slnx') {
    await pe.editFile(slnPath, (t) => {
      if (isFolder) {
        const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        return t.replace(new RegExp(`^[ \\t]*<Folder Name="[^"]*/${esc}/"\\s*(\\/>|>[\\s\\S]*?<\\/Folder>)[ \\t]*\\r?\\n`, 'm'), '');
      }
      return pe.slnxRemoveProject(t, relPath);
    });
    return {};
  }
  await pe.editFile(slnPath, (t) => {
    const remove = (g) => {
      for (const c of pe.slnChildren(t, g)) remove(c);
      t = pe.slnRemoveProject(t, g);
    };
    remove(guid);
    return t;
  });
  return {};
}

async function slnAddFolder({ slnPath, name, parentGuid }) {
  validateName(name);
  if (path.extname(slnPath).toLowerCase() === '.slnx') {
    await pe.editFile(slnPath, (t) => pe.slnxAddFolder(t, name));
    return {};
  }
  await pe.editFile(slnPath, (t) => pe.slnAddProject(t, { name, relPath: name, typeGuid: pe.SLN_TYPE.folder, parentGuid }).text);
  return {};
}

async function slnNewProject({ slnPath, baseDir, name, lang, kind, framework, parentGuid, parentName }) {
  validateName(name);
  if (!/^[A-Za-z_][\w.]*$/.test(name)) throw new Error('專案名稱請用英文字母、數字、底線或點');
  const dir = path.join(baseDir, name);
  if (exists(dir)) throw new Error(`資料夾「${name}」已經存在`);
  const r = tpl.renderProject({ lang, kind, name, framework });
  const projPath = path.join(dir, r.projectFile);
  await writeNewFile(projPath, r.projectContent, true);
  for (const f of r.files) await writeNewFile(path.join(dir, f.name), f.content, f.bom);
  if (slnPath) await slnAddExistingProject({ slnPath, projPath, parentGuid, parentName });
  return { created: [projPath, ...r.files.map((f) => path.join(dir, f.name))], projPath, dir };
}

// ------------------------------------------------------------------ 參考與套件

async function addAssemblyRef({ project, name, hintPath }) {
  await pe.editFile(project.path, (t) => pe.addReference(t, name, hintPath ? path.relative(project.dir, hintPath) : null));
}

async function addProjectRef({ project, refProjPath }) {
  const doc = await pe.readDoc(refProjPath);
  const rel = path.relative(project.dir, refProjPath);
  await pe.editFile(project.path, (t) => pe.addProjectReference(t, rel, path.basename(refProjPath, path.extname(refProjPath)), pe.projectGuidOf(doc.text)));
}

async function removeRef({ project, type, name }) {
  if (type === 'project') {
    await pe.editFile(project.path, (t) => pe.removeReference(t, 'ProjectReference', name));
  } else if (type === 'assembly' || type === 'com') {
    await pe.editFile(project.path, (t) => pe.removeReference(t, type === 'com' ? 'COMReference' : 'Reference', name));
  } else if (type === 'package') {
    await removePackage({ project, id: name });
  }
}

function gradleFile(dir) {
  return ['build.gradle.kts', 'build.gradle'].map((f) => path.join(dir, f)).find(exists);
}

async function addPackage({ project, id, version, dev, scope }) {
  id = id.trim();
  if (!id) throw new Error('請輸入套件名稱');
  if (isMsbuild(project)) {
    if (exists(path.join(project.dir, 'packages.config'))) throw new Error('這個專案用 packages.config 管理 NuGet 套件，請用 Visual Studio 或 nuget.exe 安裝。');
    await pe.editFile(project.path, (t) => pe.addPackageReference(t, id, version));
    return { hint: '執行建置（dotnet restore / build）時會下載套件' };
  }
  switch (project.kind) {
    case 'npm':
      await pe.editFile(project.path, (t) => pe.editJsonDeps(t, dev ? 'devDependencies' : 'dependencies', id, version || '*'));
      return { hint: '請執行 npm install 下載套件' };
    case 'composer':
      await pe.editFile(project.path, (t) => pe.editJsonDeps(t, dev ? 'require-dev' : 'require', id, version || '*'));
      return { hint: '請執行 composer update 下載套件' };
    case 'maven': {
      const [g, a] = id.split(':');
      if (!a) throw new Error('Maven 套件請輸入 groupId:artifactId');
      await pe.editFile(project.path, (t) => pe.pomAddDependency(t, g, a, version, dev ? 'test' : scope));
      return { hint: 'Maven 建置時會下載套件' };
    }
    case 'gradle': {
      const f = gradleFile(project.dir);
      if (!f) throw new Error('找不到 build.gradle');
      if (!id.includes(':')) throw new Error('Gradle 套件請輸入 group:name');
      await pe.editFile(f, (t) => pe.gradleAddDependency(t, dev ? 'testImplementation' : 'implementation', version ? `${id}:${version}` : id, f.endsWith('.kts')));
      return { hint: 'Gradle 建置時會下載套件' };
    }
    default:
      throw new Error('這種專案不支援加入套件');
  }
}

async function removePackage({ project, id }) {
  if (isMsbuild(project)) return pe.editFile(project.path, (t) => pe.removeReference(t, 'PackageReference', id));
  switch (project.kind) {
    case 'npm':
    case 'composer':
      return pe.editFile(project.path, (t) => pe.editJsonDeps(t, null, id, null, true));
    case 'maven': {
      const [g, a] = id.split(':');
      return pe.editFile(project.path, (t) => pe.pomRemoveDependency(t, g, a));
    }
    case 'gradle': {
      const f = gradleFile(project.dir);
      if (f) return pe.editFile(f, (t) => pe.gradleRemoveDependency(t, id));
      return null;
    }
    default:
      return null;
  }
}

/**
 * 查詢最新版本
 * @param {{kind:string, id:string}} o kind：nuget / npm / composer / maven
 * @param {(url:string)=>Promise<Response>} fetchFn
 */
async function latestVersion({ kind, id }, fetchFn) {
  id = id.trim();
  const json = async (url) => {
    const r = await fetchFn(url);
    if (!r.ok) throw new Error(r.status === 404 ? `找不到套件 ${id}` : `查詢失敗（HTTP ${r.status}）`);
    return r.json();
  };
  if (kind === 'nuget') {
    const d = await json(`https://api.nuget.org/v3-flatcontainer/${encodeURIComponent(id.toLowerCase())}/index.json`);
    const stable = d.versions.filter((v) => !v.includes('-'));
    return (stable.length ? stable : d.versions).pop();
  }
  if (kind === 'npm') {
    const d = await json(`https://registry.npmjs.org/${id.startsWith('@') ? '@' + encodeURIComponent(id.slice(1)) : encodeURIComponent(id)}/latest`);
    return `^${d.version}`;
  }
  if (kind === 'composer') {
    const d = await json(`https://repo.packagist.org/p2/${id.toLowerCase()}.json`);
    const vers = (d.packages && d.packages[id.toLowerCase()]) || [];
    const v = vers.find((x) => /^v?\d+(\.\d+)*$/.test(x.version));
    if (!v) throw new Error('找不到穩定版本');
    const parts = v.version.replace(/^v/, '').split('.');
    return `^${parts.slice(0, 2).join('.')}`;
  }
  if (kind === 'maven' || kind === 'gradle') {
    const [g, a] = id.split(':');
    if (!a) throw new Error('請輸入 groupId:artifactId');
    const d = await json(`https://search.maven.org/solrsearch/select?q=g:%22${encodeURIComponent(g)}%22+AND+a:%22${encodeURIComponent(a)}%22&rows=1&wt=json`);
    const doc = d.response && d.response.docs && d.response.docs[0];
    if (!doc) throw new Error(`找不到套件 ${id}`);
    return doc.latestVersion || doc.v;
  }
  throw new Error('不支援的套件來源');
}

module.exports = {
  newItem,
  newFolder,
  renamePath,
  movePaths,
  renameJavaPackage,
  deletePaths,
  includeInProject,
  addExisting,
  addExistingFolders,
  syncProjectFolder,
  slnAddExistingProject,
  slnRemoveProject,
  slnAddFolder,
  slnNewProject,
  addAssemblyRef,
  addProjectRef,
  removeRef,
  addPackage,
  removePackage,
  latestVersion,
  templatesFor: tpl.templatesFor,
  PROJECT_TEMPLATES: tpl.PROJECT_TEMPLATES,
  javaPackageFor,
  namespaceFor,
};
