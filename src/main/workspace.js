'use strict';
/**
 * 資料夾的專案檢視（第 3 階段）
 * 找出資料夾裡的專案：Maven（pom.xml）、Gradle（settings.gradle / build.gradle）、
 * Node.js（package.json）、PHP（composer.json），以及沒有 .sln 的 .vbproj / .csproj，
 * 產生與方案總管相同格式的樹狀結構。
 */
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const { XMLParser } = require('fast-xml-parser');
const enc = require('./encoding');
const solution = require('./solution');

const MAX_FILES = 20000;
const MAX_DEPTH_SCAN = 3; // 找專案檔的深度
/** 檔案樹一律略過 */
const ALWAYS_SKIP = new Set(['.git', '.svn', '.hg', '.vs', '.idea', '.gradle', 'node_modules', '__pycache__', '.DS_Store']);
/** 找專案時略過（相依套件、建置輸出） */
const SCAN_SKIP = new Set([...ALWAYS_SKIP, 'vendor', 'target', 'bin', 'obj', 'packages', 'build', 'dist', 'out', 'TestResults']);
const SKIP_BY_TYPE = {
  maven: new Set(['target']),
  msbuild: new Set(['bin', 'obj', 'packages']),
  gradle: new Set(['build', 'out', '.gradle']),
  npm: new Set(['node_modules']),
  composer: new Set(['vendor']),
};
const SKIP_FILES = /(\.DS_Store|Thumbs\.db|desktop\.ini)$/i;
const collator = new Intl.Collator('zh-Hant', { numeric: true, sensitivity: 'base' });

async function readText(file) {
  return enc.decodeFile(await fsp.readFile(file)).text;
}
function exists(p) {
  return fs.existsSync(p);
}
async function readJson(file) {
  try {
    return JSON.parse((await readText(file)).replace(/^﻿/, ''));
  } catch {
    return null;
  }
}

// ------------------------------------------------------------------ 找專案

/** 掃描資料夾，回傳所有專案根目錄與類型 */
async function scanProjects(root) {
  const found = []; // { dir, type, file }
  const solutions = [];
  const walk = async (dir, depth) => {
    let entries;
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    const names = new Set(entries.filter((e) => e.isFile()).map((e) => e.name));
    const lower = new Set([...names].map((n) => n.toLowerCase()));
    if (lower.has('pom.xml')) found.push({ dir, type: 'maven', file: path.join(dir, 'pom.xml') });
    else if (['settings.gradle', 'settings.gradle.kts', 'build.gradle', 'build.gradle.kts'].some((n) => lower.has(n))) {
      const f = ['settings.gradle.kts', 'settings.gradle', 'build.gradle.kts', 'build.gradle'].find((n) => lower.has(n));
      found.push({ dir, type: 'gradle', file: path.join(dir, f) });
    }
    if (lower.has('package.json')) found.push({ dir, type: 'npm', file: path.join(dir, 'package.json') });
    if (lower.has('composer.json')) found.push({ dir, type: 'composer', file: path.join(dir, 'composer.json') });
    for (const n of names) {
      const ext = path.extname(n).toLowerCase();
      if (ext === '.sln' || ext === '.slnx') solutions.push(path.join(dir, n));
      else if (solution.PROJECT_EXT[ext]) found.push({ dir, type: 'msbuild', file: path.join(dir, n) });
    }
    if (depth >= MAX_DEPTH_SCAN) return;
    for (const e of entries) {
      if (!e.isDirectory() || SCAN_SKIP.has(e.name) || e.name.startsWith('.')) continue;
      await walk(path.join(dir, e.name), depth + 1);
    }
  };
  await walk(root, 0);
  return { found, solutions };
}

// ------------------------------------------------------------------ 共用：檔案樹

/**
 * 走訪專案資料夾產生檔案樹
 * @param {string} dir
 * @param {{skip:Set<string>, skipAbs:Set<string>, javaRoots?:string[]}} opts
 */
async function fileTree(dir, opts) {
  const skipAbs = opts.skipAbs || new Set();
  const out = [];
  let count = 0;
  const walk = async (d, depth) => {
    let entries;
    try {
      entries = await fsp.readdir(d, { withFileTypes: true });
    } catch {
      return [];
    }
    const nodes = [];
    for (const e of entries) {
      if (count >= MAX_FILES) break;
      const abs = path.join(d, e.name);
      if (e.isDirectory()) {
        if (ALWAYS_SKIP.has(e.name) || (opts.skip && opts.skip.has(e.name)) || skipAbs.has(abs)) continue;
        if (e.name.startsWith('.') && e.name !== '.github') continue;
        if (opts.javaRoots && opts.javaRoots.includes(abs)) continue; // 另外以套件檢視呈現
        if (depth > 25) continue;
        nodes.push({ t: 'folder', name: e.name, path: abs, children: await walk(abs, depth + 1) });
      } else if (e.isFile() && !SKIP_FILES.test(e.name)) {
        count++;
        nodes.push({ t: 'file', name: e.name, path: abs, children: [] });
      }
    }
    // 只剩 Java 原始碼根目錄的上層資料夾（例如 src、src/main）：仍保留，讓結構清楚
    sortNodes(nodes);
    return nodes;
  };
  out.push(...(await walk(dir, 0)));
  return out;
}

function sortNodes(list) {
  const rank = (n) => ({ refs: 0, scripts: 1, srcroot: 2, project: 3, folder: 4, file: 5 })[n.t] ?? 6;
  list.sort((a, b) => rank(a) - rank(b) || collator.compare(a.name, b.name));
}

/** Java / Kotlin 原始碼根目錄 → 套件檢視（com.abc.tool） */
async function packageView(srcRoot) {
  const packages = new Map();
  const walk = async (d, pkg, depth) => {
    let entries;
    try {
      entries = await fsp.readdir(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const abs = path.join(d, e.name);
      if (e.isDirectory() && depth < 30) await walk(abs, pkg ? `${pkg}.${e.name}` : e.name, depth + 1);
      else if (e.isFile() && !SKIP_FILES.test(e.name)) {
        if (!packages.has(pkg)) packages.set(pkg, { t: 'package', name: pkg || '（預設套件）', path: d, children: [] });
        packages.get(pkg).children.push({ t: 'file', name: e.name, path: abs, children: [] });
      }
    }
  };
  await walk(srcRoot, '', 0);
  const list = [...packages.values()].sort((a, b) => collator.compare(a.name, b.name));
  for (const p of list) p.children.sort((a, b) => collator.compare(a.name, b.name));
  return list;
}

const JAVA_ROOTS = ['src/main/java', 'src/main/kotlin', 'src/test/java', 'src/test/kotlin'];
const RES_ROOTS = ['src/main/resources', 'src/test/resources', 'src/main/webapp'];

async function javaChildren(dir, skip, skipAbs) {
  const roots = [];
  const javaRootAbs = [];
  for (const r of JAVA_ROOTS) {
    const abs = path.join(dir, ...r.split('/'));
    if (exists(abs)) {
      javaRootAbs.push(abs);
      roots.push({ t: 'srcroot', name: r, path: abs, children: await packageView(abs) });
    }
  }
  for (const r of RES_ROOTS) {
    const abs = path.join(dir, ...r.split('/'));
    if (exists(abs)) {
      javaRootAbs.push(abs);
      roots.push({ t: 'srcroot', name: r, path: abs, resource: true, children: await fileTree(abs, { skip, skipAbs }) });
    }
  }
  const rest = await fileTree(dir, { skip, skipAbs, javaRoots: javaRootAbs });
  // src/main、src/test 只剩空殼時移除
  const prune = (list) =>
    list.filter((n) => {
      if (n.t !== 'folder') return true;
      n.children = prune(n.children);
      const inside = javaRootAbs.some((r) => r.startsWith(n.path + path.sep));
      return n.children.length > 0 || !inside;
    });
  const ORDER = ['src/main/java', 'src/main/kotlin', 'src/main/resources', 'src/main/webapp', 'src/test/java', 'src/test/kotlin', 'src/test/resources'];
  roots.sort((a, b) => ORDER.indexOf(a.name) - ORDER.indexOf(b.name));
  return [...roots, ...prune(rest)];
}

const refNode = (name, groups) => ({ t: 'refs', name, children: groups.filter((g) => g.children.length) });
const group = (name, items) => ({ t: 'refgroup', name, children: items });
const ref = (name, kind, detail) => ({ t: 'ref', name, kind, detail: detail || '', children: [] });

// ------------------------------------------------------------------ 各類專案

async function loadMaven(p, skipAbs) {
  const node = { t: 'project', lang: 'java', kind: 'maven', path: p.file, dir: p.dir, name: path.basename(p.dir), children: [] };
  try {
    const doc = new XMLParser({ ignoreAttributes: true, isArray: (n) => ['dependency', 'module'].includes(n), parseTagValue: false }).parse(await readText(p.file));
    const pr = doc.project || {};
    node.name = pr.artifactId || node.name;
    node.framework = [pr.version || (pr.parent && pr.parent.version), pr.packaging].filter(Boolean).join(' · ');
    const deps = ((pr.dependencies && pr.dependencies.dependency) || []).map((d) =>
      ref(`${d.groupId}:${d.artifactId}`, 'package', [d.version, d.scope].filter(Boolean).join(' · '))
    );
    const managed = ((pr.dependencyManagement && pr.dependencyManagement.dependencies && pr.dependencyManagement.dependencies.dependency) || []).map((d) =>
      ref(`${d.groupId}:${d.artifactId}`, 'package', d.version || '')
    );
    node.modules = (pr.modules && pr.modules.module) || [];
    node.children.push(refNode('相依性', [group('Maven 相依性', deps), group('相依性管理', managed)]));
  } catch (e) {
    node.error = `pom.xml 格式錯誤：${e.message}`;
  }
  node.children.push(...(await javaChildren(p.dir, SKIP_BY_TYPE.maven, skipAbs)));
  return node;
}

const GRADLE_CONFIGS = 'implementation|api|compileOnly|runtimeOnly|testImplementation|testCompileOnly|testRuntimeOnly|annotationProcessor|kapt|ksp|compile|testCompile|providedCompile|developmentOnly';

async function loadGradle(p, skipAbs) {
  const node = { t: 'project', lang: 'java', kind: 'gradle', path: p.file, dir: p.dir, name: path.basename(p.dir), children: [] };
  const settings = ['settings.gradle.kts', 'settings.gradle'].map((f) => path.join(p.dir, f)).find(exists);
  node.modules = [];
  if (settings) {
    const st = await readText(settings);
    const m = st.match(/rootProject\.name\s*=\s*['"]([^'"]+)['"]/);
    if (m) node.name = m[1];
    for (const inc of st.matchAll(/^\s*include\s*\(?([^)\n]+)\)?/gm)) {
      for (const q of inc[1].matchAll(/['"]:?([^'"]+)['"]/g)) node.modules.push(q[1].replace(/:/g, '/'));
    }
  }
  const build = ['build.gradle.kts', 'build.gradle'].map((f) => path.join(p.dir, f)).find(exists);
  const groups = {};
  if (build) {
    const bt = await readText(build);
    const re = new RegExp(`^\\s*(${GRADLE_CONFIGS})\\s*\\(?\\s*(?:platform\\()?\\s*['"]([^'"]+)['"]`, 'gm');
    for (const m of bt.matchAll(re)) {
      const [g, a, v] = m[2].split(':');
      (groups[m[1]] = groups[m[1]] || []).push(ref(a ? `${g}:${a}` : m[2], 'package', v || ''));
    }
    for (const m of bt.matchAll(new RegExp(`^\\s*(${GRADLE_CONFIGS})\\s*\\(?\\s*project\\(\\s*['"]:?([^'"]+)['"]`, 'gm'))) {
      (groups[m[1]] = groups[m[1]] || []).push(ref(m[2], 'project'));
    }
    const ver = bt.match(/^\s*version\s*=\s*['"]([^'"]+)['"]/m);
    if (ver) node.framework = ver[1];
  }
  node.children.push(refNode('相依性', Object.entries(groups).map(([k, v]) => group(k, v))));
  node.children.push(...(await javaChildren(p.dir, SKIP_BY_TYPE.gradle, skipAbs)));
  return node;
}

async function loadNpm(p, skipAbs) {
  const pkg = (await readJson(p.file)) || {};
  const node = { t: 'project', lang: 'node', kind: 'npm', path: p.file, dir: p.dir, name: pkg.name || path.basename(p.dir), children: [] };
  node.framework = pkg.version || '';
  if (!pkg.name && !pkg.dependencies && !pkg.devDependencies && !pkg.scripts) node.error = 'package.json 無法讀取或是空的';
  const deps = (o, kind) => Object.entries(o || {}).map(([k, v]) => ref(k, kind, String(v)));
  node.children.push(refNode('相依性', [group('dependencies', deps(pkg.dependencies, 'package')), group('devDependencies', deps(pkg.devDependencies, 'package')), group('peerDependencies', deps(pkg.peerDependencies, 'package'))]));
  const scripts = Object.entries(pkg.scripts || {});
  if (scripts.length) node.children.push({ t: 'scripts', name: 'npm 指令碼', children: scripts.map(([k, v]) => ({ t: 'script', name: k, detail: String(v), dir: p.dir, children: [] })) });
  node.children.push(...(await fileTree(p.dir, { skip: SKIP_BY_TYPE.npm, skipAbs })));
  if (pkg.main) node.main = path.join(p.dir, pkg.main);
  return node;
}

async function loadComposer(p, skipAbs) {
  const c = (await readJson(p.file)) || {};
  const node = { t: 'project', lang: 'php', kind: 'composer', path: p.file, dir: p.dir, name: c.name || path.basename(p.dir), children: [] };
  node.framework = c.version || (c.require && c.require.php ? `PHP ${c.require.php}` : '');
  const deps = (o) => Object.entries(o || {}).filter(([k]) => k !== 'php' && !k.startsWith('ext-')).map(([k, v]) => ref(k, 'package', String(v)));
  node.children.push(refNode('相依性', [group('require', deps(c.require)), group('require-dev', deps(c['require-dev']))]));
  const scripts = Object.entries(c.scripts || {});
  if (scripts.length) node.children.push({ t: 'scripts', name: 'composer 指令碼', children: scripts.map(([k, v]) => ({ t: 'script', name: k, detail: [].concat(v).join(' && '), dir: p.dir, children: [] })) });
  node.children.push(...(await fileTree(p.dir, { skip: SKIP_BY_TYPE.composer, skipAbs })));
  return node;
}

// ------------------------------------------------------------------ 組合

/**
 * @param {string} root 資料夾
 * @returns {Promise<object|null>} 沒有任何專案時回傳 { projectCount: 0, solutions }
 */
async function loadWorkspace(root) {
  const { found, solutions } = await scanProjects(root);
  if (!found.length) return { t: 'workspace', name: path.basename(root), path: root, dir: root, projectCount: 0, solutions, children: [] };

  // 同一資料夾有多種專案檔時：Maven/Gradle 優先，其次 MSBuild、npm、composer
  const PRI = { maven: 0, gradle: 0, msbuild: 1, npm: 2, composer: 3 };
  const byDir = new Map();
  for (const f of found) {
    const cur = byDir.get(f.dir);
    if (!cur || PRI[f.type] < PRI[cur.type]) byDir.set(f.dir, f);
  }
  // Gradle 子專案：settings.gradle 有 include 的資料夾，若自己只有 build.gradle 也算專案（已被掃描到）
  const projects = [...byDir.values()].sort((a, b) => a.dir.length - b.dir.length);
  const dirs = projects.map((p) => p.dir);

  const nodes = new Map();
  for (const p of projects) {
    // 子專案的資料夾不放進上層專案的檔案樹
    const skipAbs = new Set(dirs.filter((d) => d !== p.dir && d.startsWith(p.dir + path.sep)));
    let node;
    try {
      if (p.type === 'maven') node = await loadMaven(p, skipAbs);
      else if (p.type === 'gradle') node = await loadGradle(p, skipAbs);
      else if (p.type === 'npm') node = await loadNpm(p, skipAbs);
      else if (p.type === 'composer') node = await loadComposer(p, skipAbs);
      else node = await solution.loadProject(p.file);
    } catch (e) {
      node = { t: 'project', name: path.basename(p.dir), path: p.file, dir: p.dir, lang: 'other', error: e.message, children: [] };
    }
    nodes.set(p.dir, node);
  }

  // 巢狀：子專案放在最近的上層專案底下（例如 Maven 模組）
  const top = [];
  for (const p of projects) {
    const node = nodes.get(p.dir);
    let parent = null;
    for (const q of projects) {
      if (q.dir !== p.dir && p.dir.startsWith(q.dir + path.sep) && (!parent || q.dir.length > parent.dir.length)) parent = q;
    }
    if (parent) {
      const pn = nodes.get(parent.dir);
      pn.children.push(node);
      sortNodes(pn.children);
    } else top.push(node);
  }

  // 根目錄本身不是專案時：列出專案以外的根層項目
  const rootIsProject = byDir.has(root);
  let loose = [];
  if (!rootIsProject) {
    const projectAncestors = new Set();
    for (const d of dirs) {
      let cur = d;
      while (cur.startsWith(root + path.sep)) {
        projectAncestors.add(cur);
        cur = path.dirname(cur);
      }
    }
    const entries = await fsp.readdir(root, { withFileTypes: true }).catch(() => []);
    for (const e of entries) {
      const abs = path.join(root, e.name);
      if (e.isFile() && !SKIP_FILES.test(e.name)) loose.push({ t: 'file', name: e.name, path: abs, children: [] });
      else if (e.isDirectory() && !ALWAYS_SKIP.has(e.name) && !e.name.startsWith('.') && !projectAncestors.has(abs)) {
        loose.push({ t: 'folder', name: e.name, path: abs, children: await fileTree(abs, {}) });
      } else if (e.isDirectory() && projectAncestors.has(abs) && !byDir.has(abs)) {
        // 中間層資料夾（例如 apps/ 底下有多個專案）：不另外列出
      }
    }
    sortNodes(loose);
  }

  top.sort((a, b) => collator.compare(a.name, b.name));
  return {
    t: 'workspace',
    name: path.basename(root),
    path: root,
    dir: root,
    projectCount: projects.length,
    solutions,
    children: [...top, ...loose],
  };
}

module.exports = { loadWorkspace, scanProjects, packageView };
