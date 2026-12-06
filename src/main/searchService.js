'use strict';
/**
 * 跨檔案搜尋、取代，以及快速開檔用的檔案清單
 * 每個檔案依自己的編碼（Big5、UTF-8…）解碼後再比對，取代後照原編碼、BOM、換行寫回。
 */
const fsp = require('fs/promises');
const path = require('path');
const picomatch = require('picomatch');
const enc = require('./encoding');
const ts = require('../shared/textSearch');

/** 預設排除的資料夾（可在搜尋面板取消） */
const DEFAULT_EXCLUDE_DIRS = new Set([
  'node_modules', 'bin', 'obj', 'dist', 'build', 'out', 'target', 'vendor', 'packages', 'coverage',
  '.gradle', '.next', '.nuxt', '__pycache__', '.cache',
]);
/** 一律略過 */
const ALWAYS_SKIP = new Set(['.git', '.svn', '.hg', '.vs', '.idea', '.DS_Store', 'Thumbs.db']);
/** 看副檔名就知道是二進位檔，不必讀取 */
const BINARY_EXT = new Set([
  'exe', 'dll', 'pdb', 'obj', 'lib', 'so', 'dylib', 'class', 'jar', 'war', 'ear', 'nupkg', 'snk', 'pfx',
  'png', 'jpg', 'jpeg', 'gif', 'bmp', 'ico', 'icns', 'tif', 'tiff', 'webp', 'psd',
  'zip', '7z', 'rar', 'gz', 'tgz', 'bz2', 'xz', 'tar',
  'pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'mdb', 'accdb', 'mdf', 'ldf', 'sqlite', 'db',
  'mp3', 'mp4', 'avi', 'mov', 'wav', 'ttf', 'otf', 'woff', 'woff2', 'eot', 'cache', 'suo', 'user',
]);

const MAX_FILE_SIZE = 5 * 1024 * 1024;

function toPosix(p) {
  return p.split(path.sep).join('/');
}

/** "*.vb, src/**" → 比對函式；沒有 / 的樣式比對任何層級 */
function buildMatcher(patternText) {
  const list = String(patternText || '')
    .split(',')
    .map((s) => s.trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/$/, ''))
    .filter(Boolean);
  if (!list.length) return null;
  const globs = [];
  for (const p of list) {
    if (p.includes('/')) globs.push(p, `${p}/**`);
    else globs.push(`**/${p}`, `**/${p}/**`);
  }
  return picomatch(globs, { dot: true, nocase: process.platform !== 'linux' });
}

/**
 * 走訪資料夾，逐一產生檔案
 * @param {string} root
 * @param {{include?:string, exclude?:string, useDefaultExcludes?:boolean}} opts
 * @param {{cancelled:boolean}} token
 */
async function* walk(root, opts = {}, token = { cancelled: false }) {
  const include = buildMatcher(opts.include);
  const exclude = buildMatcher(opts.exclude);
  const useDefault = opts.useDefaultExcludes !== false;
  const stack = [root];
  while (stack.length) {
    if (token.cancelled) return;
    const dir = stack.pop();
    let entries;
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((a, b) => (a.name < b.name ? 1 : -1)); // 由 stack 取出時是遞增順序
    const dirs = [];
    for (const e of entries) {
      if (ALWAYS_SKIP.has(e.name)) continue;
      const full = path.join(dir, e.name);
      const rel = toPosix(path.relative(root, full));
      if (e.isDirectory()) {
        if (useDefault && DEFAULT_EXCLUDE_DIRS.has(e.name)) continue;
        if (exclude && exclude(rel)) continue;
        dirs.push(full);
      } else if (e.isFile()) {
        if (exclude && exclude(rel)) continue;
        if (include && !include(rel)) continue;
        yield { full, rel, name: e.name };
      }
      // 捷徑（symlink）不跟隨，避免無窮迴圈
    }
    for (let i = dirs.length - 1; i >= 0; i--) stack.push(dirs[i]);
  }
}

function extOf(name) {
  const i = name.lastIndexOf('.');
  return i > 0 ? name.slice(i + 1).toLowerCase() : '';
}

/**
 * 搜尋
 * @param {object} req { root, query, isRegex, matchCase, wholeWord, include, exclude, useDefaultExcludes, skipPaths[], maxResults }
 * @param {(files:object[])=>void} onBatch 分批回傳結果
 * @param {{cancelled:boolean}} token
 */
async function search(req, onBatch, token) {
  const t0 = Date.now();
  const re = ts.buildRegex(req.query, req);
  const skip = new Set((req.skipPaths || []).map((p) => path.resolve(p)));
  const maxResults = req.maxResults || 10000;
  let batch = [];
  let lastFlush = Date.now();
  let fileCount = 0;
  let matchCount = 0;
  let searched = 0;
  let limitHit = false;

  const flush = () => {
    if (batch.length) onBatch(batch);
    batch = [];
    lastFlush = Date.now();
  };

  for await (const f of walk(req.root, req, token)) {
    if (token.cancelled) break;
    if (skip.has(path.resolve(f.full))) continue; // 已開啟的檔案由前端用編輯器內容搜尋
    if (BINARY_EXT.has(extOf(f.name))) continue;
    let buf;
    try {
      const st = await fsp.stat(f.full);
      if (st.size > MAX_FILE_SIZE || st.size === 0) continue;
      buf = await fsp.readFile(f.full);
    } catch {
      continue;
    }
    if (enc.looksBinary(buf)) continue;
    searched++;
    const d = enc.decodeFile(buf);
    const { lines } = ts.splitLines(d.text);
    const matches = [];
    for (let i = 0; i < lines.length; i++) {
      const found = ts.findInLine(re, lines[i]);
      for (const m of found) {
        const pv = ts.previewOf(lines[i], m.col, m.len);
        matches.push({ line: i + 1, col: m.col + 1, len: m.len, preview: pv.text, ps: pv.start, pe: pv.end, cut: pv.cut });
        if (matchCount + matches.length >= maxResults) break;
      }
      if (matchCount + matches.length >= maxResults) {
        limitHit = true;
        break;
      }
    }
    if (matches.length) {
      fileCount++;
      matchCount += matches.length;
      batch.push({ path: f.full, rel: f.rel, encoding: d.encoding, matches });
    }
    if (limitHit) break;
    if (Date.now() - lastFlush > 150) {
      flush();
      await new Promise((r) => setImmediate(r)); // 讓取消與其他 IPC 有機會執行
    }
  }
  flush();
  return { fileCount, matchCount, searched, limitHit, cancelled: token.cancelled, ms: Date.now() - t0 };
}

/**
 * 在未開啟的檔案中取代
 * @param {object} req { paths[], query, isRegex, matchCase, wholeWord, replacement }
 * @param {(p:string)=>boolean} isAllowed
 */
async function replaceInFiles(req, isAllowed) {
  const re = ts.buildRegex(req.query, req);
  const results = [];
  let total = 0;
  for (const p of req.paths) {
    if (!isAllowed(p)) {
      results.push({ path: p, error: '不允許存取' });
      continue;
    }
    try {
      const buf = await fsp.readFile(p);
      if (enc.looksBinary(buf)) continue;
      const d = enc.decodeFile(buf);
      const r = ts.replaceInText(d.text, re, req.replacement, !!req.isRegex);
      if (!r.count) continue;
      const out = enc.encodeFile(r.text, d.encoding, d.bom);
      if (out.lossy) {
        results.push({ path: p, error: 'lossy', char: enc.findUnencodable(r.text, d.encoding), encoding: enc.labelOf(d.encoding) });
        continue;
      }
      await fsp.writeFile(p, out.buffer);
      results.push({ path: p, count: r.count });
      total += r.count;
    } catch (e) {
      results.push({ path: p, error: e.message });
    }
  }
  return { results, total };
}

/** 快速開檔用：資料夾內所有檔案（相對路徑） */
async function listFiles(root, opts = {}) {
  const max = opts.max || 50000;
  const files = [];
  for await (const f of walk(root, { useDefaultExcludes: opts.useDefaultExcludes !== false })) {
    files.push(f.rel);
    if (files.length >= max) return { files, truncated: true };
  }
  return { files, truncated: false };
}

module.exports = { search, replaceInFiles, listFiles, walk, buildMatcher, DEFAULT_EXCLUDE_DIRS };
