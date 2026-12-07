// WebUI 設計器（階段 2）：元素屬性解析與精準局部回寫引擎
// 不使用 innerHTML 整份覆寫，只針對目標開始標籤或純文字節點產生最小字元區間替換，
// 完整保留原檔縮排、屬性大小寫、runat="server"、事件處理器與 <%...%> 語法。

const ASP_TEXT_ATTR_CONTROLS = new Set([
  'button', 'linkbutton', 'label', 'literal', 'textbox', 'checkbox', 'radiobutton',
  'hyperlink', 'requiredfieldvalidator', 'regularexpressionvalidator',
  'comparevalidator', 'rangevalidator', 'customvalidator', 'tablecell', 'tableheadercell',
]);

const VOID_HTML_TAGS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr',
]);

function escapeAttrValue(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function escapeTextNode(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function unescapeBasic(s) {
  return String(s ?? '')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

/** 解析標籤屬性並保留每一個屬性在 tagStr 內的精準起訖範圍 */
function scanTagAttributes(tagStr) {
  const m = /^<([A-Za-z_][\w:.-]*)([\s\S]*?)(\/?)>$/.exec(tagStr);
  if (!m) return null;
  const tagName = m[1];
  const attrSegment = m[2];
  const selfClose = m[3] === '/';
  const attrBase = 1 + tagName.length;
  const closePos = tagStr.length - (selfClose ? 2 : 1);

  const attrs = [];
  const byLower = new Map();
  const re = /(\s*)([A-Za-z_][\w:.-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let am;
  while ((am = re.exec(attrSegment))) {
    const ws = am[1] || '';
    const name = am[2];
    const hasVal = am[3] !== undefined || am[4] !== undefined || am[5] !== undefined;
    const rawVal = am[3] ?? am[4] ?? am[5] ?? '';
    const quote = am[3] !== undefined ? '"' : am[4] !== undefined ? "'" : '"';
    const fullStart = attrBase + am.index;
    const nameStart = fullStart + ws.length;
    const fullEnd = attrBase + am.index + am[0].length;
    const entry = {
      name,
      lower: name.toLowerCase(),
      value: unescapeBasic(rawVal),
      hasVal,
      quote,
      fullStart,
      nameStart,
      fullEnd,
    };
    attrs.push(entry);
    byLower.set(entry.lower, entry);
  }
  return { tagName, selfClose, closePos, attrs, byLower };
}

/** 解析 inline style 字串為有序 key/value 陣列 */
export function parseInlineStyle(styleStr) {
  const entries = [];
  const byLower = new Map();
  if (!styleStr) return { entries, byLower };
  for (const part of String(styleStr).split(';')) {
    const idx = part.indexOf(':');
    if (idx < 0) continue;
    const prop = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (!prop) continue;
    const lower = prop.toLowerCase();
    const existing = byLower.get(lower);
    if (existing) {
      existing.value = val;
    } else {
      const item = { prop, lower, value: val };
      entries.push(item);
      byLower.set(lower, item);
    }
  }
  return { entries, byLower };
}

export function serializeInlineStyle(entries) {
  return entries
    .filter((e) => e.value !== '' && e.value !== null && e.value !== undefined)
    .map((e) => `${e.prop}: ${e.value}`)
    .join('; ');
}

/** 找出開始標籤後方的純文字區間（若內部含有子標籤或 <% 語法則回傳 null，避免誤傷結構） */
function findPureInnerTextSpan(source, openEnd, tagName) {
  const closeRe = new RegExp(`</${tagName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*>`, 'i');
  const rest = source.slice(openEnd);
  const cm = closeRe.exec(rest);
  if (!cm) return null;
  const inner = rest.slice(0, cm.index);
  if (inner.includes('<') || inner.includes('%>')) return null;
  return {
    text: unescapeBasic(inner.trim()),
    rawInner: inner,
    textStart: openEnd,
    textEnd: openEnd + cm.index,
  };
}

/** 取得目前開始標籤中某個屬性的值 */
function attrVal(parsed, lowerName) {
  return parsed.byLower.get(lowerName)?.value ?? '';
}

/**
 * 解析指定起訖偏移量的元素，回傳屬性面板所需的結構化欄位
 * @param {string} source
 * @param {number} startOffset
 * @param {number} endOffset
 */
export function inspectElementAt(source, startOffset, endOffset) {
  if (typeof source !== 'string') return null;
  if (startOffset < 0 || endOffset <= startOffset || endOffset > source.length) return null;
  const openTag = source.slice(startOffset, endOffset);
  const parsed = scanTagAttributes(openTag);
  if (!parsed) return null;

  const { tagName, selfClose } = parsed;
  const isServerControl = tagName.includes(':');
  const [prefix, ctrlRaw] = isServerControl ? tagName.split(':') : ['', tagName];
  const isAsp = isServerControl && prefix.toLowerCase() === 'asp';
  const ctrl = (ctrlRaw || tagName).toLowerCase();

  const styleRaw = attrVal(parsed, 'style');
  const styleObj = parseInlineStyle(styleRaw);
  const styleVal = (k) => styleObj.byLower.get(k)?.value ?? '';

  // 決定文字編輯模式
  let textMode = 'none';
  let text = '';
  let textAttrName = null;
  let innerSpan = null;

  if (isAsp && ASP_TEXT_ATTR_CONTROLS.has(ctrl)) {
    textMode = 'attr';
    textAttrName = 'Text';
    text = attrVal(parsed, 'text');
    if (!text && !selfClose && (ctrl === 'label' || ctrl === 'hyperlink' || ctrl === 'linkbutton' || ctrl === 'tablecell' || ctrl === 'tableheadercell')) {
      innerSpan = findPureInnerTextSpan(source, endOffset, tagName);
      if (innerSpan && innerSpan.text) {
        textMode = 'inner';
        text = innerSpan.text;
        textAttrName = null;
      }
    }
  } else if (!isServerControl && ctrl === 'input') {
    const inputType = attrVal(parsed, 'type').toLowerCase();
    if (!['checkbox', 'radio', 'file'].includes(inputType)) {
      textMode = 'attr';
      textAttrName = 'value';
      text = attrVal(parsed, 'value');
    }
  } else if (!selfClose && !VOID_HTML_TAGS.has(ctrl)) {
    innerSpan = findPureInnerTextSpan(source, endOffset, tagName);
    if (innerSpan) {
      textMode = 'inner';
      text = innerSpan.text;
    }
  }

  return {
    tagName,
    isAsp,
    isServerControl,
    start: startOffset,
    end: endOffset,
    id: attrVal(parsed, 'id'),
    cssClass: isAsp ? (attrVal(parsed, 'cssclass') || attrVal(parsed, 'class')) : attrVal(parsed, 'class'),
    textMode,
    textAttrName,
    text,
    placeholder: attrVal(parsed, 'placeholder'),
    tooltip: isAsp ? (attrVal(parsed, 'tooltip') || attrVal(parsed, 'title')) : attrVal(parsed, 'title'),
    enabled: isAsp ? attrVal(parsed, 'enabled').toLowerCase() : '',
    visible: isAsp ? attrVal(parsed, 'visible').toLowerCase() : '',
    width: (isAsp ? attrVal(parsed, 'width') : '') || styleVal('width'),
    height: (isAsp ? attrVal(parsed, 'height') : '') || styleVal('height'),
    color: (isAsp ? attrVal(parsed, 'forecolor') : '') || styleVal('color'),
    backgroundColor: (isAsp ? attrVal(parsed, 'backcolor') : '') || styleVal('background-color'),
    fontSize: (isAsp ? attrVal(parsed, 'font-size') : '') || styleVal('font-size'),
    textAlign: styleVal('text-align'),
    padding: styleVal('padding'),
    margin: styleVal('margin'),
    style: styleRaw,
  };
}

/**
 * 對開始標籤字串進行精準屬性修改（只改指定屬性，完整保留其他屬性與順序）
 * @param {string} openTag
 * @param {Map<string, {preferredName:string, value:string|null}>} attrUpdates lowerName -> update
 */
function applyTagAttributeUpdates(openTag, attrUpdates) {
  const parsed = scanTagAttributes(openTag);
  if (!parsed) return openTag;

  const edits = [];
  const toAppend = [];

  for (const [lower, upd] of attrUpdates.entries()) {
    const existing = parsed.byLower.get(lower);
    const val = upd.value == null ? '' : String(upd.value).trim();
    if (existing) {
      if (val === '') {
        // 移除此屬性（連同前方空白）
        edits.push({ start: existing.fullStart, end: existing.fullEnd, text: '' });
      } else {
        const q = existing.quote || '"';
        const escaped = escapeAttrValue(val);
        const rep = `${existing.name}=${q}${escaped}${q}`;
        edits.push({ start: existing.nameStart, end: existing.fullEnd, text: rep });
      }
    } else if (val !== '') {
      toAppend.push(`${upd.preferredName}="${escapeAttrValue(val)}"`);
    }
  }

  // 由後往前套用，避免偏移量錯位
  edits.sort((a, b) => b.start - a.start);
  let out = openTag;
  let closeDelta = 0;
  for (const e of edits) {
    out = out.slice(0, e.start) + e.text + out.slice(e.end);
    closeDelta += e.text.length - (e.end - e.start);
  }

  if (toAppend.length) {
    const insertAt = parsed.closePos + closeDelta;
    // 保留自閉合前既有空白（例如 `<asp:Button ... />`）
    const before = out.slice(0, insertAt);
    const after = out.slice(insertAt);
    const trimBefore = before.replace(/[ \t]+$/, '');
    const trailingSpace = parsed.selfClose ? ' ' : '';
    out = `${trimBefore} ${toAppend.join(' ')}${trailingSpace}${after}`;
  }
  return out;
}

/**
 * 依屬性面板修改內容計算原始碼最小局部替換區間
 * @param {string} source
 * @param {number} startOffset
 * @param {number} endOffset
 * @param {object} patch
 * @returns {{rangeStart:number, rangeEnd:number, replacement:string, newOpenEnd:number}|null}
 */
export function computeElementPatch(source, startOffset, endOffset, patch) {
  if (!patch || typeof source !== 'string') return null;
  if (startOffset < 0 || endOffset <= startOffset || endOffset > source.length) return null;

  const openTag = source.slice(startOffset, endOffset);
  const parsed = scanTagAttributes(openTag);
  if (!parsed) return null;

  const { tagName, selfClose } = parsed;
  const isServerControl = tagName.includes(':');
  const [prefix, ctrlRaw] = isServerControl ? tagName.split(':') : ['', tagName];
  const isAsp = isServerControl && prefix.toLowerCase() === 'asp';
  const ctrl = (ctrlRaw || tagName).toLowerCase();

  const attrUpdates = new Map();
  const setAttr = (preferredName, value) => {
    attrUpdates.set(preferredName.toLowerCase(), { preferredName, value });
  };

  if ('id' in patch) setAttr(isAsp ? 'ID' : 'id', patch.id);
  if ('cssClass' in patch) {
    if (isAsp) {
      setAttr('CssClass', patch.cssClass);
      if (parsed.byLower.has('class') && !parsed.byLower.has('cssclass')) {
        setAttr('class', '');
      }
    } else {
      setAttr('class', patch.cssClass);
    }
  }
  if ('placeholder' in patch) setAttr(isAsp ? 'Placeholder' : 'placeholder', patch.placeholder);
  if ('tooltip' in patch) setAttr(isAsp ? 'ToolTip' : 'title', patch.tooltip);
  if (isAsp && 'enabled' in patch) {
    const v = String(patch.enabled || '').toLowerCase();
    setAttr('Enabled', v === 'false' ? 'false' : v === 'true' ? 'true' : '');
  }
  if (isAsp && 'visible' in patch) {
    const v = String(patch.visible || '').toLowerCase();
    setAttr('Visible', v === 'false' ? 'false' : v === 'true' ? 'true' : '');
  }

  // 處理 style 與尺寸／色彩
  const styleKeys = ['width', 'height', 'color', 'backgroundColor', 'fontSize', 'textAlign', 'padding', 'margin'];
  const hasExplicitStyle = 'style' in patch;
  const hasStyleProps = styleKeys.some((k) => k in patch);

  if (hasExplicitStyle) {
    setAttr('style', patch.style);
  } else if (hasStyleProps) {
    const styleObj = parseInlineStyle(attrVal(parsed, 'style'));
    const setStyleProp = (cssProp, value) => {
      const v = String(value ?? '').trim();
      const lower = cssProp.toLowerCase();
      const hit = styleObj.byLower.get(lower);
      if (hit) hit.value = v;
      else if (v) {
        const item = { prop: cssProp, lower, value: v };
        styleObj.entries.push(item);
        styleObj.byLower.set(lower, item);
      }
    };
    let styleTouched = false;

    if ('width' in patch) {
      if (isAsp) {
        setAttr('Width', patch.width);
        if (styleObj.byLower.has('width')) { setStyleProp('width', ''); styleTouched = true; }
      } else {
        setStyleProp('width', patch.width);
        styleTouched = true;
      }
    }
    if ('height' in patch) {
      if (isAsp) {
        setAttr('Height', patch.height);
        if (styleObj.byLower.has('height')) { setStyleProp('height', ''); styleTouched = true; }
      } else {
        setStyleProp('height', patch.height);
        styleTouched = true;
      }
    }
    if ('color' in patch) {
      if (isAsp && parsed.byLower.has('forecolor')) {
        setAttr('ForeColor', patch.color);
      } else {
        setStyleProp('color', patch.color);
        styleTouched = true;
      }
    }
    if ('backgroundColor' in patch) {
      if (isAsp && parsed.byLower.has('backcolor')) {
        setAttr('BackColor', patch.backgroundColor);
      } else {
        setStyleProp('background-color', patch.backgroundColor);
        styleTouched = true;
      }
    }
    if ('fontSize' in patch) {
      if (isAsp && parsed.byLower.has('font-size')) {
        setAttr('Font-Size', patch.fontSize);
      } else {
        setStyleProp('font-size', patch.fontSize);
        styleTouched = true;
      }
    }
    if ('textAlign' in patch) { setStyleProp('text-align', patch.textAlign); styleTouched = true; }
    if ('padding' in patch) { setStyleProp('padding', patch.padding); styleTouched = true; }
    if ('margin' in patch) { setStyleProp('margin', patch.margin); styleTouched = true; }

    if (styleTouched) {
      setAttr('style', serializeInlineStyle(styleObj.entries));
    }
  }

  // 處理文字內容（屬性或純文字子節點）
  let innerEdit = null;
  if ('text' in patch) {
    const info = inspectElementAt(source, startOffset, endOffset);
    if (info && info.textMode === 'attr' && info.textAttrName) {
      setAttr(info.textAttrName, patch.text);
    } else if (info && info.textMode === 'inner' && !selfClose) {
      const span = findPureInnerTextSpan(source, endOffset, tagName);
      if (span) {
        const leading = /^(\s*)/.exec(span.rawInner)[1] || '';
        const trailing = /(\s*)$/.exec(span.rawInner)[1] || '';
        const body = span.rawInner.includes('\n')
          ? `${leading}${escapeTextNode(patch.text)}${trailing}`
          : escapeTextNode(patch.text);
        innerEdit = { start: span.textStart, end: span.textEnd, text: body };
      }
    }
  }

  const nextOpenTag = attrUpdates.size ? applyTagAttributeUpdates(openTag, attrUpdates) : openTag;
  const openChanged = nextOpenTag !== openTag;

  if (!openChanged && !innerEdit) return null;

  if (innerEdit && !openChanged) {
    return {
      rangeStart: innerEdit.start,
      rangeEnd: innerEdit.end,
      replacement: innerEdit.text,
      newOpenEnd: endOffset,
    };
  }

  if (innerEdit && openChanged) {
    // openTag 緊接在 innerEdit 前面，一次連續區間替換即可同時更新標籤與純文字
    return {
      rangeStart: startOffset,
      rangeEnd: innerEdit.end,
      replacement: nextOpenTag + innerEdit.text,
      newOpenEnd: startOffset + nextOpenTag.length,
    };
  }

  return {
    rangeStart: startOffset,
    rangeEnd: endOffset,
    replacement: nextOpenTag,
    newOpenEnd: startOffset + nextOpenTag.length,
  };
}
