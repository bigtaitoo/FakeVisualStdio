'use strict';
/**
 * 檔案服務：列目錄、讀檔、存檔
 * 只允許存取「已開啟的資料夾」底下的檔案，以及使用者用對話框個別開啟的檔案。
 */
const fs = require('fs/promises');
const path = require('path');
const enc = require('./encoding');

/** 檔案樹預設隱藏的項目 */
const HIDDEN = new Set(['.git', '.svn', '.hg', '.vs', '.idea', '.DS_Store', 'Thumbs.db', 'desktop.ini']);

/** 超過這個大小不開啟（避免卡住） */
const MAX_FILE_SIZE = 50 * 1024 * 1024;

const allowedRoots = new Set();
const allowedFiles = new Set();

function norm(p) {
  return path.resolve(p);
}

function allowRoot(dir) {
  allowedRoots.add(norm(dir));
}

function allowFile(file) {
  allowedFiles.add(norm(file));
}

function isAllowed(p) {
  const target = norm(p);
  if (allowedFiles.has(target)) return true;
  for (const root of allowedRoots) {
    if (target === root || target.startsWith(root + path.sep)) return true;
  }
  return false;
}

/** 已開啟的資料夾本身、其中的路徑，或包含它的上層資料夾（例如 Git 存放庫根目錄） */
function isRelated(p) {
  if (isAllowed(p)) return true;
  const target = norm(p);
  for (const root of allowedRoots) if (root.startsWith(target.endsWith(path.sep) ? target : target + path.sep)) return true;
  return false;
}

function assertAllowed(p) {
  if (!isAllowed(p)) throw new Error(`不允許存取此路徑：${p}`);
}

const collator = new Intl.Collator('zh-Hant', { numeric: true, sensitivity: 'base' });

async function listDir(dir) {
  assertAllowed(dir);
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const out = [];
  for (const e of entries) {
    if (HIDDEN.has(e.name)) continue;
    const full = path.join(dir, e.name);
    let type = e.isDirectory() ? 'dir' : 'file';
    if (e.isSymbolicLink()) {
      try {
        const st = await fs.stat(full);
        type = st.isDirectory() ? 'dir' : 'file';
      } catch {
        continue; // 斷掉的捷徑
      }
    }
    out.push({ name: e.name, path: full, type });
  }
  out.sort((a, b) => (a.type === b.type ? collator.compare(a.name, b.name) : a.type === 'dir' ? -1 : 1));
  return out;
}

async function readFile(file, forceEncoding) {
  assertAllowed(file);
  const st = await fs.stat(file);
  if (st.size > MAX_FILE_SIZE) {
    return { error: 'tooLarge', size: st.size };
  }
  const buf = await fs.readFile(file);
  if (enc.looksBinary(buf)) {
    return { error: 'binary', size: st.size };
  }
  if (forceEncoding && !enc.isEncodingSupported(forceEncoding)) {
    throw new Error(`不支援的編碼：${forceEncoding}`);
  }
  const r = enc.decodeFile(buf, forceEncoding);
  return {
    text: r.text,
    encoding: r.encoding,
    encodingLabel: enc.labelOf(r.encoding),
    bom: r.bom,
    guessed: r.guessed,
    eol: r.eol,
    mixedEol: r.mixed,
    mtimeMs: st.mtimeMs,
    size: st.size,
  };
}

/**
 * 存檔
 * @param {object} req
 * @param {string} req.path
 * @param {string} req.text
 * @param {string} req.encoding
 * @param {boolean} req.bom
 * @param {number} [req.expectedMtimeMs] 開檔時的修改時間；不同代表被別的程式改過
 * @param {boolean} [req.allowLossy] 編碼無法表示的字元仍照存（會變成 ?）
 * @param {boolean} [req.force] 忽略外部修改，直接覆寫
 */
async function writeFile(req) {
  assertAllowed(req.path);
  if (!req.force && req.expectedMtimeMs) {
    try {
      const st = await fs.stat(req.path);
      if (Math.abs(st.mtimeMs - req.expectedMtimeMs) > 1) {
        return { conflict: true };
      }
    } catch {
      /* 檔案被刪除：直接重建 */
    }
  }
  const { buffer, lossy } = enc.encodeFile(req.text, req.encoding, req.bom);
  if (lossy && !req.allowLossy) {
    return { lossy: true, char: enc.findUnencodable(req.text, req.encoding) };
  }
  await fs.writeFile(req.path, buffer);
  const st = await fs.stat(req.path);
  return { ok: true, mtimeMs: st.mtimeMs, size: st.size };
}

async function stat(p) {
  assertAllowed(p);
  const st = await fs.stat(p);
  return { mtimeMs: st.mtimeMs, size: st.size, isDir: st.isDirectory() };
}

module.exports = { allowRoot, allowFile, isAllowed, isRelated, listDir, readFile, writeFile, stat, ENCODINGS: enc.ENCODINGS };
