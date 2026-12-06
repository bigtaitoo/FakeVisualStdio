// 檔案總管與方案總管的 Git 狀態標示（顏色與字母）
let files = new Map(); // 正規化路徑 -> {letter, cls}
let dirs = new Map(); // 正規化資料夾 -> cls
let caseless = true;
const listeners = new Set();

const norm = (p) => {
  let s = String(p || '').replace(/\\/g, '/').replace(/\/+$/, '');
  return caseless ? s.toLowerCase() : s;
};

const RANK = { c: 5, d: 4, m: 3, u: 2, a: 2, r: 2 };

/** @param {Map<string,{letter:string, cls:string}>} map  @param {string} platform */
export function setGitDecorations(map, platform) {
  caseless = platform !== 'linux';
  files = new Map();
  dirs = new Map();
  for (const [p, d] of map) {
    const k = norm(p);
    files.set(k, d);
    let i = k.lastIndexOf('/');
    while (i > 0) {
      const dir = k.slice(0, i);
      const cur = dirs.get(dir);
      if (!cur || (RANK[d.cls] || 0) > (RANK[cur] || 0)) dirs.set(dir, d.cls);
      i = dir.lastIndexOf('/');
    }
  }
  for (const l of listeners) l();
}

export function onGitDecorations(cb) {
  listeners.add(cb);
}

/** @returns {{cls:string, letter?:string}|null} */
export function gitDecoFor(p, isDir = false) {
  if (!p) return null;
  const k = norm(p);
  if (!isDir) {
    const f = files.get(k);
    if (f) return f;
  }
  const d = dirs.get(k);
  return d ? { cls: d, letter: isDir ? '•' : '' } : null;
}
