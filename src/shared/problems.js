'use strict';
/**
 * 從建置 / 執行的輸出解析錯誤與警告（problem matcher）
 * 支援：dotnet / MSBuild（VB、C#）、TypeScript、javac、Maven、Gradle（Kotlin）、PHP、Node.js
 *
 * 回傳 [{ file, line, col, severity:'error'|'warning', code, message, source }]
 */
const path = require('path');

// eslint-disable-next-line no-control-regex
const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*\x07|\x1b[()][0-9A-Za-z]/g;
const stripAnsi = (s) => String(s).replace(ANSI, '');

/** Windows 路徑（C:\…）用 path.win32 處理，其餘用目前平台 */
const winLike = (p) => /^[A-Za-z]:[\\/]/.test(p || '');
const P = (p) => (winLike(p) ? path.win32 : path);

/** 依工作目錄解析相對路徑；file:// 也轉成路徑 */
function resolveFile(f, cwd) {
  if (!f) return null;
  f = f.trim().replace(/^file:\/\//, '');
  if (/^\/[A-Za-z]:\//.test(f)) f = f.slice(1); // file:///C:/…
  if (path.isAbsolute(f) || winLike(f)) return f;
  return cwd ? P(cwd).resolve(cwd, f) : f;
}
function dirOf(f) {
  return P(f).dirname(f);
}

const MATCHERS = [
  // MSBuild / dotnet / tsc：path(line,col): error CODE: message [project]
  {
    source: 'msbuild',
    re: /^\s*(.+?)\((\d+)(?:,(\d+))?(?:,\d+,\d+)?\)\s*:\s*(?:\w+\s+)?(error|warning)\s+([A-Za-z]+\d+)\s*:\s*(.*?)(?:\s+\[([^\]]+)\])?\s*$/,
    map: (m, cwd) => {
      // 相對路徑以專案檔所在的資料夾為準
      const base = m[7] && /proj$/i.test(m[7].trim()) ? dirOf(resolveFile(m[7], cwd)) : cwd;
      return { file: resolveFile(m[1], base), line: +m[2], col: +(m[3] || 1), severity: m[4], code: m[5], message: m[6] };
    },
  },
  // MSBuild 沒有檔案位置的錯誤：MSBUILD : error MSB1009: … / CSC : error CS…
  {
    source: 'msbuild',
    re: /^\s*([A-Za-z.]+)\s*:\s*(error|warning)\s+([A-Za-z]+\d+)\s*:\s*(.*?)(?:\s+\[([^\]]+)\])?\s*$/,
    map: (m) => ({ file: null, line: 0, col: 0, severity: m[2], code: m[3], message: m[4] }),
  },
  // Maven：[ERROR] /path/File.java:[12,5] message
  {
    source: 'maven',
    re: /^\[(ERROR|WARNING)\]\s+(.+?\.(?:java|kt|groovy|scala)):\[(\d+),(\d+)\]\s*(.*)$/,
    map: (m, cwd) => ({ file: resolveFile(m[2], cwd), line: +m[3], col: +m[4], severity: m[1] === 'ERROR' ? 'error' : 'warning', code: '', message: m[5] }),
  },
  // javac / Gradle：/path/File.java:12: error: message
  {
    source: 'javac',
    re: /^(.+?\.(?:java|groovy|scala)):(\d+):\s*(error|warning):\s*(.*)$/,
    map: (m, cwd) => ({ file: resolveFile(m[1], cwd), line: +m[2], col: 1, severity: m[3], code: '', message: m[4] }),
  },
  // Kotlin：e: file:///path/File.kt:12:5 message
  {
    source: 'kotlin',
    re: /^([ew]):\s+(\S+?\.kts?):(\d+):(\d+)\s+(.*)$/,
    map: (m, cwd) => ({ file: resolveFile(m[2], cwd), line: +m[3], col: +m[4], severity: m[1] === 'e' ? 'error' : 'warning', code: '', message: m[5] }),
  },
  // PHP：PHP Parse error:  syntax error, … in /path/file.php on line 5
  {
    source: 'php',
    re: /^(?:PHP\s+)?(Parse error|Fatal error|Warning|Deprecated|Notice):\s*(.*?)\s+in\s+(.+?\.(?:php|phtml|inc))(?:\s+on line\s+|:)(\d+)/,
    map: (m, cwd) => ({ file: resolveFile(m[3], cwd), line: +m[4], col: 1, severity: /error/i.test(m[1]) ? 'error' : 'warning', code: m[1], message: m[2] }),
  },
];

/**
 * @param {string} text 輸出（可含 ANSI 色碼）
 * @param {string} cwd 工作目錄
 */
function parseProblems(text, cwd) {
  const lines = stripAnsi(text).split(/\r?\n/);
  const out = [];
  const seen = new Set();
  const push = (p, source) => {
    if (!p.message) return;
    const key = `${p.file}|${p.line}|${p.col}|${p.code}|${p.message}`;
    if (seen.has(key)) return; // dotnet 會在結尾重複列出
    seen.add(key);
    out.push({ ...p, source });
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    // Node.js：/path/file.js:12 接著幾行後是 SyntaxError: …
    const nm = line.match(/^(\/.+?\.(?:m?js|cjs|ts)|[A-Za-z]:\\.+?\.(?:m?js|cjs|ts)):(\d+)$/);
    if (nm) {
      for (let j = i + 1; j < Math.min(lines.length, i + 8); j++) {
        const em = lines[j].match(/^(\w*Error):\s*(.*)$/);
        if (em) {
          let col = 1;
          // 第 i+2 行通常是 ^^^ 指標
          const caret = lines.slice(i + 1, j).find((l) => /^\s*\^+\s*$/.test(l));
          if (caret) col = caret.indexOf('^') + 1;
          push({ file: nm[1], line: +nm[2], col, severity: 'error', code: em[1], message: em[2] }, 'node');
          break;
        }
      }
      continue;
    }
    for (const mt of MATCHERS) {
      const m = line.match(mt.re);
      if (m) {
        push(mt.map(m, cwd), mt.source);
        break;
      }
    }
  }
  return out;
}

module.exports = { parseProblems, stripAnsi };
