'use strict';
/**
 * 搜尋與取代的共用邏輯（主程序與前端共用，前端由 esbuild 打包）
 * 一律以「行」為單位比對，換行字元原樣保留。
 */

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * @param {string} query
 * @param {{isRegex?:boolean, matchCase?:boolean, wholeWord?:boolean}} opts
 * @returns {RegExp} 一定帶 g 旗標
 */
function buildRegex(query, opts = {}) {
  if (!query) throw new Error('請輸入要搜尋的文字');
  const src = opts.isRegex ? query : escapeRegExp(query);
  const flags = 'g' + (opts.matchCase ? '' : 'i');
  try {
    // 全字比對：前後不能是字母、數字、底線（中文字也算字母）
    const s = opts.wholeWord ? `(?<![\\p{L}\\p{N}_])(?:${src})(?![\\p{L}\\p{N}_])` : src;
    return new RegExp(s, flags + 'u');
  } catch (e) {
    if (!opts.isRegex) throw e;
    // 不相容 u 旗標的正規表示式（例如 \- ），改用一般模式
    const s = opts.wholeWord ? `(?<!\\w)(?:${src})(?!\\w)` : src;
    return new RegExp(s, flags);
  }
}

/** 找出一行裡所有符合的位置：[{col, len}]（col 由 0 起算，UTF-16 單位） */
function findInLine(re, lineText, max = 1000) {
  const out = [];
  re.lastIndex = 0;
  let m;
  while ((m = re.exec(lineText)) && out.length < max) {
    out.push({ col: m.index, len: m[0].length });
    if (m[0].length === 0) re.lastIndex++;
  }
  re.lastIndex = 0;
  return out;
}

/** 依原本的換行拆行：lines 與 eols 交錯，組回去時完全一致 */
function splitLines(text) {
  const parts = text.split(/(\r\n|\n|\r)/);
  const lines = [];
  const eols = [];
  for (let i = 0; i < parts.length; i += 2) {
    lines.push(parts[i]);
    eols.push(parts[i + 1] || '');
  }
  return { lines, eols };
}

function joinLines(lines, eols) {
  let s = '';
  for (let i = 0; i < lines.length; i++) s += lines[i] + eols[i];
  return s;
}

/**
 * 取代字串展開：$& 整段、$1~$99 群組、$<name> 具名群組、$$ 錢號；
 * 正規表示式模式另外支援 \n \t。
 */
function makeReplacer(replacement, isRegex) {
  if (!isRegex) return () => replacement;
  const rep = replacement.replace(/\\(n|t|\\)/g, (_, c) => (c === 'n' ? '\n' : c === 't' ? '\t' : '\\'));
  return (...args) => {
    let groups = null;
    if (typeof args[args.length - 1] === 'object' && args[args.length - 1] !== null) groups = args.pop();
    args.pop(); // 整個字串
    args.pop(); // 位置
    const [match, ...caps] = args;
    return rep.replace(/\$(\$|&|<([^>]+)>|(\d{1,2}))/g, (all, what, name, num) => {
      if (what === '$') return '$';
      if (what === '&') return match;
      if (name !== undefined) return groups && groups[name] != null ? groups[name] : '';
      const n = parseInt(num, 10);
      if (n >= 1 && n <= caps.length) return caps[n - 1] ?? '';
      // $12 不存在時試試 $1 加上 '2'
      if (num.length === 2) {
        const n1 = parseInt(num[0], 10);
        if (n1 >= 1 && n1 <= caps.length) return (caps[n1 - 1] ?? '') + num[1];
      }
      return all;
    });
  };
}

/**
 * 整份文字取代
 * @returns {{text:string, count:number}}
 */
function replaceInText(text, re, replacement, isRegex) {
  const { lines, eols } = splitLines(text);
  const replacer = makeReplacer(replacement, isRegex);
  let count = 0;
  for (let i = 0; i < lines.length; i++) {
    re.lastIndex = 0;
    if (!re.test(lines[i])) continue;
    re.lastIndex = 0;
    lines[i] = lines[i].replace(re, (...a) => {
      count++;
      return replacer(...a);
    });
  }
  re.lastIndex = 0;
  return { text: joinLines(lines, eols), count };
}

/** 只取代一行裡的第 n 個符合項（從 0 起算） */
function replaceNthInLine(lineText, re, n, replacement, isRegex) {
  const replacer = makeReplacer(replacement, isRegex);
  let i = 0;
  re.lastIndex = 0;
  const out = lineText.replace(re, (...a) => (i++ === n ? replacer(...a) : a[0]));
  re.lastIndex = 0;
  return out;
}

/** 搜尋結果的預覽文字：太長時只取符合處附近 */
function previewOf(lineText, col, len, width = 200) {
  let start = 0;
  let text = lineText;
  if (lineText.length > width) {
    start = Math.max(0, col - 40);
    text = lineText.slice(start, start + width);
  }
  // 去掉開頭空白
  const lead = text.length - text.trimStart().length;
  const trimmed = text.trimStart();
  const s = Math.max(0, col - start - lead);
  return { text: trimmed, start: s, end: Math.min(trimmed.length, s + len), cut: start > 0 };
}

module.exports = { escapeRegExp, buildRegex, findInLine, splitLines, joinLines, makeReplacer, replaceInText, replaceNthInLine, previewOf };
