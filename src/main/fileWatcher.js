'use strict';
/**
 * 主動檔案監看器（使用 Node.js 內建 fs.watch，自動防抖並過濾大型建置目錄）
 */
const fs = require('fs');
const path = require('path');

const IGNORE_SEGMENTS = new Set([
  '.git', '.svn', '.hg', '.vs', '.idea',
  'node_modules', 'bin', 'obj', 'dist', 'build', 'target', 'vendor', 'packages', '.next', '.nuxt',
]);

function shouldIgnore(relPath) {
  if (!relPath) return false;
  const parts = String(relPath).split(/[\\/]/);
  return parts.some((p) => IGNORE_SEGMENTS.has(p));
}

class FileWatcher {
  /**
   * @param {(payload: { root: string, files: string[] }) => void} onChange
   */
  constructor(onChange) {
    this.onChange = onChange;
    this.watchers = new Map(); // root -> FSWatcher
    this.pending = new Map(); // root -> Set<string>
    this.timers = new Map(); // root -> Timeout
  }

  watch(root) {
    if (!root) return;
    const norm = path.resolve(root);
    if (this.watchers.has(norm)) return;
    try {
      const w = fs.watch(norm, { recursive: true }, (_eventType, filename) => {
        if (filename && shouldIgnore(filename)) return;
        const full = filename ? path.join(norm, filename) : norm;
        if (!this.pending.has(norm)) this.pending.set(norm, new Set());
        this.pending.get(norm).add(full);
        clearTimeout(this.timers.get(norm));
        this.timers.set(
          norm,
          setTimeout(() => {
            const set = this.pending.get(norm);
            this.pending.delete(norm);
            this.timers.delete(norm);
            if (set && set.size) {
              this.onChange({ root: norm, files: [...set].slice(0, 100) });
            }
          }, 350)
        );
      });
      w.on('error', () => {
        this.unwatch(norm);
      });
      this.watchers.set(norm, w);
    } catch {
      /* 不支援遞迴監看或無權限時靜默降級回 focus 輪詢 */
    }
  }

  unwatch(root) {
    if (!root) return;
    const norm = path.resolve(root);
    const w = this.watchers.get(norm);
    if (w) {
      try {
        w.close();
      } catch {
        /* 忽略 */
      }
      this.watchers.delete(norm);
    }
    clearTimeout(this.timers.get(norm));
    this.timers.delete(norm);
    this.pending.delete(norm);
  }

  setRoots(roots) {
    const wanted = new Set((roots || []).filter(Boolean).map((r) => path.resolve(r)));
    for (const existing of [...this.watchers.keys()]) {
      if (!wanted.has(existing)) this.unwatch(existing);
    }
    for (const r of wanted) this.watch(r);
  }

  closeAll() {
    for (const r of [...this.watchers.keys()]) this.unwatch(r);
  }
}

module.exports = { FileWatcher, shouldIgnore };
