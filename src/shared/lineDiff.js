'use strict';
/**
 * 逐行比較（Myers O(ND)），用於編輯器左側的變更標記
 * 回傳的區塊：{ origStart, origCount, modStart, modCount }（行號從 1 開始）
 *  - origCount = 0：新增的行
 *  - modCount = 0：刪除的行（標在 modStart 這一行的上方）
 *  - 其他：修改
 */

const MAX_D = 4000;

function diffLines(a, b) {
  // 去掉頭尾相同的部分
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  if (start === endA && start === endB) return [];
  const A = a.slice(start, endA);
  const B = b.slice(start, endB);
  const edits = myers(A, B);
  if (!edits) return [{ origStart: start + 1, origCount: A.length, modStart: start + 1, modCount: B.length }];
  return toHunks(edits, start);
}

/** 回傳每一步的操作：0 相同、-1 刪除（A）、1 新增（B）；差異太大時回傳 null */
function myers(A, B) {
  const n = A.length;
  const m = B.length;
  if (!n) return new Array(m).fill(1);
  if (!m) return new Array(n).fill(-1);
  // 字串轉成數字加速比較
  const ids = new Map();
  const idOf = (s) => {
    let v = ids.get(s);
    if (v === undefined) ids.set(s, (v = ids.size));
    return v;
  };
  const a = A.map(idOf);
  const b = B.map(idOf);
  const max = Math.min(n + m, MAX_D);
  const off = max + 1;
  let v = new Int32Array(2 * max + 3);
  const trace = [];
  for (let d = 0; d <= max; d++) {
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      let x;
      if (k === -d || (k !== d && v[off + k - 1] < v[off + k + 1])) x = v[off + k + 1];
      else x = v[off + k - 1] + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x++;
        y++;
      }
      v[off + k] = x;
      if (x >= n && y >= m) return backtrack(trace, v, d, n, m, off);
    }
  }
  return null;
}

function backtrack(trace, vLast, dEnd, n, m, off) {
  const ops = [];
  let x = n;
  let y = m;
  for (let d = dEnd; d > 0; d--) {
    const v = trace[d];
    const k = x - y;
    const prevK = k === -d || (k !== d && v[off + k - 1] < v[off + k + 1]) ? k + 1 : k - 1;
    const prevX = v[off + prevK];
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) {
      ops.push(0);
      x--;
      y--;
    }
    if (x === prevX) {
      ops.push(1);
      y--;
    } else {
      ops.push(-1);
      x--;
    }
  }
  while (x > 0 && y > 0) {
    ops.push(0);
    x--;
    y--;
  }
  return ops.reverse();
}

function toHunks(ops, base) {
  const hunks = [];
  let i = base;
  let j = base;
  let k = 0;
  while (k < ops.length) {
    if (ops[k] === 0) {
      i++;
      j++;
      k++;
      continue;
    }
    const h = { origStart: i + 1, origCount: 0, modStart: j + 1, modCount: 0 };
    while (k < ops.length && ops[k] !== 0) {
      if (ops[k] === -1) {
        h.origCount++;
        i++;
      } else {
        h.modCount++;
        j++;
      }
      k++;
    }
    hunks.push(h);
  }
  return hunks;
}

/** 把區塊轉成編輯器標記：{ type:'added'|'modified'|'deleted', start, end }（修改後檔案的行號） */
function gutterMarks(hunks) {
  return hunks.map((h) => {
    if (!h.origCount) return { type: 'added', start: h.modStart, end: h.modStart + h.modCount - 1, hunk: h };
    if (!h.modCount) return { type: 'deleted', start: Math.max(1, h.modStart - 1), end: Math.max(1, h.modStart - 1), hunk: h };
    return { type: 'modified', start: h.modStart, end: h.modStart + h.modCount - 1, hunk: h };
  });
}

/** 依換行切行（\r\n 與 \n 都視為換行） */
const splitLines = (text) => text.split(/\r?\n/);

module.exports = { diffLines, gutterMarks, splitLines };
