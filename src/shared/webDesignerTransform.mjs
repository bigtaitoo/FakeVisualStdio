// WebUI 設計器（階段 1）：HTML / ASP.NET Web Forms 轉換與原始碼行號對應引擎
// 純 ESM 模組（無 DOM / Node 依賴），可在渲染程序與單元測試直接執行。

const DESIGNABLE_RE = /\.(html?|aspx|ascx|master)$/i;
const ASPX_RE = /\.(aspx|ascx|master)$/i;

/** 判斷檔案是否支援 WebUI 設計器 */
export function isWebDesignable(filePath) {
  return typeof filePath === 'string' && DESIGNABLE_RE.test(filePath);
}

/** 判斷是否為 ASP.NET Web Forms 檔案 */
export function isAspxFile(filePath) {
  return typeof filePath === 'string' && ASPX_RE.test(filePath);
}

/** 將本機絕對路徑轉成 app://fvs/__ws__/... 安全資源網址（相容 macOS / Linux / Windows） */
export function workspaceAssetUrl(absPath) {
  if (!absPath) return '';
  let norm = String(absPath).replace(/\\/g, '/').replace(/\/+$/, '');
  const winDrive = /^[A-Za-z]:/.test(norm);
  if (norm.startsWith('/')) norm = norm.slice(1);
  const encoded = norm
    .split('/')
    .map((seg, i) => (i === 0 && winDrive ? seg : encodeURIComponent(seg)))
    .join('/');
  return `app://fvs/__ws__/${encoded}`;
}

/** 取得路徑所屬目錄（相容 / 與 \） */
export function dirnameOf(p) {
  if (!p) return '';
  const i = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\'));
  if (i < 0) return '';
  if (i === 0) return p[0];
  if (i === 2 && /^[A-Za-z]:/.test(p)) return p.slice(0, 3);
  return p.slice(0, i);
}

/** 建立每行起始字元索引表，供快速反查 1-based 行號與欄號 */
function buildLineIndex(text) {
  const starts = [0];
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) starts.push(i + 1);
  }
  return starts;
}

function offsetToLineCol(starts, offset) {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (starts[mid] <= offset) lo = mid + 1;
    else hi = mid - 1;
  }
  const idx = Math.max(0, hi);
  return { line: idx + 1, col: offset - starts[idx] + 1 };
}

function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** 解析標籤屬性字串（容錯處理大小寫、單雙引號、無引號與布林屬性） */
export function parseAttributes(attrText) {
  const map = new Map(); // lowerName -> { name, value }
  const re = /([A-Za-z_][\w:.-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let m;
  while ((m = re.exec(attrText))) {
    const name = m[1];
    const value = m[2] ?? m[3] ?? m[4] ?? '';
    map.set(name.toLowerCase(), { name, value });
  }
  return map;
}

function getAttr(attrs, key, fallback = '') {
  const hit = attrs.get(key.toLowerCase());
  return hit ? hit.value : fallback;
}

/** 改寫資源 URL：處理 ASP.NET ~/ 與網站根路徑 /，保留 http(s) / data / # / mailto */
export function rewriteAssetUrl(rawUrl, siteRootUrl) {
  if (!rawUrl) return rawUrl;
  const u = rawUrl.trim();
  if (!u || /^(https?:|data:|blob:|mailto:|tel:|javascript:|#|app:)/i.test(u) || u.startsWith('//')) {
    return rawUrl;
  }
  if (!siteRootUrl) return rawUrl;
  if (u.startsWith('~/')) {
    return `${siteRootUrl}/${u.slice(2).replace(/^\/+/, '')}`;
  }
  if (u.startsWith('/')) {
    return `${siteRootUrl}/${u.slice(1)}`;
  }
  return rawUrl;
}

function rewriteCssUrls(css, siteRootUrl) {
  if (!siteRootUrl || !css) return css;
  return css.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi, (full, q, val) => {
    const next = rewriteAssetUrl(val, siteRootUrl);
    return next === val ? full : `url(${q}${next}${q})`;
  });
}

const SKIP_HTML_LINE_TAGS = new Set(['!doctype', 'html', 'head', 'meta', 'title', 'link', 'base', 'style', 'script', 'noscript']);
const VOID_HTML_TAGS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);

/** 從 ASP.NET 控制項屬性組出對應 HTML 通用屬性（class、style、id 標記、寬高等） */
function commonAspAttrs(attrs, loc, origTag, extraClass = '') {
  const id = getAttr(attrs, 'id');
  const cssClass = [extraClass, getAttr(attrs, 'cssclass'), getAttr(attrs, 'class')].filter(Boolean).join(' ').trim();
  const styles = [];
  const rawStyle = getAttr(attrs, 'style');
  if (rawStyle) styles.push(rawStyle.replace(/;\s*$/, ''));
  const w = getAttr(attrs, 'width');
  if (w) styles.push(`width:${/^\d+$/.test(w) ? `${w}px` : w}`);
  const h = getAttr(attrs, 'height');
  if (h) styles.push(`height:${/^\d+$/.test(h) ? `${h}px` : h}`);
  const fore = getAttr(attrs, 'forecolor');
  if (fore) styles.push(`color:${fore}`);
  const back = getAttr(attrs, 'backcolor');
  if (back) styles.push(`background-color:${back}`);
  const fontSize = getAttr(attrs, 'font-size');
  if (fontSize) styles.push(`font-size:${fontSize}`);
  if (getAttr(attrs, 'font-bold').toLowerCase() === 'true') styles.push('font-weight:bold');
  if (getAttr(attrs, 'font-italic').toLowerCase() === 'true') styles.push('font-style:italic');
  if (getAttr(attrs, 'visible').toLowerCase() === 'false') styles.push('opacity:0.45;outline:1px dashed #c74e39');

  const parts = [
    `data-fvs-line="${loc.line}"`,
    `data-fvs-col="${loc.col}"`,
    `data-fvs-start="${loc.start}"`,
    `data-fvs-end="${loc.end}"`,
    `data-fvs-tag="${escapeHtml(origTag)}"`,
  ];
  if (id) parts.push(`data-fvs-id="${escapeHtml(id)}"`);
  if (cssClass) parts.push(`class="${escapeHtml(cssClass)}"`);
  if (styles.length) parts.push(`style="${escapeHtml(styles.join(';'))}"`);
  if (getAttr(attrs, 'enabled').toLowerCase() === 'false') parts.push('disabled');
  const tooltip = getAttr(attrs, 'tooltip') || getAttr(attrs, 'title');
  if (tooltip) parts.push(`title="${escapeHtml(tooltip)}"`);
  return parts.join(' ');
}

/** 找出配對的結束標籤（支援巢狀同名標籤），回傳 { inner, endIndex } */
function findMatchingClose(src, startIdx, tagName) {
  const lowerTarget = tagName.toLowerCase();
  const tagRe = /<\/?([A-Za-z_][\w:.-]*)(?:\s+(?:"[^"]*"|'[^']*'|[^>"'])*)?\/?>/g;
  tagRe.lastIndex = startIdx;
  let depth = 1;
  let m;
  while ((m = tagRe.exec(src))) {
    const full = m[0];
    const name = m[1].toLowerCase();
    if (name !== lowerTarget) continue;
    const isClose = full.startsWith('</');
    const isSelf = !isClose && full.endsWith('/>');
    if (isSelf) continue;
    if (isClose) {
      depth--;
      if (depth === 0) {
        return { inner: src.slice(startIdx, m.index), endIndex: tagRe.lastIndex };
      }
    } else {
      depth++;
    }
  }
  return { inner: '', endIndex: startIdx };
}

/** 解析 <asp:ListItem> 子項目 */
function extractListItems(innerHtml) {
  const items = [];
  const re = /<asp:ListItem\b([^>]*?)(?:\/>|>([\s\S]*?)<\/asp:ListItem>)/gi;
  let m;
  while ((m = re.exec(innerHtml))) {
    const a = parseAttributes(m[1] || '');
    const text = getAttr(a, 'text') || (m[2] || '').trim() || getAttr(a, 'value') || '項目';
    const selected = getAttr(a, 'selected').toLowerCase() === 'true';
    items.push({ text, selected });
  }
  return items;
}

/** 解析 GridView / DetailsView 欄位定義 */
function extractGridColumns(innerHtml) {
  const cols = [];
  const re = /<asp:(BoundField|TemplateField|HyperLinkField|ButtonField|CheckBoxField|ImageField|CommandField)\b([^>]*?)(?:\/>|>[\s\S]*?<\/asp:\1>)/gi;
  let m;
  while ((m = re.exec(innerHtml))) {
    const kind = m[1];
    const a = parseAttributes(m[2] || '');
    const header = getAttr(a, 'headertext') || getAttr(a, 'datafield') || (kind === 'CommandField' ? '操作' : kind.replace(/Field$/, ''));
    const dataField = getAttr(a, 'datafield') || '';
    cols.push({ kind, header, dataField });
  }
  return cols;
}

/** 將單一 ASP.NET / 自訂前置詞控制項轉為設計期預覽 HTML */
function renderServerControl(origTag, attrs, innerRaw, loc, ctx) {
  const [prefix, rawCtrl] = origTag.split(':');
  const ctrl = (rawCtrl || '').toLowerCase();
  const id = getAttr(attrs, 'id');
  const text = getAttr(attrs, 'text');
  const isAsp = prefix.toLowerCase() === 'asp';

  if (!isAsp) {
    const label = `${origTag}${id ? ` (${id})` : ''}`;
    const common = commonAspAttrs(attrs, loc, origTag, 'fvs-asp-custom');
    const inner = innerRaw ? transformFragment(innerRaw, ctx) : '';
    return `<div ${common}><span class="fvs-asp-badge">${escapeHtml(label)}</span>${inner}</div>`;
  }

  switch (ctrl) {
    case 'button': {
      const common = commonAspAttrs(attrs, loc, origTag, 'fvs-asp-btn');
      return `<button type="button" ${common}>${escapeHtml(text || id || 'Button')}</button>`;
    }
    case 'linkbutton': {
      const common = commonAspAttrs(attrs, loc, origTag, 'fvs-asp-link');
      const body = text ? escapeHtml(text) : (innerRaw ? transformFragment(innerRaw, ctx) : escapeHtml(id || 'LinkButton'));
      return `<a href="#" ${common}>${body}</a>`;
    }
    case 'imagebutton': {
      const imgUrl = rewriteAssetUrl(getAttr(attrs, 'imageurl'), ctx.siteRootUrl);
      const alt = getAttr(attrs, 'alternatetext') || id || 'ImageButton';
      const common = commonAspAttrs(attrs, loc, origTag, 'fvs-asp-imgbtn');
      return `<button type="button" ${common}>${imgUrl ? `<img src="${escapeHtml(imgUrl)}" alt="${escapeHtml(alt)}" />` : escapeHtml(alt)}</button>`;
    }
    case 'textbox': {
      const mode = getAttr(attrs, 'textmode').toLowerCase();
      const ph = getAttr(attrs, 'placeholder');
      const ro = getAttr(attrs, 'readonly').toLowerCase() === 'true' ? ' readonly' : '';
      const common = commonAspAttrs(attrs, loc, origTag, 'fvs-asp-input');
      if (mode === 'multiline') {
        const rows = getAttr(attrs, 'rows') || '3';
        const cols = getAttr(attrs, 'columns');
        return `<textarea ${common} rows="${escapeHtml(rows)}"${cols ? ` cols="${escapeHtml(cols)}"` : ''}${ph ? ` placeholder="${escapeHtml(ph)}"` : ''}${ro}>${escapeHtml(text)}</textarea>`;
      }
      const inputType = ['password', 'number', 'date', 'email', 'url', 'search', 'color', 'time'].includes(mode) ? mode : 'text';
      return `<input type="${inputType}" ${common} value="${escapeHtml(text)}"${ph ? ` placeholder="${escapeHtml(ph)}"` : ''}${ro} />`;
    }
    case 'label':
    case 'literal': {
      const common = commonAspAttrs(attrs, loc, origTag, 'fvs-asp-label');
      const inner = text ? escapeHtml(text) : (innerRaw ? transformFragment(innerRaw, ctx) : `<span class="fvs-asp-placeholder">[${escapeHtml(id || rawCtrl)}]</span>`);
      return `<span ${common}>${inner}</span>`;
    }
    case 'hyperlink': {
      const common = commonAspAttrs(attrs, loc, origTag, 'fvs-asp-link');
      const body = text ? escapeHtml(text) : (innerRaw ? transformFragment(innerRaw, ctx) : escapeHtml(id || 'HyperLink'));
      return `<a href="#" ${common}>${body}</a>`;
    }
    case 'checkbox':
    case 'radiobutton': {
      const type = ctrl === 'checkbox' ? 'checkbox' : 'radio';
      const checked = getAttr(attrs, 'checked').toLowerCase() === 'true' ? ' checked' : '';
      const common = commonAspAttrs(attrs, loc, origTag, 'fvs-asp-check');
      return `<label ${common}><input type="${type}"${checked} /> ${escapeHtml(text || id || rawCtrl)}</label>`;
    }
    case 'dropdownlist':
    case 'listbox': {
      const items = extractListItems(innerRaw);
      const list = items.length ? items : [{ text: `[${id || rawCtrl}]`, selected: true }];
      const opts = list.map((it) => `<option${it.selected ? ' selected' : ''}>${escapeHtml(it.text)}</option>`).join('');
      const sizeAttr = ctrl === 'listbox' ? ` size="${escapeHtml(getAttr(attrs, 'rows') || '4')}"` : '';
      const common = commonAspAttrs(attrs, loc, origTag, 'fvs-asp-select');
      return `<select ${common}${sizeAttr}>${opts}</select>`;
    }
    case 'checkboxlist':
    case 'radiobuttonlist': {
      const type = ctrl === 'checkboxlist' ? 'checkbox' : 'radio';
      const items = extractListItems(innerRaw);
      const list = items.length ? items : [{ text: '選項 1', selected: true }, { text: '選項 2', selected: false }];
      const horiz = getAttr(attrs, 'repeatdirection').toLowerCase() === 'horizontal';
      const common = commonAspAttrs(attrs, loc, origTag, `fvs-asp-list${horiz ? ' fvs-horiz' : ''}`);
      const body = list.map((it) => `<label><input type="${type}"${it.selected ? ' checked' : ''} /> ${escapeHtml(it.text)}</label>`).join('');
      return `<div ${common}>${body}</div>`;
    }
    case 'image': {
      const imgUrl = rewriteAssetUrl(getAttr(attrs, 'imageurl'), ctx.siteRootUrl);
      const alt = getAttr(attrs, 'alternatetext') || id || 'Image';
      const common = commonAspAttrs(attrs, loc, origTag, 'fvs-asp-img');
      if (!imgUrl) return `<span ${common} class="fvs-asp-chip">🖼 ${escapeHtml(alt)}</span>`;
      return `<img ${common} src="${escapeHtml(imgUrl)}" alt="${escapeHtml(alt)}" />`;
    }
    case 'fileupload': {
      const common = commonAspAttrs(attrs, loc, origTag, 'fvs-asp-file');
      return `<input type="file" ${common} />`;
    }
    case 'gridview':
    case 'detailsview': {
      const cols = extractGridColumns(innerRaw);
      const headers = cols.length
        ? cols
        : [{ header: '欄位 1', dataField: 'Col1' }, { header: '欄位 2', dataField: 'Col2' }, { header: '欄位 3', dataField: 'Col3' }];
      const th = headers.map((c) => `<th>${escapeHtml(c.header)}</th>`).join('');
      const rows = [1, 2, 3]
        .map((n) => `<tr>${headers.map((c) => `<td>${escapeHtml(c.kind === 'CommandField' ? '編輯 / 刪除' : (c.dataField ? `${c.dataField} ${n}` : `資料 ${n}`))}</td>`).join('')}</tr>`)
        .join('');
      const common = commonAspAttrs(attrs, loc, origTag, 'fvs-asp-grid');
      const caption = id ? `<caption>${escapeHtml(rawCtrl)}：${escapeHtml(id)}</caption>` : '';
      return `<table ${common}>${caption}<thead><tr>${th}</tr></thead><tbody>${rows}</tbody></table>`;
    }
    case 'table': {
      const common = commonAspAttrs(attrs, loc, origTag, '');
      return `<table ${common}>${transformFragment(innerRaw, ctx)}</table>`;
    }
    case 'tablerow':
    case 'tableheaderrow': {
      const common = commonAspAttrs(attrs, loc, origTag, '');
      return `<tr ${common}>${transformFragment(innerRaw, ctx)}</tr>`;
    }
    case 'tablecell': {
      const common = commonAspAttrs(attrs, loc, origTag, '');
      const body = text ? escapeHtml(text) : transformFragment(innerRaw, ctx);
      return `<td ${common}>${body}</td>`;
    }
    case 'tableheadercell': {
      const common = commonAspAttrs(attrs, loc, origTag, '');
      const body = text ? escapeHtml(text) : transformFragment(innerRaw, ctx);
      return `<th ${common}>${body}</th>`;
    }
    case 'panel': {
      const group = getAttr(attrs, 'groupingtext');
      const common = commonAspAttrs(attrs, loc, origTag, 'fvs-asp-panel');
      const inner = transformFragment(innerRaw, ctx);
      if (group) return `<fieldset ${common}><legend>${escapeHtml(group)}</legend>${inner}</fieldset>`;
      return `<div ${common}>${inner}</div>`;
    }
    case 'content':
    case 'contentplaceholder':
    case 'placeholder':
    case 'updatepanel':
    case 'contenttemplate':
    case 'multiview':
    case 'view':
    case 'repeater':
    case 'datalist':
    case 'formview':
    case 'itemtemplate':
    case 'headertemplate':
    case 'footertemplate': {
      const common = commonAspAttrs(attrs, loc, origTag, 'fvs-asp-container');
      const inner = transformFragment(innerRaw, ctx);
      const badge = (ctrl === 'content' || ctrl === 'contentplaceholder' || ctrl === 'repeater' || ctrl === 'datalist')
        ? `<div class="fvs-asp-badge">${escapeHtml(origTag)}${id ? ` (${escapeHtml(id)})` : ''}</div>`
        : '';
      return `<div ${common}>${badge}${inner}</div>`;
    }
    case 'requiredfieldvalidator':
    case 'regularexpressionvalidator':
    case 'comparevalidator':
    case 'rangevalidator':
    case 'customvalidator':
    case 'validationsummary': {
      const common = commonAspAttrs(attrs, loc, origTag, 'fvs-asp-validator');
      const msg = text || getAttr(attrs, 'errormessage') || `* ${rawCtrl}`;
      return `<span ${common}>${escapeHtml(msg)}</span>`;
    }
    case 'hiddenfield':
    case 'scriptmanager':
    case 'scriptmanagerproxy':
    case 'sqldatasource':
    case 'objectdatasource':
    case 'entitydatasource':
    case 'xmldatasource':
    case 'timer': {
      const common = commonAspAttrs(attrs, loc, origTag, 'fvs-asp-chip');
      return `<span ${common}>⚙ ${escapeHtml(rawCtrl)}${id ? `: ${escapeHtml(id)}` : ''}</span>`;
    }
    case 'calendar': {
      const common = commonAspAttrs(attrs, loc, origTag, 'fvs-asp-calendar');
      return `<div ${common}><div class="fvs-cal-head">📅 ${escapeHtml(id || 'Calendar')}</div><div class="fvs-cal-grid"><span>日</span><span>一</span><span>二</span><span>三</span><span>四</span><span>五</span><span>六</span><span>1</span><span>2</span><span>3</span><span>4</span><span>5</span><span>6</span><span>7</span></div></div>`;
    }
    default: {
      const common = commonAspAttrs(attrs, loc, origTag, 'fvs-asp-custom');
      const inner = innerRaw ? transformFragment(innerRaw, ctx) : '';
      return `<div ${common}><span class="fvs-asp-badge">${escapeHtml(origTag)}${id ? ` (${escapeHtml(id)})` : ''}</span>${inner}</div>`;
    }
  }
}

/** 改寫標準 HTML 開始標籤：注入 data-fvs-line/col/tag 並改寫資源路徑 */
function rewriteHtmlOpenTag(tagName, attrText, selfClose, loc, ctx) {
  const lower = tagName.toLowerCase();
  if (lower === 'link' && /rel\s*=\s*["']?stylesheet/i.test(attrText)) {
    ctx.stats.linkedStylesheets++;
  }
  let nextAttr = attrText;
  if (ctx.siteRootUrl) {
    nextAttr = nextAttr.replace(/\b(href|src|poster|action)\s*=\s*("([^"]*)"|'([^']*)')/gi, (full, attr, _quoted, dq, sq) => {
      const q = dq !== undefined ? '"' : "'";
      const val = dq !== undefined ? dq : sq;
      const rewritten = rewriteAssetUrl(val, ctx.siteRootUrl);
      return rewritten === val ? full : `${attr}=${q}${rewritten}${q}`;
    });
  }
  if (SKIP_HTML_LINE_TAGS.has(lower)) {
    return `<${tagName}${nextAttr}${selfClose ? ' />' : '>'}`;
  }
  const attrs = parseAttributes(attrText);
  const id = getAttr(attrs, 'id');
  const injected = ` data-fvs-line="${loc.line}" data-fvs-col="${loc.col}" data-fvs-start="${loc.start}" data-fvs-end="${loc.end}" data-fvs-tag="${escapeHtml(tagName)}"${id ? ` data-fvs-id="${escapeHtml(id)}"` : ''}`;
  return `<${tagName}${nextAttr}${injected}${selfClose ? ' />' : '>'}`;
}

/** 單次掃描 HTML / ASPX 片段並轉換成設計畫布可用 HTML */
function transformFragment(src, ctx, baseOffset = 0) {
  let out = '';
  let i = 0;
  const len = src.length;

  while (i < len) {
    const lt = src.indexOf('<', i);
    if (lt < 0) {
      out += src.slice(i);
      break;
    }
    if (lt > i) out += src.slice(i, lt);

    // 1. ASP.NET 伺服器端註解 <%-- ... --%>
    if (src.startsWith('<%--', lt)) {
      const end = src.indexOf('--%>', lt + 4);
      i = end < 0 ? len : end + 4;
      continue;
    }

    // 2. ASP.NET 指令與程式碼區塊 <%@ ... %> / <%= ... %> / <%# ... %> / <% ... %>
    if (src.startsWith('<%', lt)) {
      const end = src.indexOf('%>', lt + 2);
      const block = end < 0 ? src.slice(lt) : src.slice(lt, end + 2);
      const inner = block.slice(2, -2).trim();
      if (inner.startsWith('@')) {
        ctx.stats.directives.push(inner);
      } else if (/^[=:#$]/.test(inner)) {
        const loc = offsetToLineCol(ctx.lineStarts, baseOffset + lt);
        const expr = inner.slice(1).trim().slice(0, 28);
        out += `<span class="fvs-asp-expr" data-fvs-line="${loc.line}" data-fvs-col="${loc.col}" data-fvs-tag="ASP.NET 表達式">${escapeHtml(expr || '…')}</span>`;
      }
      i = end < 0 ? len : end + 2;
      continue;
    }

    // 3. HTML 註解 <!-- ... -->
    if (src.startsWith('<!--', lt)) {
      const end = src.indexOf('-->', lt + 4);
      const endIdx = end < 0 ? len : end + 3;
      out += src.slice(lt, endIdx);
      i = endIdx;
      continue;
    }

    // 4. <!DOCTYPE ...>
    if (/^<!doctype\b/i.test(src.slice(lt, lt + 12))) {
      const end = src.indexOf('>', lt);
      const endIdx = end < 0 ? len : end + 1;
      out += src.slice(lt, endIdx);
      i = endIdx;
      continue;
    }

    // 5. 結束標籤 </tag>
    if (src[lt + 1] === '/') {
      const m = /^<\/([A-Za-z_][\w:.-]*)\s*>/.exec(src.slice(lt));
      if (m) {
        out += m[0];
        i = lt + m[0].length;
        continue;
      }
    }

    // 6. 開始標籤 <tag ...>
    const openMatch = /^<([A-Za-z_][\w:.-]*)((?:\s+(?:"[^"]*"|'[^']*'|[^>"'])*)?)\s*(\/?)>/.exec(src.slice(lt));
    if (!openMatch) {
      out += '<';
      i = lt + 1;
      continue;
    }

    const fullTag = openMatch[0];
    const tagName = openMatch[1];
    const attrText = openMatch[2] || '';
    const selfClose = openMatch[3] === '/';
    const lowerTag = tagName.toLowerCase();
    const afterOpen = lt + fullTag.length;

    // 6a. 移除 <script>...</script> 以確保設計畫布安全
    if (lowerTag === 'script') {
      if (selfClose) {
        i = afterOpen;
      } else {
        const closeRe = /<\/script\s*>/i;
        const rest = src.slice(afterOpen);
        const cm = closeRe.exec(rest);
        i = cm ? afterOpen + cm.index + cm[0].length : len;
      }
      continue;
    }

    // 6b. 保留 <style>...</style> 並改寫內部 url(...)
    if (lowerTag === 'style') {
      if (selfClose) {
        i = afterOpen;
      } else {
        const closeRe = /<\/style\s*>/i;
        const rest = src.slice(afterOpen);
        const cm = closeRe.exec(rest);
        const cssBody = cm ? rest.slice(0, cm.index) : rest;
        out += `<style${attrText}>${rewriteCssUrls(cssBody, ctx.siteRootUrl)}</style>`;
        i = cm ? afterOpen + cm.index + cm[0].length : len;
      }
      continue;
    }

    const lc = offsetToLineCol(ctx.lineStarts, baseOffset + lt);
    const loc = { line: lc.line, col: lc.col, start: baseOffset + lt, end: baseOffset + afterOpen };

    // 6c. ASP.NET / 自訂前置詞伺服器控制項（含冒號，例如 asp:Button, uc1:Menu）
    if (tagName.includes(':')) {
      ctx.stats.aspControls++;
      const attrs = parseAttributes(attrText);
      let innerRaw = '';
      let nextIdx = afterOpen;
      if (!selfClose) {
        const found = findMatchingClose(src, afterOpen, tagName);
        innerRaw = found.inner;
        nextIdx = found.endIndex;
      }
      const innerCtx = { ...ctx };
      // 保留子內容原檔行號偏移
      const rendered = renderServerControlWithOffset(tagName, attrs, innerRaw, afterOpen + baseOffset, loc, innerCtx);
      out += rendered;
      i = nextIdx;
      continue;
    }

    // 6d. 一般 HTML 標籤
    const voidTag = selfClose || VOID_HTML_TAGS.has(lowerTag);
    out += rewriteHtmlOpenTag(tagName, attrText, selfClose, loc, ctx);
    i = afterOpen;
    if (voidTag) continue;
  }
  return out;
}

function renderServerControlWithOffset(origTag, attrs, innerRaw, innerBaseOffset, loc, ctx) {
  const childCtx = {
    ...ctx,
    _baseOffset: innerBaseOffset,
  };
  // 覆寫 transformFragment 的呼叫以帶入正確 baseOffset
  const origFn = ctx._renderChild;
  const wrappedCtx = { ...childCtx, _renderChild: (s) => transformFragment(s, ctx, innerBaseOffset) };
  void origFn;
  return renderServerControlInner(origTag, attrs, innerRaw, loc, wrappedCtx);
}

function renderServerControlInner(origTag, attrs, innerRaw, loc, ctx) {
  const savedTransform = transformFragment;
  void savedTransform;
  // renderServerControl 內部呼叫 transformFragment 時無法直接傳 baseOffset，改由局部 helper 處理
  return renderServerControlWithChildRenderer(origTag, attrs, innerRaw, loc, ctx, (s) => ctx._renderChild(s));
}

function renderServerControlWithChildRenderer(origTag, attrs, innerRaw, loc, ctx, renderChild) {
  const [prefix, rawCtrl] = origTag.split(':');
  const ctrl = (rawCtrl || '').toLowerCase();
  const id = getAttr(attrs, 'id');
  const text = getAttr(attrs, 'text');
  const isAsp = prefix.toLowerCase() === 'asp';

  if (!isAsp) {
    const label = `${origTag}${id ? ` (${id})` : ''}`;
    const common = commonAspAttrs(attrs, loc, origTag, 'fvs-asp-custom');
    const inner = innerRaw ? renderChild(innerRaw) : '';
    return `<div ${common}><span class="fvs-asp-badge">${escapeHtml(label)}</span>${inner}</div>`;
  }

  switch (ctrl) {
    case 'button':
    case 'imagebutton':
    case 'textbox':
    case 'checkbox':
    case 'radiobutton':
    case 'dropdownlist':
    case 'listbox':
    case 'checkboxlist':
    case 'radiobuttonlist':
    case 'image':
    case 'fileupload':
    case 'gridview':
    case 'detailsview':
    case 'requiredfieldvalidator':
    case 'regularexpressionvalidator':
    case 'comparevalidator':
    case 'rangevalidator':
    case 'customvalidator':
    case 'validationsummary':
    case 'hiddenfield':
    case 'scriptmanager':
    case 'scriptmanagerproxy':
    case 'sqldatasource':
    case 'objectdatasource':
    case 'entitydatasource':
    case 'xmldatasource':
    case 'timer':
    case 'calendar':
      return renderServerControl(origTag, attrs, innerRaw, loc, ctx);
    case 'linkbutton':
    case 'hyperlink': {
      const common = commonAspAttrs(attrs, loc, origTag, 'fvs-asp-link');
      const body = text ? escapeHtml(text) : (innerRaw ? renderChild(innerRaw) : escapeHtml(id || rawCtrl));
      return `<a href="#" ${common}>${body}</a>`;
    }
    case 'label':
    case 'literal': {
      const common = commonAspAttrs(attrs, loc, origTag, 'fvs-asp-label');
      const inner = text ? escapeHtml(text) : (innerRaw ? renderChild(innerRaw) : `<span class="fvs-asp-placeholder">[${escapeHtml(id || rawCtrl)}]</span>`);
      return `<span ${common}>${inner}</span>`;
    }
    case 'table': {
      const common = commonAspAttrs(attrs, loc, origTag, '');
      return `<table ${common}>${renderChild(innerRaw)}</table>`;
    }
    case 'tablerow':
    case 'tableheaderrow': {
      const common = commonAspAttrs(attrs, loc, origTag, '');
      return `<tr ${common}>${renderChild(innerRaw)}</tr>`;
    }
    case 'tablecell': {
      const common = commonAspAttrs(attrs, loc, origTag, '');
      const body = text ? escapeHtml(text) : renderChild(innerRaw);
      return `<td ${common}>${body}</td>`;
    }
    case 'tableheadercell': {
      const common = commonAspAttrs(attrs, loc, origTag, '');
      const body = text ? escapeHtml(text) : renderChild(innerRaw);
      return `<th ${common}>${body}</th>`;
    }
    case 'panel': {
      const group = getAttr(attrs, 'groupingtext');
      const common = commonAspAttrs(attrs, loc, origTag, 'fvs-asp-panel');
      const inner = renderChild(innerRaw);
      if (group) return `<fieldset ${common}><legend>${escapeHtml(group)}</legend>${inner}</fieldset>`;
      return `<div ${common}>${inner}</div>`;
    }
    case 'content':
    case 'contentplaceholder':
    case 'placeholder':
    case 'updatepanel':
    case 'contenttemplate':
    case 'multiview':
    case 'view':
    case 'repeater':
    case 'datalist':
    case 'formview':
    case 'itemtemplate':
    case 'headertemplate':
    case 'footertemplate': {
      const common = commonAspAttrs(attrs, loc, origTag, 'fvs-asp-container');
      const inner = renderChild(innerRaw);
      const badge = (ctrl === 'content' || ctrl === 'contentplaceholder' || ctrl === 'repeater' || ctrl === 'datalist')
        ? `<div class="fvs-asp-badge">${escapeHtml(origTag)}${id ? ` (${escapeHtml(id)})` : ''}</div>`
        : '';
      return `<div ${common}>${badge}${inner}</div>`;
    }
    default: {
      const common = commonAspAttrs(attrs, loc, origTag, 'fvs-asp-custom');
      const inner = innerRaw ? renderChild(innerRaw) : '';
      return `<div ${common}><span class="fvs-asp-badge">${escapeHtml(origTag)}${id ? ` (${escapeHtml(id)})` : ''}</span>${inner}</div>`;
    }
  }
}

const DESIGNER_OVERLAY_CSS = `
/* FakeVisualStudio WebUI 設計畫布內建樣式 */
.fvs-asp-btn { padding: 4px 12px; font: inherit; cursor: pointer; }
.fvs-asp-input { padding: 3px 6px; font: inherit; }
.fvs-asp-select { padding: 3px 6px; font: inherit; }
.fvs-asp-check { display: inline-flex; align-items: center; gap: 4px; cursor: pointer; }
.fvs-asp-list { display: inline-flex; flex-direction: column; gap: 4px; }
.fvs-asp-list.fvs-horiz { flex-direction: row; flex-wrap: wrap; gap: 10px; }
.fvs-asp-placeholder { color: #7a7a7a; font-style: italic; font-size: 12px; }
.fvs-asp-validator { color: #d13438; font-size: 12px; margin-left: 4px; }
.fvs-asp-expr { display: inline-block; padding: 0 5px; border-radius: 3px; background: #fff4ce; border: 1px solid #d9b23a; color: #5c4300; font-family: Menlo, Consolas, monospace; font-size: 11px; }
.fvs-asp-chip { display: inline-flex; align-items: center; gap: 4px; padding: 2px 7px; margin: 2px; border-radius: 3px; background: #eef3fb; border: 1px dashed #6b93d6; color: #1b4b8a; font-family: Menlo, Consolas, monospace; font-size: 11px; }
.fvs-asp-badge { display: inline-block; padding: 1px 6px; margin-bottom: 4px; border-radius: 2px; background: #e8eef7; color: #1f4e8c; font-family: Menlo, Consolas, monospace; font-size: 11px; }
.fvs-asp-custom { border: 1px dashed #8fa8cc; background: rgba(235, 243, 255, 0.45); padding: 6px 8px; margin: 4px 0; border-radius: 3px; }
.fvs-asp-grid { border-collapse: collapse; margin: 6px 0; min-width: 240px; font-size: 13px; background: #ffffff; }
.fvs-asp-grid caption { text-align: left; font-size: 11px; color: #555; padding: 2px 4px; font-family: Menlo, Consolas, monospace; }
.fvs-asp-grid th, .fvs-asp-grid td { border: 1px solid #c8c8c8; padding: 5px 10px; text-align: left; }
.fvs-asp-grid thead th { background: #f0f4f8; font-weight: 600; color: #222; }
.fvs-asp-calendar { display: inline-block; border: 1px solid #c8c8c8; border-radius: 4px; background: #fff; font-size: 12px; overflow: hidden; }
.fvs-cal-head { background: #f0f4f8; padding: 4px 8px; font-weight: 600; border-bottom: 1px solid #d8d8d8; }
.fvs-cal-grid { display: grid; grid-template-columns: repeat(7, 24px); text-align: center; padding: 4px; gap: 2px; }
body.fvs-show-outlines [data-fvs-line] { outline: 1px dashed rgba(0, 120, 212, 0.28); outline-offset: -1px; }
[data-fvs-line]:hover { cursor: pointer; }
.fvs-el-hover { outline: 2px dashed #0078d4 !important; outline-offset: 1px !important; }
.fvs-el-selected { outline: 2px solid #0078d4 !important; outline-offset: 1px !important; box-shadow: 0 0 0 3px rgba(0, 120, 212, 0.18) !important; }
`;

/**
 * 將 HTML / ASPX 原始碼轉為設計畫布專用的完整 srcdoc HTML
 * @param {string} source
 * @param {{filePath?:string, siteRoot?:string, showOutlines?:boolean}} opts
 */
export function transformWebMarkup(source, opts = {}) {
  const text = String(source ?? '');
  const filePath = opts.filePath || '';
  const fileDir = dirnameOf(filePath);
  const siteRoot = opts.siteRoot || fileDir;
  const baseDirUrl = fileDir ? `${workspaceAssetUrl(fileDir)}/` : '';
  const siteRootUrl = siteRoot ? workspaceAssetUrl(siteRoot) : '';

  const ctx = {
    lineStarts: buildLineIndex(text),
    siteRootUrl,
    stats: { aspControls: 0, linkedStylesheets: 0, directives: [] },
  };

  const transformed = transformFragment(text, ctx, 0);
  const baseTag = baseDirUrl ? `<base href="${escapeHtml(baseDirUrl)}" />` : '';
  const injectedHead = `${baseTag}<style id="fvs-designer-css">${DESIGNER_OVERLAY_CSS}</style>`;

  let html;
  if (/<html\b/i.test(transformed)) {
    if (/<head\b[^>]*>/i.test(transformed)) {
      html = transformed.replace(/<head\b[^>]*>/i, (m) => `${m}\n${injectedHead}`);
    } else {
      html = transformed.replace(/<html\b[^>]*>/i, (m) => `${m}\n<head>${injectedHead}</head>`);
    }
  } else {
    html = `<!DOCTYPE html>
<html lang="zh-Hant">
<head>
<meta charset="UTF-8" />
${injectedHead}
<style>body{margin:12px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI','Microsoft JhengHei','PingFang TC',sans-serif;font-size:14px;color:#222;background:#fff;}</style>
</head>
<body>
${transformed}
</body>
</html>`;
  }

  if (opts.showOutlines) {
    html = html.replace(/<body\b([^>]*)>/i, (m, attrs) => {
      if (/\bclass\s*=\s*"/i.test(attrs)) return `<body${attrs.replace(/\bclass\s*=\s*"/i, 'class="fvs-show-outlines ')}>`;
      if (/\bclass\s*=\s*'/i.test(attrs)) return `<body${attrs.replace(/\bclass\s*=\s*'/i, "class='fvs-show-outlines ")}>`;
      return `<body class="fvs-show-outlines"${attrs}>`;
    });
  }

  return { html, stats: ctx.stats };
}
