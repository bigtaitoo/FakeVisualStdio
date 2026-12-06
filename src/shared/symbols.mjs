// 大綱（文件符號）解析器
// 以規則解析 VB.NET、C#、Java、PHP、JavaScript/TypeScript 的類別、方法、屬性等。
// 不需要語言伺服器；有 LSP 時改用 LSP 的結果。
//
// 回傳：[{ name, detail, kind, line, endLine, children: [] }]，line/endLine 為 1 起算。
// kind 使用 Monaco 的 SymbolKind 數值。

export const SymbolKind = {
  File: 0, Module: 1, Namespace: 2, Package: 3, Class: 4, Method: 5, Property: 6, Field: 7,
  Constructor: 8, Enum: 9, Interface: 10, Function: 11, Variable: 12, Constant: 13,
  EnumMember: 21, Struct: 22, Event: 23, Operator: 24,
};

const K = SymbolKind;
const TYPE_KINDS = new Set([K.Class, K.Interface, K.Struct, K.Enum, K.Module]);

export function parseSymbols(text, languageId) {
  try {
    switch (languageId) {
      case 'vb':
        return parseVb(text);
      case 'csharp':
      case 'java':
      case 'php':
      case 'javascript':
      case 'typescript':
        return parseBraces(text, languageId);
      default:
        return [];
    }
  } catch (e) {
    console.error('大綱解析失敗', e);
    return [];
  }
}

/** 攤平成清單（快速開檔 @ 符號用），含所屬容器名稱 */
export function flattenSymbols(symbols, container = '') {
  const out = [];
  for (const s of symbols) {
    out.push({ ...s, container });
    if (s.children && s.children.length) out.push(...flattenSymbols(s.children, s.name));
  }
  return out;
}

/** 找出包含指定行的最內層符號（大綱面板標示目前位置用） */
export function symbolAtLine(symbols, line) {
  for (const s of symbols) {
    if (line >= s.line && line <= s.endLine) {
      return symbolAtLine(s.children || [], line) || s;
    }
  }
  return null;
}

function condense(s, max = 80) {
  s = s.replace(/\s+/g, ' ').trim();
  return s.length > max ? s.slice(0, max - 1) + '…' : s;
}

function sym(name, kind, line, detail = '') {
  return { name, detail, kind, line, endLine: line, children: [] };
}

// ====================================================================== VB.NET

const VB_MODIFIERS =
  /^(?:(?:Public|Private|Protected|Friend|Shared|Shadows|Overrides|Overridable|NotOverridable|MustOverride|MustInherit|NotInheritable|Partial|ReadOnly|WriteOnly|Default|Overloads|Static|Async|Iterator|Widening|Narrowing|WithEvents|Dim)\s+)+/i;

/** 去掉 VB 的字串內容與註解 */
function vbCode(line) {
  let out = '';
  let inStr = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (inStr) {
      if (c === '"') {
        if (line[i + 1] === '"') i++;
        else {
          inStr = false;
          out += '"';
        }
      }
      continue;
    }
    if (c === '"') {
      inStr = true;
      out += '"';
      continue;
    }
    if (c === "'" || c === '‘' || c === '’') break;
    out += c;
  }
  out = out.replace(/^\s*REM\b.*$/i, '');
  return out.trim();
}

function parseVb(text) {
  const raw = text.split(/\r?\n/);
  // 合併以「 _」接續的行
  const lines = [];
  for (let i = 0; i < raw.length; i++) {
    let code = vbCode(raw[i]);
    let start = i;
    while (/\s_$/.test(code) && i + 1 < raw.length) {
      i++;
      // 只有屬性（<Serializable()> _）的行：宣告從下一行開始
      if (/^(<[^>]*>\s*)+_$/.test(code.trim())) start = i;
      code = code.replace(/\s_$/, ' ') + vbCode(raw[i]);
    }
    lines.push({ code, line: start + 1, last: i + 1 });
  }

  const root = [];
  /** @type {{sym:any, kind:string}[]} */
  const stack = [];
  let lambdaDepth = 0;
  const parentSym = () => {
    for (let i = stack.length - 1; i >= 0; i--) if (stack[i].sym) return stack[i].sym;
    return null;
  };
  const top = () => stack[stack.length - 1];
  const add = (s) => {
    const p = parentSym();
    (p ? p.children : root).push(s);
  };
  const inMethod = () => stack.some((f) => /^(sub|function|property|operator|event|get|set)$/.test(f.kind));

  const nextCode = (idx) => {
    for (let j = idx + 1; j < lines.length; j++) if (lines[j].code) return lines[j].code;
    return '';
  };

  for (let idx = 0; idx < lines.length; idx++) {
    let { code, line } = lines[idx];
    if (!code) continue;
    code = code.replace(/^(<[^>]*>\s*)+/, ''); // 屬性 <Serializable()>
    if (!code) continue;

    // ---- End xxx
    const end = code.match(/^End\s+(Namespace|Class|Module|Structure|Interface|Enum|Sub|Function|Property|Event|Operator|Get|Set)\b/i);
    if (end) {
      const kw = end[1].toLowerCase();
      if ((kw === 'sub' || kw === 'function') && lambdaDepth > 0) {
        lambdaDepth--;
        continue;
      }
      // 往下找相符的區塊
      for (let i = stack.length - 1; i >= 0; i--) {
        if (stack[i].kind === kw) {
          for (let j = stack.length - 1; j >= i; j--) if (stack[j].sym) stack[j].sym.endLine = lines[idx].last;
          stack.length = i;
          break;
        }
      }
      continue;
    }

    // 方法內：只追蹤多行 lambda 與 Get/Set
    if (inMethod()) {
      if (/\b(Sub|Function)\s*\([^)]*\)\s*(As\s+[\w.()]+)?\s*$/i.test(code) && !/^(?:Sub|Function)\s+\w/i.test(code.replace(VB_MODIFIERS, ''))) {
        lambdaDepth++;
      } else if (top() && top().kind === 'property' && /^((Public|Private|Protected|Friend)\s+)*(Get|Set)\b/i.test(code)) {
        stack.push({ sym: null, kind: /\bGet\b/i.test(code) ? 'get' : 'set' });
      }
      continue;
    }

    const parent = top();
    const inInterface = parent && parent.kind === 'interface';

    // ---- Enum 成員
    if (parent && parent.kind === 'enum') {
      const m = code.match(/^\[?([A-Za-z_]\w*)\]?\s*(=.*)?$/);
      if (m) add(sym(m[1], K.EnumMember, line, m[2] ? condense(m[2].slice(1)) : ''));
      continue;
    }

    const mustOverride = /\bMustOverride\b/i.test(code);
    const body = code.replace(VB_MODIFIERS, '');
    const hadModifier = body.length !== code.length;
    let m;

    if ((m = body.match(/^Namespace\s+([\w.]+)/i))) {
      const s = sym(m[1], K.Namespace, line);
      add(s);
      stack.push({ sym: s, kind: 'namespace' });
    } else if ((m = body.match(/^(Class|Module|Structure|Interface|Enum)\s+\[?(\w+)\]?(.*)$/i))) {
      const kw = m[1].toLowerCase();
      const kind = { class: K.Class, module: K.Module, structure: K.Struct, interface: K.Interface, enum: K.Enum }[kw];
      const s = sym(m[2], kind, line, condense(m[3].replace(/^\s*\(Of\s+/i, '(Of ')));
      add(s);
      stack.push({ sym: s, kind: kw });
    } else if ((m = body.match(/^Declare\s+(?:(?:Auto|Ansi|Unicode)\s+)?(Sub|Function)\s+(\w+)(.*)$/i))) {
      add(sym(m[2], K.Function, line, condense(m[3])));
    } else if ((m = body.match(/^Delegate\s+(Sub|Function)\s+(\w+)(.*)$/i))) {
      add(sym(m[2], K.Function, line, condense(m[3])));
    } else if ((m = body.match(/^(Sub|Function)\s+\[?(\w+)\]?(.*)$/i))) {
      const kw = m[1].toLowerCase();
      const isCtor = kw === 'sub' && m[2].toLowerCase() === 'new';
      const s = sym(isCtor ? 'New' : m[2], isCtor ? K.Constructor : K.Method, line, condense(m[3].replace(/\bHandles\b.*$/i, '').trim()));
      add(s);
      if (!inInterface && !mustOverride) stack.push({ sym: s, kind: kw });
    } else if ((m = body.match(/^Custom\s+Event\s+(\w+)(.*)$/i))) {
      const s = sym(m[1], K.Event, line, condense(m[2]));
      add(s);
      stack.push({ sym: s, kind: 'event' });
    } else if ((m = body.match(/^Event\s+(\w+)(.*)$/i))) {
      add(sym(m[1], K.Event, line, condense(m[2])));
    } else if ((m = body.match(/^Operator\s+(\S+?)\s*(\(.*)$/i))) {
      const s = sym(m[1], K.Operator, line, condense(m[2]));
      add(s);
      if (!inInterface) stack.push({ sym: s, kind: 'operator' });
    } else if ((m = body.match(/^Property\s+\[?(\w+)\]?(.*)$/i))) {
      const s = sym(m[1], K.Property, line, condense(m[2]));
      add(s);
      const next = nextCode(idx).replace(/^(<[^>]*>\s*)+/, '');
      const isBlock = !inInterface && !mustOverride && /^((Public|Private|Protected|Friend)\s+)*(Get|Set)\b/i.test(next);
      if (isBlock) stack.push({ sym: s, kind: 'property' });
    } else if (parent && /^(class|module|structure)$/.test(parent.kind)) {
      // 欄位與常數：Dim x As Integer / Private Const MAX = 10 / Public WithEvents btn As Button
      if ((m = body.match(/^Const\s+(\w+)(.*)$/i))) {
        add(sym(m[1], K.Constant, line, condense(m[2])));
      } else if (hadModifier && (m = body.match(/^\[?(\w+)\]?(\(\))?\s*(As\b.*|=.*)?$/i))) {
        add(sym(m[1], K.Field, line, condense(m[3] || '')));
      }
    }
  }

  // 沒有正確結束的區塊：延伸到檔尾
  const lastLine = raw.length;
  for (const f of stack) if (f.sym && f.sym.endLine === f.sym.line) f.sym.endLine = lastLine;
  return root;
}

// ====================================================================== 大括號語言

/**
 * 把註解與字串內容換成空白（保留換行與長度），讓後續的大括號計算不受影響。
 */
export function sanitize(text, lang) {
  const out = text.split('');
  const n = text.length;
  const blank = (from, to) => {
    for (let k = from; k < to && k < n; k++) if (out[k] !== '\n' && out[k] !== '\r') out[k] = ' ';
  };

  // PHP：<?php ... ?> 以外的 HTML 全部清空
  if (lang === 'php') {
    let pos = 0;
    let inPhp = false;
    while (pos < n) {
      if (!inPhp) {
        const open = text.indexOf('<?', pos);
        const stop = open < 0 ? n : open;
        blank(pos, stop);
        if (open < 0) break;
        const tagLen = text.startsWith('<?php', open) ? 5 : text.startsWith('<?=', open) ? 3 : 2;
        blank(open, open + tagLen);
        pos = open + tagLen;
        inPhp = true;
      } else {
        // 找結束標記，但要略過字串與註解
        const close = findPhpClose(text, pos);
        if (close < 0) {
          sanitizeCode(text, out, pos, n, lang);
          break;
        }
        sanitizeCode(text, out, pos, close, lang);
        blank(close, close + 2);
        pos = close + 2;
        inPhp = false;
      }
    }
    return out.join('');
  }
  sanitizeCode(text, out, 0, n, lang);
  return out.join('');
}

function findPhpClose(text, from) {
  let i = from;
  const n = text.length;
  while (i < n) {
    const c = text[i];
    if (c === '?' && text[i + 1] === '>') return i;
    if (c === '"' || c === "'") {
      i = skipQuoted(text, i, c);
      continue;
    }
    if (c === '/' && text[i + 1] === '*') {
      const e = text.indexOf('*/', i + 2);
      i = e < 0 ? n : e + 2;
      continue;
    }
    if ((c === '/' && text[i + 1] === '/') || (c === '#' && text[i + 1] !== '[')) {
      // 單行註解遇到 ?> 也會結束
      while (i < n && text[i] !== '\n') {
        if (text[i] === '?' && text[i + 1] === '>') return i;
        i++;
      }
      continue;
    }
    i++;
  }
  return -1;
}

function skipQuoted(text, i, q) {
  const n = text.length;
  i++;
  while (i < n && text[i] !== q) {
    if (text[i] === '\\') i++;
    i++;
  }
  return i + 1;
}

const REGEX_PREV = new Set(['(', ',', '=', ':', '[', '!', '&', '|', '?', '{', '}', ';', '+', '-', '*', '%', '<', '>', '~', '^']);

function sanitizeCode(text, out, from, to, lang) {
  const blank = (a, b) => {
    for (let k = a; k < b && k < to; k++) if (out[k] !== '\n' && out[k] !== '\r') out[k] = ' ';
  };
  const isJs = lang === 'javascript' || lang === 'typescript';
  let i = from;
  let lastSig = ''; // 上一個有意義的字元（判斷 / 是不是正規表示式）
  let lastWord = '';
  let lineStart = true;

  while (i < to) {
    const c = text[i];
    const c2 = text[i + 1];

    if (c === '\n') {
      lineStart = true;
      i++;
      continue;
    }
    if (lineStart && lang === 'csharp' && c === '#') {
      // #region / #if 等前置處理指示詞
      let e = text.indexOf('\n', i);
      if (e < 0 || e > to) e = to;
      blank(i, e);
      i = e;
      continue;
    }
    if (c !== ' ' && c !== '\t' && c !== '\r') lineStart = false;

    // 註解
    if (c === '/' && c2 === '/') {
      let e = text.indexOf('\n', i);
      if (e < 0 || e > to) e = to;
      blank(i, e);
      i = e;
      continue;
    }
    if (lang === 'php' && c === '#' && c2 !== '[') {
      let e = text.indexOf('\n', i);
      if (e < 0 || e > to) e = to;
      blank(i, e);
      i = e;
      continue;
    }
    if (c === '/' && c2 === '*') {
      let e = text.indexOf('*/', i + 2);
      e = e < 0 || e > to ? to : e + 2;
      blank(i, e);
      i = e;
      continue;
    }

    // C# 原始字串 """ 與 Java 文字區塊 """
    if ((lang === 'csharp' || lang === 'java') && c === '"' && c2 === '"' && text[i + 2] === '"') {
      let e = text.indexOf('"""', i + 3);
      e = e < 0 || e > to ? to : e + 3;
      blank(i + 1, e - 1);
      i = e;
      lastSig = '"';
      continue;
    }
    // C# 逐字字串 @"..." / $@"..." / @$"..."
    if (lang === 'csharp' && (c === '@' || c === '$') && (c2 === '"' || ((c2 === '@' || c2 === '$') && text[i + 2] === '"'))) {
      const q = c2 === '"' ? i + 1 : i + 2;
      const verbatim = text.slice(i, q).includes('@');
      let j = q + 1;
      while (j < to) {
        if (text[j] === '"') {
          if (verbatim && text[j + 1] === '"') {
            j += 2;
            continue;
          }
          break;
        }
        if (!verbatim && text[j] === '\\') j++;
        if (!verbatim && text[j] === '\n') break;
        j++;
      }
      blank(q + 1, j);
      i = j + 1;
      lastSig = '"';
      continue;
    }
    // PHP heredoc / nowdoc
    if (lang === 'php' && c === '<' && text.startsWith('<<<', i)) {
      const m = /^<<<[ \t]*(['"]?)([A-Za-z_]\w*)\1/.exec(text.slice(i, i + 80));
      if (m) {
        const re = new RegExp(`\\n[ \\t]*${m[2]}\\b`, 'g');
        re.lastIndex = i;
        const em = re.exec(text);
        const e = em && em.index < to ? em.index + em[0].length : to;
        blank(i + m[0].length, e);
        i = e;
        lastSig = '"';
        continue;
      }
    }
    // 一般字串
    if (c === '"' || c === "'" || (isJs && c === '`')) {
      let j = i + 1;
      while (j < to && text[j] !== c) {
        if (text[j] === '\\') j++;
        else if (c !== '`' && text[j] === '\n') break;
        j++;
      }
      blank(i + 1, j);
      i = j + 1;
      lastSig = '"';
      continue;
    }
    // JS 正規表示式 /.../flags
    if (isJs && c === '/' && (REGEX_PREV.has(lastSig) || lastSig === '' || /^(return|typeof|case|in|of|delete|void|throw|new|yield|await)$/.test(lastWord))) {
      let j = i + 1;
      let inClass = false;
      while (j < to && text[j] !== '\n') {
        if (text[j] === '\\') {
          j += 2;
          continue;
        }
        if (text[j] === '[') inClass = true;
        else if (text[j] === ']') inClass = false;
        else if (text[j] === '/' && !inClass) break;
        j++;
      }
      if (text[j] === '/') {
        blank(i + 1, j);
        i = j + 1;
        lastSig = '"';
        continue;
      }
    }

    if (/[A-Za-z_$\d]/.test(c)) {
      let j = i;
      while (j < to && /[\w$]/.test(text[j])) j++;
      lastWord = text.slice(i, j);
      lastSig = 'a';
      i = j;
      continue;
    }
    if (c !== ' ' && c !== '\t' && c !== '\r') {
      lastSig = c;
      lastWord = '';
    }
    i++;
  }
}

const NOT_METHOD = new Set([
  'if', 'for', 'foreach', 'while', 'switch', 'catch', 'using', 'lock', 'fixed', 'return', 'new', 'else', 'do',
  'try', 'finally', 'synchronized', 'function', 'typeof', 'sizeof', 'nameof', 'checked', 'unchecked', 'base',
  'this', 'await', 'yield', 'when', 'with', 'get', 'set', 'init', 'add', 'remove', 'super', 'elseif', 'match',
  'declare', 'array', 'list', 'isset', 'unset', 'empty', 'echo', 'print', 'require', 'include', 'throw', 'case',
]);
const JS_METHOD_PREFIX = /^(?:(?:static|async|get|set|public|private|protected|readonly|override|abstract|accessor|\*)\s*)*\*?$/;

// 名稱 + 泛型 + (參數) + 結尾
const METHOD_RE = /^(.*?)(~?[A-Za-z_$#][\w$]*)\s*(<[\w\s,.?\[\]<>]*>)?\s*\(((?:[^()]|\([^()]*\))*)\)\s*(.*)$/s;

function methodSuffixOk(suffix, lang) {
  suffix = suffix.trim();
  if (!suffix) return true;
  if (lang === 'java') return /^throws\s+[\w.<>,\s]+$/.test(suffix);
  if (lang === 'csharp') return /^(:\s*(base|this)\s*\(.*\)|where\s+.+)$/s.test(suffix);
  if (lang === 'php') return /^:\s*\??[\w\\|]+$/.test(suffix);
  if (lang === 'typescript' || lang === 'javascript') return /^:\s*.+$/s.test(suffix);
  return false;
}

function cleanHeader(h, lang) {
  h = h.replace(/\s+/g, ' ').trim();
  if (lang === 'csharp' || lang === 'php') h = h.replace(/^(#?\[[^\]]*\]\s*)+/, ''); // [Attribute] / #[Attr]
  if (lang === 'java' || lang === 'typescript' || lang === 'javascript') h = h.replace(/(^|\s)@[\w.]+(\([^)]*\))?/g, ' ').trim();
  return h;
}

function parseBraces(text, lang) {
  const src = sanitize(text, lang);
  const isJs = lang === 'javascript' || lang === 'typescript';
  const root = [];
  // frame: { sym, kind:'type'|'namespace'|'function'|'property'|'anon', typeName, fileScoped }
  const stack = [];
  let header = '';
  let headerLine = 0;
  let line = 1;
  let paren = 0;

  const top = () => stack[stack.length - 1];
  const ancestorSym = () => {
    for (let i = stack.length - 1; i >= 0; i--) if (stack[i].sym) return stack[i].sym;
    return null;
  };
  const add = (s) => {
    const p = ancestorSym();
    (p ? p.children : root).push(s);
  };
  const ctx = () => {
    const t = top();
    return {
      atTop: !t,
      inType: !!t && t.kind === 'type',
      inNs: !!t && t.kind === 'namespace',
      inFunc: !!t && t.kind === 'function',
      inEnum: !!t && t.kind === 'type' && t.sym && t.sym.kind === K.Enum,
      typeName: t && t.typeName,
      typeKind: t && t.sym && t.sym.kind,
    };
  };

  /** 依標頭判斷 '{' 開的是什麼區塊 */
  function classifyBlock(h) {
    const c = ctx();
    const declContext = c.atTop || c.inType || c.inNs || (isJs && c.inFunc);
    let m;
    if (!declContext) return null;

    if ((lang === 'csharp' || lang === 'php') && (m = h.match(/^namespace\s+([\w.\\]+)$/))) {
      return { sym: sym(m[1], K.Namespace, headerLine), kind: 'namespace' };
    }
    if ((m = h.match(/(?:^|[\s=(])(class|interface|struct|enum|record(?:\s+(?:class|struct))?|trait|@interface)\s+([A-Za-z_$][\w$]*)(.*)$/))) {
      if (lang !== 'csharp' && /^(struct|record)/.test(m[1])) {
        if (!(lang === 'java' && m[1] === 'record')) return null;
      }
      const kw = m[1].split(/\s+/)[0];
      const kind = { class: K.Class, interface: K.Interface, '@interface': K.Interface, struct: K.Struct, enum: K.Enum, record: K.Class, trait: K.Class }[kw];
      const s = sym(m[2], kind, headerLine, condense(m[3].replace(/^\s*<[^>]*>/, (x) => x.trim())));
      return { sym: s, kind: 'type', typeName: m[2] };
    }
    // function 關鍵字（JS / PHP）
    if ((isJs || lang === 'php') && (m = h.match(/\bfunction\b\s*\*?\s*&?\s*([A-Za-z_$][\w$]*)?\s*\(((?:[^()]|\([^()]*\))*)\)\s*(.*)$/))) {
      let name = m[1];
      if (!name) {
        const a = h.match(/([A-Za-z_$][\w$]*)\s*[:=]\s*(?:async\s+)?function\b/);
        if (a) name = a[1];
      }
      if (!name || !methodSuffixOk(m[3], lang === 'php' ? 'php' : 'javascript')) return { sym: null, kind: 'function' };
      const kind = c.inType ? (name === '__construct' ? K.Constructor : K.Method) : K.Function;
      return { sym: sym(name, kind, headerLine, `(${condense(m[2], 60)})`), kind: 'function' };
    }
    if (isJs) {
      // const foo = (a, b) => {   /   foo = async () => {   /   foo: () => {
      if ((m = h.match(/^(?:export\s+)?(?:(?:const|let|var)\s+)?([A-Za-z_$#][\w$]*)\s*[:=]\s*(?:async\s*)?(\(((?:[^()]|\([^()]*\))*)\)|[A-Za-z_$][\w$]*)\s*(?::\s*[^=]+)?=>$/))) {
        const kind = c.inType ? K.Method : K.Function;
        return { sym: sym(m[1], kind, headerLine, `(${condense(m[3] || m[2], 60)})`), kind: 'function' };
      }
      if (c.inFunc) return null;
    }
    // 方法 / 建構函式
    if ((m = h.match(METHOD_RE))) {
      const [, prefix, name, , params, suffix] = m;
      if (!NOT_METHOD.has(name) && methodSuffixOk(suffix, lang) && !/[=]/.test(prefix) && !/\bnew\b/.test(prefix)) {
        if (isJs) {
          if (c.inType && JS_METHOD_PREFIX.test(prefix.trim())) {
            const kind = name === 'constructor' ? K.Constructor : K.Method;
            return { sym: sym(name, kind, headerLine, `(${condense(params, 60)})`), kind: 'function' };
          }
        } else if (c.inType && (prefix.trim() || name === c.typeName || name.startsWith('~'))) {
          const kind = name === c.typeName ? K.Constructor : K.Method;
          return { sym: sym(name, kind, headerLine, `(${condense(params, 60)})`), kind: 'function' };
        }
      }
    }
    // C# 屬性 / 索引子 / 事件：型別 名稱 {
    if (lang === 'csharp' && c.inType) {
      if ((m = h.match(/\bevent\s+.+?\s+([A-Za-z_]\w*)$/))) return { sym: sym(m[1], K.Event, headerLine), kind: 'property' };
      if ((m = h.match(/^(.*\S)\s+this\s*\[(.*)\]$/))) return { sym: sym('this[]', K.Property, headerLine, condense(m[2])), kind: 'property' };
      if ((m = h.match(/^(.*\S)\s+([A-Za-z_]\w*)$/)) && !/[=(]/.test(m[1])) {
        return { sym: sym(m[2], K.Property, headerLine, condense(m[1].replace(/^(?:(?:public|private|protected|internal|static|virtual|override|abstract|sealed|new|readonly|required|partial|unsafe|extern)\s+)*/, ''))), kind: 'property' };
      }
    }
    return null;
  }

  /** 遇到 ';'（或列舉結尾）時，處理單行宣告 */
  function classifyStatement(h, atEnumEnd = false) {
    const c = ctx();
    let m;
    if (!h) return;
    if (c.inEnum || atEnumEnd) {
      // 列舉成員：A, B = 2, C(...)
      const parts = splitTopLevel(h, ',');
      for (const p of parts) {
        const mm = p.trim().match(/^([A-Za-z_$][\w$]*)/);
        if (mm) add(sym(mm[1], K.EnumMember, headerLine));
      }
      return;
    }
    if (c.atTop || c.inNs) {
      if (lang === 'java' && (m = h.match(/^package\s+([\w.]+)$/))) {
        add(sym(m[1], K.Package, headerLine));
        return;
      }
      if ((lang === 'csharp' || lang === 'php') && (m = h.match(/^namespace\s+([\w.\\]+)$/))) {
        // C# 檔案範圍命名空間 / PHP namespace X; → 一直到檔尾（或下一個 namespace）
        if (lang === 'php') {
          while (stack.length && stack[0].fileScoped) {
            stack[0].sym.endLine = headerLine - 1;
            stack.shift();
          }
        }
        const s = sym(m[1], K.Namespace, headerLine);
        root.push(s);
        stack.unshift({ sym: s, kind: 'namespace', fileScoped: true });
        return;
      }
    }
    if (isJs && (c.atTop || c.inFunc) && !c.inType) {
      if (c.atTop && (m = h.match(/^(?:export\s+)?(const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(.*)$/s))) {
        const arrow = /^(?:async\s*)?(\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/.test(m[3]);
        add(sym(m[2], arrow ? K.Function : m[1] === 'const' ? K.Constant : K.Variable, headerLine));
      }
      return;
    }
    if (!c.inType) return;

    // 型別內的單行宣告
    let left = h;
    let exprBodied = false;
    const arrowIdx = h.indexOf('=>');
    if (lang === 'csharp' && arrowIdx > 0) {
      left = h.slice(0, arrowIdx).trim();
      exprBodied = true;
    }
    if (lang === 'php') {
      if ((m = left.match(/\bconst\s+([A-Za-z_]\w*)/))) return add(sym(m[1], K.Constant, headerLine));
      if ((m = left.match(/(?:^|\s)(\$[A-Za-z_]\w*)/)) && !/\bfunction\b/.test(left)) return add(sym(m[1], K.Property, headerLine));
      if ((m = left.match(/\bfunction\s+&?([A-Za-z_]\w*)\s*\(((?:[^()]|\([^()]*\))*)\)/))) return add(sym(m[1], K.Method, headerLine, `(${condense(m[2], 60)})`));
      return;
    }
    if ((m = left.match(METHOD_RE))) {
      const [, prefix, name, , params, suffix] = m;
      if (!NOT_METHOD.has(name) && methodSuffixOk(suffix, lang) && !/=/.test(prefix) && (prefix.trim() || name === c.typeName || isJs)) {
        if (!isJs || JS_METHOD_PREFIX.test(prefix.trim()) || lang === 'typescript') {
          const kind = name === c.typeName || name === 'constructor' ? K.Constructor : K.Method;
          return add(sym(name, kind, headerLine, `(${condense(params, 60)})`));
        }
      }
    }
    if (lang === 'csharp' && (m = left.match(/\bevent\s+.+?\s+([A-Za-z_]\w*)$/))) return add(sym(m[1], K.Event, headerLine));
    if (lang === 'typescript' && (m = left.match(/^(?:(?:public|private|protected|readonly|static|declare|abstract|override)\s+)*([A-Za-z_$#][\w$]*)[?!]?\s*:\s*(.+)$/s))) {
      return add(sym(m[1], K.Property, headerLine, condense(m[2], 40)));
    }
    if (isJs && (m = left.match(/^(?:static\s+)?([A-Za-z_$#][\w$]*)\s*(=.*)?$/s))) {
      return add(sym(m[1], K.Property, headerLine));
    }
    if ((lang === 'csharp' || lang === 'java') && (m = left.match(/^(.*?\S)\s+([A-Za-z_]\w*)\s*(=.*)?$/s))) {
      const typePart = m[1];
      if (/^(using|import|return|throw|goto|break|continue|yield)\b/.test(typePart) || /\(/.test(typePart)) return;
      const isConst = /\b(const)\b/.test(typePart) || (lang === 'java' && /\bstatic\b/.test(typePart) && /\bfinal\b/.test(typePart));
      const kind = exprBodied ? K.Property : isConst ? K.Constant : K.Field;
      const detail = typePart.replace(/^(?:(?:public|private|protected|internal|static|readonly|const|final|volatile|transient|new|required)\s+)*/, '');
      add(sym(m[2], kind, headerLine, condense(detail, 40)));
    }
  }

  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (ch === '\n') {
      line++;
      if (header && !/\S/.test(header)) header = '';
      if (header) header += ' ';
      continue;
    }
    if (ch === '(') paren++;
    else if (ch === ')') paren = Math.max(0, paren - 1);

    if (ch === '{') {
      const h = cleanHeader(header, lang);
      const t = top();
      let frame = null;
      // 屬性區塊裡的 get/set、方法內的區塊都視為匿名
      if (!(t && t.kind === 'property')) frame = classifyBlock(h);
      if (frame && frame.sym) add(frame.sym);
      stack.push(frame || { sym: null, kind: 'anon' });
      header = '';
      continue;
    }
    if (ch === '}') {
      const t = top();
      if (t && t.kind === 'type' && t.sym && t.sym.kind === K.Enum && header.trim()) {
        classifyStatement(cleanHeader(header, lang), true);
      }
      // 不要彈出檔案範圍的命名空間
      if (stack.length && !(top().fileScoped)) {
        const f = stack.pop();
        if (f.sym) f.sym.endLine = line;
      }
      header = '';
      continue;
    }
    if (ch === ';' && paren === 0) {
      classifyStatement(cleanHeader(header, lang));
      header = '';
      continue;
    }
    if (!header.trim() && /\S/.test(ch)) {
      header = '';
      headerLine = line;
    }
    header += ch;
    // 單獨的 [Attribute] / #[Attr] / @Annotation 不算在宣告的起始行
    if (ch === ']' && paren === 0 && /^\s*(#?\[[^\]]*\]\s*)+$/.test(header) && (lang === 'csharp' || lang === 'php')) header = '';
    else if ((src[i + 1] === '\n' || src[i + 1] === '\r') && /^\s*(@[\w.]+(\([^)]*\))?\s*)+$/.test(header) && (lang === 'java' || isJs)) header = '';
  }

  // Java enum 常數與方法之間以 ; 分隔，上面已處理；檔案範圍命名空間延伸到檔尾
  for (const f of stack) if (f.sym && f.fileScoped) f.sym.endLine = line;
  for (const f of stack) if (f.sym && f.sym.endLine < f.sym.line) f.sym.endLine = line;
  return root;
}

function splitTopLevel(s, sep) {
  const out = [];
  let depth = 0;
  let cur = '';
  for (const ch of s) {
    if (ch === '(' || ch === '<' || ch === '[' || ch === '{') depth++;
    else if (ch === ')' || ch === '>' || ch === ']' || ch === '}') depth--;
    if (ch === sep && depth === 0) {
      out.push(cur);
      cur = '';
    } else cur += ch;
  }
  if (cur.trim()) out.push(cur);
  return out;
}
