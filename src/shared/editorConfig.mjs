// 輕量級 .editorconfig 解析器（無外部相依，支援階層查找、root=true 與常見 glob）

/**
 * 將 .editorconfig 的區段模式轉成 RegExp
 * 支援 *、**、?、{a,b,c}、[abc]
 * @param {string} glob
 */
export function globToRegExp(glob) {
  let pattern = String(glob || '').trim();
  const hasSlash = pattern.includes('/');
  if (pattern.startsWith('/')) pattern = pattern.slice(1);
  let re = '';
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (ch === '*') {
      if (pattern[i + 1] === '*') {
        re += '.*';
        i++;
      } else {
        re += '[^/]*';
      }
    } else if (ch === '?') {
      re += '[^/]';
    } else if (ch === '{') {
      const end = pattern.indexOf('}', i + 1);
      if (end > i) {
        const inner = pattern.slice(i + 1, end);
        const parts = inner.split(',').map((p) => p.replace(/[.+^$|()\\[\]]/g, '\\$&'));
        re += `(?:${parts.join('|')})`;
        i = end;
      } else {
        re += '\\{';
      }
    } else if (ch === '[') {
      const end = pattern.indexOf(']', i + 1);
      if (end > i) {
        let cls = pattern.slice(i + 1, end);
        if (cls.startsWith('!')) cls = '^' + cls.slice(1);
        re += `[${cls}]`;
        i = end;
      } else {
        re += '\\[';
      }
    } else if ('.+^$|()\\'.includes(ch)) {
      re += '\\' + ch;
    } else {
      re += ch;
    }
  }
  return new RegExp((hasSlash ? '^' : '(?:^|/)') + re + '$', 'i');
}

/**
 * 解析單一 .editorconfig 檔案內容
 * @param {string} content
 * @returns {{ root: boolean, sections: Array<{ glob: string, regex: RegExp, props: Record<string, string> }> }}
 */
export function parseEditorConfig(content) {
  let root = false;
  const sections = [];
  let current = null;

  for (const rawLine of String(content || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith(';')) continue;
    if (line.startsWith('[') && line.endsWith(']')) {
      const glob = line.slice(1, -1).trim();
      current = { glob, regex: globToRegExp(glob), props: {} };
      sections.push(current);
      continue;
    }
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim().toLowerCase();
    const val = line.slice(eq + 1).trim().toLowerCase();
    if (!current) {
      if (key === 'root' && val === 'true') root = true;
    } else {
      current.props[key] = val;
    }
  }
  return { root, sections };
}

/**
 * 從由淺到深的 .editorconfig 清單合併套用到目標相對路徑的規則
 * @param {Array<{ relPath: string, parsed: ReturnType<typeof parseEditorConfig> }>} chain 由最外層到最內層
 */
export function resolveEditorConfigProps(chain) {
  const merged = {};
  for (const { relPath, parsed } of chain) {
    const norm = String(relPath || '').replace(/\\/g, '/').replace(/^\/+/, '');
    for (const sec of parsed.sections) {
      if (sec.regex.test(norm)) {
        Object.assign(merged, sec.props);
        // 依 EditorConfig 規範：當子目錄改用 tab 且指定 tab_width（未另設 indent_size）時，以 tab_width 為縮排寬度
        if ((sec.props.indent_style === 'tab' || sec.props.indent_size === 'tab') && sec.props.tab_width && !sec.props.indent_size) {
          merged.indent_size = sec.props.tab_width;
        }
      }
    }
  }

  const out = {};
  if (merged.indent_style === 'space') out.insertSpaces = true;
  else if (merged.indent_style === 'tab') out.insertSpaces = false;

  const indentSize = parseInt(merged.indent_size, 10);
  const tabWidth = parseInt(merged.tab_width, 10);
  if (Number.isFinite(indentSize) && indentSize > 0 && indentSize <= 16) out.tabSize = indentSize;
  else if (Number.isFinite(tabWidth) && tabWidth > 0 && tabWidth <= 16) out.tabSize = tabWidth;

  if (merged.end_of_line === 'crlf') out.eol = '\r\n';
  else if (merged.end_of_line === 'lf') out.eol = '\n';

  if (merged.charset === 'utf-8') {
    out.encoding = 'utf8';
    out.bom = false;
  } else if (merged.charset === 'utf-8-bom') {
    out.encoding = 'utf8';
    out.bom = true;
  } else if (merged.charset === 'utf-16le') {
    out.encoding = 'utf16le';
    out.bom = true;
  } else if (merged.charset === 'utf-16be') {
    out.encoding = 'utf16be';
    out.bom = true;
  }

  if (merged.trim_trailing_whitespace === 'true') out.trimTrailingWhitespace = true;
  else if (merged.trim_trailing_whitespace === 'false') out.trimTrailingWhitespace = false;

  if (merged.insert_final_newline === 'true') out.insertFinalNewline = true;
  else if (merged.insert_final_newline === 'false') out.insertFinalNewline = false;

  return out;
}
