'use strict';
/**
 * 讀取 Visual Studio 方案（.sln / .slnx）與專案檔（.vbproj / .csproj / .fsproj / .njsproj / .phpproj …）
 * 產生方案總管用的樹狀結構。只讀取，不修改任何檔案。
 */
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const { XMLParser } = require('fast-xml-parser');
const picomatch = require('picomatch');
const enc = require('./encoding');

const GUID = {
  FOLDER: '2150E333-8FDC-42A3-9474-1A3956D46DE8',
  WEBSITE: 'E24C65DC-7377-472B-9ABA-BC803B73C61A',
};

const PROJECT_EXT = {
  '.vbproj': 'vb',
  '.csproj': 'csharp',
  '.fsproj': 'fsharp',
  '.njsproj': 'node',
  '.phpproj': 'php',
  '.sqlproj': 'sql',
  '.vcxproj': 'cpp',
  '.shproj': 'shared',
  '.wapproj': 'package',
  '.esproj': 'node',
};

/** 不是檔案的項目類型 */
const NON_FILE_ITEMS = new Set([
  'Reference', 'ProjectReference', 'PackageReference', 'Import', 'BootstrapperPackage', 'Service', 'WCFMetadata',
  'WCFMetadataStorage', 'COMReference', 'COMFileReference', 'Analyzer', 'ProjectCapability', 'SupportedPlatform',
  'InternalsVisibleTo', 'Using', 'FrameworkReference', 'DotNetCliToolReference', 'PackageVersion', 'AssemblyAttribute',
  'ProjectConfiguration', 'WebReferences', 'WebReferenceUrl', 'CodeAnalysisDependentAssemblyPaths', 'PublishFile',
  'ClCompile_', 'Protobuf_', 'Watch', 'TrimmerRootAssembly', 'RuntimeHostConfigurationOption',
]);

/** 走訪磁碟時略過的資料夾 */
const SKIP_DIRS = new Set(['bin', 'obj', '.vs', '.git', '.svn', '.hg', '.idea', 'node_modules', 'packages', 'TestResults']);
const SKIP_FILES = /(\.user|\.suo|\.vspscc|\.vssscc|\.DS_Store|Thumbs\.db|desktop\.ini)$/i;

const MAX_FILES = 20000;

// ------------------------------------------------------------------ 共用

async function readText(file) {
  const buf = await fsp.readFile(file);
  return enc.decodeFile(buf).text;
}

function exists(p) {
  try {
    fs.accessSync(p);
    return true;
  } catch {
    return false;
  }
}

/** 專案檔裡的路徑一律用反斜線；轉成本機路徑 */
function fromMsPath(p) {
  return String(p).replace(/[\\/]/g, path.sep);
}

const toPosix = (p) => p.split(path.sep).join('/');
const collator = new Intl.Collator('zh-Hant', { numeric: true, sensitivity: 'base' });

// ------------------------------------------------------------------ .sln

function parseSln(text) {
  const lines = text.split(/\r?\n/);
  const sol = { format: null, vsVersion: null, projects: [], nested: {}, configurations: [] };
  let cur = null;
  let section = null;
  let global = null;
  for (const line of lines) {
    let m;
    if ((m = line.match(/^Microsoft Visual Studio Solution File, Format Version ([\d.]+)/))) sol.format = m[1];
    else if ((m = line.match(/^#\s*Visual Studio (?:Version )?(.+)$/))) sol.vsVersion = m[1].trim();
    else if ((m = line.match(/^\s*Project\("\{([^}]+)\}"\)\s*=\s*"([^"]*)"\s*,\s*"([^"]*)"\s*,\s*"\{([^}]+)\}"/))) {
      cur = { typeGuid: m[1].toUpperCase(), name: m[2], relPath: m[3], guid: m[4].toUpperCase(), items: [] };
      sol.projects.push(cur);
    } else if (/^\s*EndProject\s*$/.test(line)) cur = null;
    else if (cur && (m = line.match(/^\s*ProjectSection\((\w+)\)/))) section = m[1];
    else if (/^\s*EndProjectSection/.test(line)) section = null;
    else if (cur && section === 'SolutionItems' && (m = line.match(/^\s*(.+?)\s*=\s*(.+?)\s*$/))) cur.items.push(m[1]);
    else if ((m = line.match(/^\s*GlobalSection\((\w+)\)/))) global = m[1];
    else if (/^\s*EndGlobalSection/.test(line)) global = null;
    else if (global === 'NestedProjects' && (m = line.match(/^\s*\{([^}]+)\}\s*=\s*\{([^}]+)\}/))) sol.nested[m[1].toUpperCase()] = m[2].toUpperCase();
    else if (global === 'SolutionConfigurationPlatforms' && (m = line.match(/^\s*([^=]+?)\s*=/))) sol.configurations.push(m[1]);
  }
  return sol;
}

/** VS 2022 17.13 之後的 XML 方案格式 */
function parseSlnx(text) {
  const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@', isArray: (n) => ['Folder', 'Project', 'File', 'BuildType', 'Platform'].includes(n) });
  const doc = parser.parse(text);
  const root = doc.Solution || {};
  const sol = { format: 'slnx', vsVersion: null, projects: [], nested: {}, configurations: [] };
  let seq = 0;
  const folderGuids = new Map();
  const addProject = (p, parentGuid) => {
    const rel = p['@Path'];
    const guid = `SLNX-P-${++seq}`;
    sol.projects.push({ typeGuid: p['@Type'] || '', name: path.basename(fromMsPath(rel)).replace(/\.[^.]+$/, ''), relPath: rel, guid, items: [] });
    if (parentGuid) sol.nested[guid] = parentGuid;
  };
  for (const p of root.Project || []) addProject(p, null);
  for (const f of root.Folder || []) {
    const parts = String(f['@Name'] || '').split('/').filter(Boolean);
    let parent = null;
    let acc = '';
    for (const part of parts) {
      acc += '/' + part;
      if (!folderGuids.has(acc)) {
        const guid = `SLNX-F-${++seq}`;
        folderGuids.set(acc, guid);
        sol.projects.push({ typeGuid: GUID.FOLDER, name: part, relPath: part, guid, items: [] });
        if (parent) sol.nested[guid] = parent;
      }
      parent = folderGuids.get(acc);
    }
    const folder = sol.projects.find((x) => x.guid === parent);
    for (const file of f.File || []) folder.items.push(file['@Path']);
    for (const p of f.Project || []) addProject(p, parent);
  }
  const cfg = root.Configurations || {};
  for (const b of cfg.BuildType || []) for (const pl of cfg.Platform || [{ '@Name': 'Any CPU' }]) sol.configurations.push(`${b['@Name']}|${pl['@Name']}`);
  return sol;
}

// ------------------------------------------------------------------ 專案檔

const xml = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@',
  parseTagValue: false,
  trimValues: true,
  isArray: (_name, jpath) => jpath.split('.').length <= 3,
});

function first(v) {
  return Array.isArray(v) ? v[0] : v;
}
function text(v) {
  v = first(v);
  if (v == null) return '';
  if (typeof v === 'object') return v['#text'] != null ? String(v['#text']) : '';
  return String(v);
}
function meta(item, key) {
  if (!item || typeof item !== 'object') return '';
  const attr = item['@' + key];
  if (attr != null) return String(attr);
  return text(item[key]);
}

/** 讀取 PropertyGroup 裡的屬性（取第一個有值的） */
function prop(project, name) {
  for (const g of project.PropertyGroup || []) {
    const v = text(g[name]);
    if (v) return v;
  }
  return '';
}

async function walkDir(dir, out, rel = '', depth = 0) {
  if (out.length >= MAX_FILES || depth > 30) return;
  let entries;
  try {
    entries = await fsp.readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) {
      if (SKIP_DIRS.has(e.name) || e.name.startsWith('.')) continue;
      out.push({ rel: r, dir: true });
      await walkDir(path.join(dir, e.name), out, r, depth + 1);
    } else if (e.isFile()) {
      if (SKIP_FILES.test(e.name)) continue;
      out.push({ rel: r, dir: false });
    }
    if (out.length >= MAX_FILES) return;
  }
}

/**
 * 讀取一個專案檔
 * @returns 專案節點
 */
async function loadProject(projPath, opts = {}) {
  const ext = path.extname(projPath).toLowerCase();
  const name = opts.name || path.basename(projPath, path.extname(projPath));
  const dir = path.dirname(projPath);
  const node = { t: 'project', name, path: projPath, dir, lang: PROJECT_EXT[ext] || 'other', children: [] };
  if (!exists(projPath)) {
    node.missing = true;
    node.error = '找不到專案檔';
    return node;
  }
  let doc;
  try {
    doc = xml.parse(await readText(projPath));
  } catch (e) {
    node.error = `專案檔格式錯誤：${e.message}`;
    return node;
  }
  const project = first(doc.Project) || {};
  const sdk = !!(project['@Sdk'] || project.Sdk || (project.Import || []).some((i) => i && i['@Sdk']));
  node.sdk = sdk;
  node.outputType = prop(project, 'OutputType');
  node.framework = prop(project, 'TargetFramework') || prop(project, 'TargetFrameworks') || prop(project, 'TargetFrameworkVersion');
  node.rootNamespace = prop(project, 'RootNamespace');

  // ---- 收集項目
  const fileItems = []; // { type, include, dependentUpon, link, visible }
  const removes = [];
  const refs = { assemblies: [], projects: [], packages: [] };
  for (const g of project.ItemGroup || []) {
    if (!g || typeof g !== 'object') continue;
    for (const [type, list] of Object.entries(g)) {
      if (type.startsWith('@') || type === '#text') continue;
      for (const item of [].concat(list)) {
        if (!item || typeof item !== 'object') continue;
        const include = item['@Include'];
        const remove = item['@Remove'];
        if (remove) {
          // 只有從 None 移除才會從方案總管消失（Compile Remove 的檔案會改列為 None）
          if (type === 'None') removes.push(...String(remove).split(';').map((s) => s.trim()).filter(Boolean));
          continue;
        }
        if (type === 'Reference' && include) {
          refs.assemblies.push({ name: String(include).split(',')[0].trim(), hintPath: meta(item, 'HintPath') });
        } else if (type === 'ProjectReference' && include) {
          refs.projects.push({ path: path.resolve(dir, fromMsPath(include)), name: meta(item, 'Name') || path.basename(fromMsPath(include)).replace(/\.[^.]+$/, '') });
        } else if (type === 'PackageReference' && include) {
          refs.packages.push({ name: String(include), version: meta(item, 'Version') });
        } else if (type === 'COMReference' && include) {
          refs.assemblies.push({ name: String(include), com: true });
        } else if (include && !NON_FILE_ITEMS.has(type)) {
          for (const inc of String(include).split(';').map((s) => s.trim()).filter(Boolean)) {
            if (/^\$\(/.test(inc)) continue; // 用到 MSBuild 變數的路徑無法解析
            fileItems.push({
              type,
              include: inc,
              dependentUpon: meta(item, 'DependentUpon'),
              link: meta(item, 'Link'),
              visible: meta(item, 'Visible').toLowerCase() !== 'false',
            });
          }
        }
      }
    }
  }

  // packages.config（舊式 NuGet）
  const pkgConfig = path.join(dir, 'packages.config');
  if (exists(pkgConfig)) {
    try {
      const pd = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@', isArray: (n) => n === 'package' }).parse(await readText(pkgConfig));
      for (const p of (pd.packages && pd.packages.package) || []) refs.packages.push({ name: p['@id'], version: p['@version'], legacy: true });
    } catch {
      /* 忽略 */
    }
  }

  // ---- 磁碟上的檔案
  const disk = [];
  if (sdk || opts.showAll) await walkDir(dir, disk);

  /** @type {Map<string, {rel:string, abs:string, isDir:boolean, dependentUpon?:string, missing?:boolean, notInProject?:boolean, linked?:boolean}>} */
  const entries = new Map();
  const put = (e) => {
    const key = e.rel.toLowerCase();
    const old = entries.get(key);
    entries.set(key, old ? { ...old, ...e, notInProject: false } : e);
  };

  const removeMatch = removes.length ? picomatch(removes.map((r) => r.replace(/\\/g, '/')), { nocase: true, dot: true }) : null;

  if (sdk) {
    // SDK 型專案：資料夾裡的檔案預設都屬於專案
    const self = path.basename(projPath).toLowerCase();
    for (const d of disk) {
      if (removeMatch && removeMatch(d.rel)) continue;
      if (!d.dir && d.rel.toLowerCase() === self) continue; // 專案檔本身不列出（同 Visual Studio）
      put({ rel: d.rel, abs: path.join(dir, fromMsPath(d.rel)), isDir: d.dir });
    }
  }

  for (const it of fileItems) {
    if (!it.visible) continue;
    const inc = it.include.replace(/\\/g, '/');
    if (/[*?]/.test(inc)) {
      // 萬用字元：用磁碟上的檔案展開
      if (!disk.length) await walkDir(dir, disk);
      const isMatch = picomatch(inc, { nocase: true, dot: true });
      for (const d of disk) if (!d.dir && isMatch(d.rel)) put({ rel: d.rel, abs: path.join(dir, fromMsPath(d.rel)), isDir: false });
      continue;
    }
    const abs = path.resolve(dir, fromMsPath(inc));
    const isDir = it.type === 'Folder';
    let rel = inc.replace(/\/$/, '');
    let linked = false;
    if (it.link) {
      rel = it.link.replace(/\\/g, '/');
      linked = true;
    } else if (rel.startsWith('../') || path.isAbsolute(fromMsPath(rel))) {
      rel = path.basename(abs); // 專案資料夾外的檔案沒有 Link 時，顯示在專案根目錄
      linked = true;
    }
    const e = { rel, abs, isDir, linked, missing: !exists(abs) };
    if (it.dependentUpon) {
      const base = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/') + 1) : '';
      e.dependentUpon = (base + it.dependentUpon.replace(/\\/g, '/')).toLowerCase();
    }
    put(e);
  }

  // 「顯示所有檔案」：磁碟上有、專案沒有的檔案
  if (opts.showAll && !sdk) {
    for (const d of disk) {
      if (!entries.has(d.rel.toLowerCase())) entries.set(d.rel.toLowerCase(), { rel: d.rel, abs: path.join(dir, fromMsPath(d.rel)), isDir: d.dir, notInProject: true });
    }
    // bin / obj 只列出資料夾本身
    for (const sd of ['bin', 'obj']) {
      if (exists(path.join(dir, sd)) && !entries.has(sd)) entries.set(sd, { rel: sd, abs: path.join(dir, sd), isDir: true, notInProject: true, shallow: true });
    }
  }

  node.children = buildTree(node, [...entries.values()], refs);
  node.fileCount = [...entries.values()].filter((e) => !e.isDir && !e.notInProject).length;
  return node;
}

/** 依路徑建立資料夾 / 檔案樹，處理 DependentUpon 與命名慣例的巢狀 */
function buildTree(project, entries, refs) {
  const root = { children: [] };
  const folders = new Map([['', root]]);
  const special = project.lang === 'vb' ? 'my project' : project.lang === 'csharp' ? 'properties' : null;

  const ensureFolder = (rel, abs, flags = {}) => {
    const key = rel.toLowerCase();
    if (folders.has(key)) {
      const f = folders.get(key);
      if (flags.notInProject === false) f.notInProject = false;
      return f;
    }
    const slash = rel.lastIndexOf('/');
    const parentRel = slash >= 0 ? rel.slice(0, slash) : '';
    const parentAbs = path.dirname(abs);
    const parent = ensureFolder(parentRel, parentAbs, flags);
    const name = rel.slice(slash + 1);
    const node = { t: 'folder', name, path: abs, children: [], notInProject: !!flags.notInProject, missing: !!flags.missing };
    if (special && key === special) node.special = true;
    parent.children.push(node);
    folders.set(key, node);
    return node;
  };

  const fileNodes = new Map();
  for (const e of entries) {
    if (e.isDir) {
      const existed = folders.has(e.rel.toLowerCase());
      const f = ensureFolder(e.rel, e.abs, { notInProject: e.notInProject, missing: e.missing && !exists(e.abs) });
      // 已經因為專案內的檔案而建立的資料夾，不可再標成「不在專案中」
      if (!existed) f.notInProject = !!e.notInProject;
      else if (!e.notInProject) f.notInProject = false;
      if (e.shallow) f.shallow = true;
      continue;
    }
    const slash = e.rel.lastIndexOf('/');
    const parentRel = slash >= 0 ? e.rel.slice(0, slash) : '';
    const folderAbs = e.linked ? path.join(project.dir, fromMsPath(parentRel)) : path.dirname(e.abs);
    const parent = ensureFolder(parentRel, folderAbs, { notInProject: e.notInProject });
    if (!e.notInProject) {
      // 檔案在專案裡 → 上層資料夾也在專案裡
      let p = parent;
      let r = parentRel;
      while (p && p !== root) {
        p.notInProject = false;
        r = r.includes('/') ? r.slice(0, r.lastIndexOf('/')) : '';
        p = folders.get(r.toLowerCase());
      }
    }
    const node = { t: 'file', name: e.rel.slice(slash + 1), path: e.abs, children: [], missing: !!e.missing, notInProject: !!e.notInProject, linked: !!e.linked };
    node._dep = e.dependentUpon || null;
    node._parent = parent;
    node._rel = e.rel.toLowerCase();
    parent.children.push(node);
    fileNodes.set(node._rel, node);
  }

  // 巢狀：明確的 DependentUpon，或 Form1.Designer.vb / Form1.resx / appsettings.Development.json 這類命名慣例
  for (const node of fileNodes.values()) {
    let parentKey = node._dep;
    if (!parentKey) {
      const dirPrefix = node._rel.includes('/') ? node._rel.slice(0, node._rel.lastIndexOf('/') + 1) : '';
      const n = node.name.toLowerCase();
      let m;
      if ((m = n.match(/^(.+)\.designer\.(vb|cs)$/))) parentKey = `${dirPrefix}${m[1]}.${m[2]}`;
      else if ((m = n.match(/^(.+?)(\.[a-z]{2}(-[a-z]{2,4})?)?\.resx$/))) {
        parentKey = [`${dirPrefix}${m[1]}.vb`, `${dirPrefix}${m[1]}.cs`].find((k) => fileNodes.has(k)) || null;
      } else if ((m = n.match(/^(.+?)\.[^.]+\.(json|config)$/))) parentKey = `${dirPrefix}${m[1]}.${m[2]}`;
      if (parentKey && !fileNodes.has(parentKey)) parentKey = null;
    }
    if (parentKey && parentKey !== node._rel && fileNodes.has(parentKey)) {
      const parent = fileNodes.get(parentKey);
      // 避免循環
      let p = parent;
      let loop = false;
      while (p) {
        if (p === node) loop = true;
        p = p._nestedIn;
      }
      if (loop) continue;
      const list = node._parent.children;
      list.splice(list.indexOf(node), 1);
      parent.children.push(node);
      node._nestedIn = parent;
    }
  }

  // 清掉暫存欄位並排序
  const sortRec = (list) => {
    list.sort((a, b) => {
      const ra = a.t === 'refs' ? 0 : a.special ? 1 : a.t === 'folder' ? 2 : 3;
      const rb = b.t === 'refs' ? 0 : b.special ? 1 : b.t === 'folder' ? 2 : 3;
      return ra - rb || collator.compare(a.name, b.name);
    });
    for (const n of list) {
      delete n._dep;
      delete n._parent;
      delete n._rel;
      delete n._nestedIn;
      if (n.children && n.children.length) sortRec(n.children);
    }
  };

  // 參考 / 相依性
  const refNode = buildRefs(project, refs);
  if (refNode) root.children.push(refNode);
  sortRec(root.children);
  return root.children;
}

function buildRefs(project, refs) {
  const ref = (name, kind, detail = '', extra = {}) => ({ t: 'ref', name, kind, detail, children: [], ...extra });
  if (project.sdk) {
    const kids = [];
    if (project.framework) kids.push({ t: 'refgroup', name: '架構', children: project.framework.split(';').map((f) => ref(f.trim(), 'framework')) });
    if (refs.packages.length) kids.push({ t: 'refgroup', name: '套件', children: refs.packages.map((p) => ref(p.name, 'package', p.version)) });
    if (refs.projects.length) kids.push({ t: 'refgroup', name: '專案', children: refs.projects.map((p) => ref(p.name, 'project', '', { path: p.path, missing: !exists(p.path) })) });
    if (refs.assemblies.length) kids.push({ t: 'refgroup', name: '組件', children: refs.assemblies.map((a) => ref(a.name, 'assembly', a.hintPath)) });
    return { t: 'refs', name: '相依性', children: kids };
  }
  const kids = [
    ...refs.projects.map((p) => ref(p.name, 'project', '', { path: p.path, missing: !exists(p.path) })),
    ...refs.assemblies.map((a) => ref(a.name, a.com ? 'com' : 'assembly', a.hintPath)),
  ];
  kids.sort((a, b) => collator.compare(a.name, b.name));
  if (!kids.length && !refs.packages.length) return { t: 'refs', name: '參考', children: [] };
  return { t: 'refs', name: '參考', children: kids };
}

/** 網站專案（沒有專案檔，直接是資料夾） */
async function loadWebsite(dir, name, opts) {
  const node = { t: 'project', name, path: dir, dir, lang: 'web', website: true, children: [] };
  if (!exists(dir)) {
    node.missing = true;
    node.error = '找不到網站資料夾';
    return node;
  }
  const disk = [];
  await walkDir(dir, disk);
  const entries = disk.map((d) => ({ rel: d.rel, abs: path.join(dir, fromMsPath(d.rel)), isDir: d.dir }));
  node.children = buildTree({ ...node, sdk: true }, entries, { assemblies: [], projects: [], packages: [] }).filter((n) => n.t !== 'refs');
  void opts;
  return node;
}

// ------------------------------------------------------------------ 方案

/**
 * 開啟方案或單一專案
 * @param {string} file .sln / .slnx / 專案檔
 * @param {{showAll?:boolean}} opts
 */
async function loadSolution(file, opts = {}) {
  const ext = path.extname(file).toLowerCase();
  const dir = path.dirname(file);
  const name = path.basename(file, path.extname(file));

  // 直接開啟專案檔：當成只有一個專案的方案
  if (PROJECT_EXT[ext]) {
    const p = await loadProject(file, opts);
    return {
      t: 'solution',
      name,
      path: file,
      dir,
      projectOnly: true,
      projectCount: 1,
      configurations: [],
      projectDirs: [p.dir],
      children: [p],
    };
  }

  const raw = await readText(file);
  const sol = ext === '.slnx' ? parseSlnx(raw) : parseSln(raw);
  const byGuid = new Map();
  const projectDirs = new Set();

  await Promise.all(
    sol.projects.map(async (p) => {
      let node;
      if (p.typeGuid === GUID.FOLDER) {
        node = {
          t: 'sfolder',
          name: p.name,
          children: p.items.map((it) => {
            const abs = path.resolve(dir, fromMsPath(it));
            return { t: 'file', name: path.basename(abs), path: abs, children: [], missing: !exists(abs) };
          }),
        };
      } else if (p.typeGuid === GUID.WEBSITE || !path.extname(p.relPath)) {
        if (/^https?:/i.test(p.relPath)) {
          node = { t: 'project', name: p.name, lang: 'web', website: true, missing: true, error: `IIS 網站（${p.relPath}）無法以資料夾開啟`, children: [] };
        } else {
          node = await loadWebsite(path.resolve(dir, fromMsPath(p.relPath)), p.name, opts);
          if (!node.missing) projectDirs.add(node.dir);
        }
      } else {
        node = await loadProject(path.resolve(dir, fromMsPath(p.relPath)), { ...opts, name: p.name });
        if (!node.missing) projectDirs.add(node.dir);
      }
      node.guid = p.guid;
      byGuid.set(p.guid, node);
    })
  );

  const children = [];
  for (const p of sol.projects) {
    const node = byGuid.get(p.guid);
    const parentGuid = sol.nested[p.guid];
    const parent = parentGuid && byGuid.get(parentGuid);
    if (parent && parent.t === 'sfolder') parent.children.push(node);
    else children.push(node);
  }
  const sortSol = (list) => {
    // 方案資料夾排前面，其餘依名稱
    list.sort((a, b) => (b.t === 'sfolder') - (a.t === 'sfolder') || collator.compare(a.name, b.name));
    for (const n of list) if (n.t === 'sfolder') sortSol(n.children);
  };
  sortSol(children);

  return {
    t: 'solution',
    name,
    path: file,
    dir,
    format: sol.format,
    vsVersion: sol.vsVersion,
    projectCount: sol.projects.filter((p) => p.typeGuid !== GUID.FOLDER).length,
    configurations: sol.configurations,
    projectDirs: [...projectDirs],
    children,
  };
}

const SOLUTION_EXT = new Set(['.sln', '.slnx', ...Object.keys(PROJECT_EXT)]);
function isSolutionFile(p) {
  return SOLUTION_EXT.has(path.extname(p).toLowerCase());
}

module.exports = { loadSolution, loadProject, parseSln, parseSlnx, isSolutionFile, buildTree, PROJECT_EXT, toPosix };
