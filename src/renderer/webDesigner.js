// WebUI 所見即得設計器控制器（階段 1＋2：原始碼 / 分割 / 設計、ASP.NET 模擬渲染、點擊定位、右側屬性面板雙向局部回寫）
import { isWebDesignable, isAspxFile, transformWebMarkup } from '../shared/webDesignerTransform.mjs';
import { inspectElementAt, computeElementPatch } from '../shared/webDesignerEdit.mjs';

function normalizeColorForPicker(raw) {
  if (!raw) return '#000000';
  const s = String(raw).trim();
  if (/^#[0-9a-f]{6}$/i.test(s)) return s;
  if (/^#[0-9a-f]{3}$/i.test(s)) return `#${s[1]}${s[1]}${s[2]}${s[2]}${s[3]}${s[3]}`;
  return '#000000';
}

export class WebDesignerController {
  /**
   * @param {object} hooks
   * @param {(id:string)=>HTMLElement} hooks.$
   * @param {(path:string)=>string|null} hooks.getSiteRoot
   * @param {(line:number, col?:number)=>void} hooks.jumpToSource
   * @param {(startOffset:number, endOffset:number, replacement:string)=>boolean} hooks.applySourceEdit
   * @param {()=>void} hooks.beforeOpenVisual
   * @param {()=>void} hooks.onLayoutChange
   * @param {(msg:string)=>void} hooks.setMessage
   */
  constructor(hooks) {
    this.hooks = hooks;
    this.tab = null;
    this.mode = 'source'; // 'source' | 'split' | 'design'
    this.viewport = 'auto'; // 'auto' | '1280' | '768' | '390'
    this.showOutlines = false;
    this.showProps = true;
    this.renderTimer = null;
    this.lastScroll = { x: 0, y: 0 };
    this.selectedLine = null;
    this.selectedRange = null; // { start, end }
    this.selectedInfo = null;
    this.hoveredEl = null;
    this.selectedEl = null;
    this._applyingPatch = false;
    this._bindUi();
  }

  _bindUi() {
    const $ = this.hooks.$;

    // 底部「設計 / 分割 / 原始碼」切換列
    for (const btn of document.querySelectorAll('#web-mode-bar .wd-mode-btn')) {
      btn.addEventListener('click', () => this.setMode(btn.dataset.mode));
    }

    // 預覽視口寬度切換
    $('wd-viewport')?.addEventListener('change', (e) => {
      this.viewport = e.target.value || 'auto';
      this._applyViewport();
    });

    // 設計邊框開關
    $('wd-outlines')?.addEventListener('click', () => {
      this.showOutlines = !this.showOutlines;
      $('wd-outlines')?.classList.toggle('on', this.showOutlines);
      this.renderNow();
    });

    // 顯示 / 隱藏右側屬性面板
    $('wd-toggle-props')?.addEventListener('click', () => {
      this.showProps = !this.showProps;
      $('wd-toggle-props')?.classList.toggle('on', this.showProps);
      $('wd-props')?.classList.toggle('hidden', !this.showProps);
      this.hooks.onLayoutChange();
    });

    // 手動重新整理
    $('wd-refresh')?.addEventListener('click', () => {
      this.renderNow();
      this.hooks.setMessage('已重新整理 WebUI 設計預覽');
    });

    // 點擊頂部元素狀態列直接跳轉原始碼
    $('wd-selected')?.addEventListener('click', () => {
      if (!this.selectedInfo) return;
      if (this.mode === 'design') this.setMode('split');
      this.hooks.jumpToSource(this.selectedInfo.line, this.selectedInfo.col || 1);
    });

    // 分割拖曳條（調整 Monaco 與 WebUI 預覽寬度比例）
    const sp = $('web-designer-splitter');
    const pane = $('web-designer-pane');
    if (sp && pane) {
      sp.addEventListener('mousedown', (e) => {
        e.preventDefault();
        sp.classList.add('dragging');
        const frame = $('web-designer-frame');
        if (frame) frame.style.pointerEvents = 'none';
        const startX = e.clientX;
        const startW = pane.offsetWidth;
        const move = (ev) => {
          pane.style.flex = 'none';
          pane.style.width = `${Math.max(260, Math.min(window.innerWidth - 360, startW - (ev.clientX - startX)))}px`;
        };
        const up = () => {
          sp.classList.remove('dragging');
          if (frame) frame.style.pointerEvents = '';
          document.removeEventListener('mousemove', move);
          document.removeEventListener('mouseup', up);
          this.hooks.onLayoutChange();
        };
        document.addEventListener('mousemove', move);
        document.addEventListener('mouseup', up);
      });
    }
  }

  isActiveVisual() {
    return !!(this.tab && this.mode !== 'source');
  }

  /** 切換目前作用中分頁 */
  setTab(tab) {
    this.tab = tab && !tab.diff && isWebDesignable(tab.path) ? tab : null;
    this.selectedLine = null;
    this.selectedRange = null;
    this.selectedInfo = null;
    this.hoveredEl = null;
    this.selectedEl = null;
    const $ = this.hooks.$;

    if (!this.tab) {
      $('web-mode-bar')?.classList.add('hidden');
      this._hideVisualPanes();
      this.mode = 'source';
      this._renderPropsEmpty();
      return;
    }

    $('web-mode-bar')?.classList.remove('hidden');
    const savedMode = this.tab.webViewMode || 'source';
    this.setMode(savedMode, { fromTabSwitch: true });
    this._renderPropsEmpty();
  }

  /** 切換 'source' | 'split' | 'design' */
  setMode(mode, { fromTabSwitch = false } = {}) {
    if (!this.tab) return;
    const next = mode === 'design' || mode === 'split' ? mode : 'source';
    if (next !== 'source' && !fromTabSwitch) {
      this.hooks.beforeOpenVisual();
    }
    this.mode = next;
    this.tab.webViewMode = next;

    const $ = this.hooks.$;
    const editorEl = $('editor');
    const splitterEl = $('web-designer-splitter');
    const paneEl = $('web-designer-pane');

    for (const btn of document.querySelectorAll('#web-mode-bar .wd-mode-btn')) {
      btn.classList.toggle('active', btn.dataset.mode === next);
    }

    if (next === 'source') {
      editorEl?.classList.remove('hidden');
      splitterEl?.classList.add('hidden');
      paneEl?.classList.add('hidden');
      this.hooks.onLayoutChange();
      return;
    }

    if (next === 'design') {
      editorEl?.classList.add('hidden');
      splitterEl?.classList.add('hidden');
      paneEl?.classList.remove('hidden');
      if (paneEl) {
        paneEl.style.flex = '1';
        paneEl.style.width = '';
      }
    } else {
      editorEl?.classList.remove('hidden');
      splitterEl?.classList.remove('hidden');
      paneEl?.classList.remove('hidden');
      if (paneEl && !paneEl.style.width) {
        paneEl.style.flex = '1';
      }
    }

    $('wd-props')?.classList.toggle('hidden', !this.showProps);
    this._applyViewport();
    this.renderNow();
    this.hooks.onLayoutChange();
  }

  _hideVisualPanes() {
    const $ = this.hooks.$;
    $('editor')?.classList.remove('hidden');
    $('web-designer-splitter')?.classList.add('hidden');
    $('web-designer-pane')?.classList.add('hidden');
  }

  _applyViewport() {
    const frame = this.hooks.$('web-designer-frame');
    if (!frame) return;
    if (this.viewport === 'auto') {
      frame.style.width = '100%';
      frame.classList.remove('wd-framed');
    } else {
      frame.style.width = `${this.viewport}px`;
      frame.classList.add('wd-framed');
    }
  }

  /** Monaco 內容變更時以 debounce 重新渲染預覽 */
  scheduleRender(tab) {
    if (!this.tab || tab !== this.tab || this.mode === 'source') return;
    if (this._applyingPatch) return;
    clearTimeout(this.renderTimer);
    this.renderTimer = setTimeout(() => this.renderNow(), 220);
  }

  /** 立即重新編譯並渲染 iframe */
  renderNow() {
    clearTimeout(this.renderTimer);
    if (!this.tab || this.mode === 'source') return;
    const $ = this.hooks.$;
    const frame = $('web-designer-frame');
    if (!frame) return;

    try {
      const win = frame.contentWindow;
      if (win) this.lastScroll = { x: win.scrollX || 0, y: win.scrollY || 0 };
    } catch {
      /* 忽略 */
    }

    const siteRoot = this.hooks.getSiteRoot(this.tab.path);
    const source = this.tab.model.getValue();
    const { html, stats } = transformWebMarkup(source, {
      filePath: this.tab.path,
      siteRoot,
      showOutlines: this.showOutlines,
    });

    const badge = $('wd-badge');
    if (badge) {
      const kind = isAspxFile(this.tab.path) ? 'ASPX 設計' : 'HTML 設計';
      badge.textContent = stats.aspControls > 0 ? `${kind}（${stats.aspControls} 個 ASP）` : kind;
    }

    const selEl = $('wd-selected');
    if (selEl && !this.selectedInfo) {
      selEl.textContent = '點擊預覽元件可檢視並編輯屬性';
      selEl.classList.remove('has-target');
    }

    frame.onload = () => this._attachFrameEvents(frame);
    frame.srcdoc = html;
  }

  _attachFrameEvents(frame) {
    let doc;
    try {
      doc = frame.contentDocument;
    } catch {
      return;
    }
    if (!doc) return;

    try {
      frame.contentWindow?.scrollTo(this.lastScroll.x, this.lastScroll.y);
    } catch {
      /* 忽略 */
    }

    const tip = this.hooks.$('wd-hover-tip');
    const findMapped = (el) => {
      let cur = el;
      while (cur && cur.nodeType === 1) {
        if (cur.hasAttribute('data-fvs-line')) return cur;
        cur = cur.parentElement;
      }
      return null;
    };

    const describe = (el) => {
      const tag = el.getAttribute('data-fvs-tag') || el.tagName.toLowerCase();
      const id = el.getAttribute('data-fvs-id');
      const line = Number(el.getAttribute('data-fvs-line')) || 1;
      const col = Number(el.getAttribute('data-fvs-col')) || 1;
      const startAttr = el.getAttribute('data-fvs-start');
      const endAttr = el.getAttribute('data-fvs-end');
      const start = startAttr !== null ? Number(startAttr) : null;
      const end = endAttr !== null ? Number(endAttr) : null;
      return { tag, id, line, col, start, end, label: `<${tag}${id ? ` ID="${id}"` : ''}> · 第 ${line} 行` };
    };

    doc.addEventListener('mouseover', (e) => {
      const target = findMapped(e.target);
      if (this.hoveredEl && this.hoveredEl !== target) {
        this.hoveredEl.classList.remove('fvs-el-hover');
      }
      this.hoveredEl = target;
      if (!target) {
        tip?.classList.add('hidden');
        return;
      }
      target.classList.add('fvs-el-hover');
      if (tip) {
        const info = describe(target);
        tip.textContent = info.label;
        tip.classList.remove('hidden');
      }
    });

    doc.addEventListener('mouseout', (e) => {
      if (!e.relatedTarget) {
        this.hoveredEl?.classList.remove('fvs-el-hover');
        this.hoveredEl = null;
        tip?.classList.add('hidden');
      }
    });

    doc.addEventListener(
      'click',
      (e) => {
        e.preventDefault();
        e.stopPropagation();
        const target = findMapped(e.target);
        if (!target) return;
        this._markSelected(doc, target);
        const info = describe(target);
        this.selectedInfo = info;
        this.selectedLine = info.line;
        this.selectedRange = info.start !== null && info.end !== null ? { start: info.start, end: info.end } : null;
        this._updateSelectedBanner(info);
        this._renderPropsFromRange();
        this.hooks.jumpToSource(info.line, info.col);
        this.hooks.setMessage(`已選取 ${info.label}`);
      },
      true
    );

    doc.addEventListener(
      'dblclick',
      (e) => {
        e.preventDefault();
        e.stopPropagation();
        const target = findMapped(e.target);
        if (!target) return;
        const info = describe(target);
        if (this.mode === 'design') this.setMode('split');
        this.hooks.jumpToSource(info.line, info.col);
      },
      true
    );

    // 還原上次選取元素的框選（優先以精準 start 偏移量比對，其次退回行號）
    if (this.selectedRange) {
      const exact = doc.querySelector(`[data-fvs-start="${this.selectedRange.start}"]`);
      if (exact) {
        this._markSelected(doc, exact);
        const info = describe(exact);
        this.selectedInfo = info;
        this.selectedLine = info.line;
        this.selectedRange = info.start !== null && info.end !== null ? { start: info.start, end: info.end } : this.selectedRange;
        this._updateSelectedBanner(info);
        return;
      }
    }
    if (this.selectedLine) this.highlightLine(this.selectedLine);
  }

  _updateSelectedBanner(info) {
    const selEl = this.hooks.$('wd-selected');
    if (!selEl) return;
    if (!info) {
      selEl.textContent = '點擊預覽元件可檢視並編輯屬性';
      selEl.classList.remove('has-target');
      return;
    }
    selEl.textContent = `${info.label}（點擊定位）`;
    selEl.classList.add('has-target');
  }

  _markSelected(doc, el) {
    if (this.selectedEl && this.selectedEl !== el) {
      this.selectedEl.classList.remove('fvs-el-selected');
    }
    this.selectedEl = el;
    if (el) el.classList.add('fvs-el-selected');
    void doc;
  }

  /** 當 Monaco 游標移動時，在分割預覽中同步反白最接近該行的元素並更新屬性面板 */
  highlightLine(lineNumber) {
    if (!this.tab || this.mode === 'source' || !lineNumber) return;
    this.selectedLine = lineNumber;
    const frame = this.hooks.$('web-designer-frame');
    let doc;
    try {
      doc = frame?.contentDocument;
    } catch {
      return;
    }
    if (!doc) return;
    const nodes = doc.querySelectorAll('[data-fvs-line]');
    let best = null;
    let bestLine = -1;
    for (const n of nodes) {
      const ln = Number(n.getAttribute('data-fvs-line')) || 0;
      if (ln <= lineNumber && ln >= bestLine) {
        bestLine = ln;
        best = n;
      }
    }
    this._markSelected(doc, best);
    if (best) {
      const startAttr = best.getAttribute('data-fvs-start');
      const endAttr = best.getAttribute('data-fvs-end');
      if (startAttr !== null && endAttr !== null) {
        const nextStart = Number(startAttr);
        const nextEnd = Number(endAttr);
        const changed = !this.selectedRange || this.selectedRange.start !== nextStart || this.selectedRange.end !== nextEnd;
        this.selectedRange = { start: nextStart, end: nextEnd };
        const tag = best.getAttribute('data-fvs-tag') || best.tagName.toLowerCase();
        const id = best.getAttribute('data-fvs-id');
        this.selectedInfo = {
          tag,
          id,
          line: bestLine,
          col: Number(best.getAttribute('data-fvs-col')) || 1,
          start: nextStart,
          end: nextEnd,
          label: `<${tag}${id ? ` ID="${id}"` : ''}> · 第 ${bestLine} 行`,
        };
        this._updateSelectedBanner(this.selectedInfo);
        if (changed && !this._isEditingPropsInput()) this._renderPropsFromRange();
      }
    }
  }

  _isEditingPropsInput() {
    const ae = document.activeElement;
    const box = this.hooks.$('wd-props');
    return !!(ae && box && box.contains(ae) && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA' || ae.tagName === 'SELECT'));
  }

  _renderPropsEmpty(msg = '點擊左側畫布任一元件，即可修改 ID、Text、CssClass 與寬高樣式並精準回寫原始碼。') {
    const $ = this.hooks.$;
    const tagEl = $('wd-props-tag');
    if (tagEl) tagEl.textContent = '未選取';
    const body = $('wd-props-body');
    if (body) {
      body.replaceChildren();
      const empty = document.createElement('div');
      empty.className = 'wd-props-empty';
      empty.textContent = msg;
      body.appendChild(empty);
    }
  }

  _renderPropsFromRange() {
    const $ = this.hooks.$;
    const body = $('wd-props-body');
    const tagEl = $('wd-props-tag');
    if (!body || !this.tab || !this.selectedRange) {
      this._renderPropsEmpty();
      return;
    }

    const source = this.tab.model.getValue();
    const info = inspectElementAt(source, this.selectedRange.start, this.selectedRange.end);
    if (!info) {
      this._renderPropsEmpty('目前元素無法解析為可編輯標籤（可能是動態表達式）。');
      return;
    }

    if (tagEl) {
      tagEl.textContent = `<${info.tagName}>`;
      tagEl.title = `${info.tagName}${info.id ? ` #${info.id}` : ''}`;
    }

    const applyPatch = (patch, label) => {
      if (!this.tab || !this.selectedRange) return;
      const curSrc = this.tab.model.getValue();
      const edit = computeElementPatch(curSrc, this.selectedRange.start, this.selectedRange.end, patch);
      if (!edit) return;
      this._applyingPatch = true;
      try {
        const ok = this.hooks.applySourceEdit(edit.rangeStart, edit.rangeEnd, edit.replacement);
        if (!ok) return;
        this.selectedRange = { start: this.selectedRange.start, end: edit.newOpenEnd };
      } finally {
        this._applyingPatch = false;
      }
      // 更新進階 style 欄位與畫布
      const updated = inspectElementAt(this.tab.model.getValue(), this.selectedRange.start, this.selectedRange.end);
      if (updated) {
        const styleInput = body.querySelector('[data-prop="style"]');
        if (styleInput && !('style' in patch)) styleInput.value = updated.style;
      }
      this.renderNow();
      if (label) this.hooks.setMessage(`已回寫 ${info.tagName} 的 ${label}（可用復原鍵還原）`);
    };

    const mkGroup = (title) => {
      const g = document.createElement('div');
      g.className = 'wd-prop-group';
      const h = document.createElement('div');
      h.className = 'wd-prop-group-title';
      h.textContent = title;
      g.appendChild(h);
      return g;
    };

    const mkTextField = (label, prop, value, placeholder = '') => {
      const row = document.createElement('div');
      row.className = 'wd-prop-row';
      const lb = document.createElement('label');
      lb.textContent = label;
      const inp = document.createElement('input');
      inp.type = 'text';
      inp.value = value || '';
      inp.placeholder = placeholder;
      inp.spellcheck = false;
      inp.dataset.prop = prop;
      let lastCommitted = inp.value;
      const commit = () => {
        if (inp.value === lastCommitted) return;
        lastCommitted = inp.value;
        applyPatch({ [prop]: inp.value }, label);
      };
      inp.addEventListener('change', commit);
      inp.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          commit();
          inp.blur();
        }
      });
      row.append(lb, inp);
      return row;
    };

    const mkSelectField = (label, prop, value, options) => {
      const row = document.createElement('div');
      row.className = 'wd-prop-row';
      const lb = document.createElement('label');
      lb.textContent = label;
      const sel = document.createElement('select');
      sel.dataset.prop = prop;
      for (const [val, text] of options) {
        const opt = document.createElement('option');
        opt.value = val;
        opt.textContent = text;
        if (val === (value || '')) opt.selected = true;
        sel.appendChild(opt);
      }
      sel.addEventListener('change', () => applyPatch({ [prop]: sel.value }, label));
      row.append(lb, sel);
      return row;
    };

    const mkColorField = (label, prop, value) => {
      const row = document.createElement('div');
      row.className = 'wd-prop-row';
      const lb = document.createElement('label');
      lb.textContent = label;
      const wrap = document.createElement('div');
      wrap.className = 'wd-prop-color-wrap';
      const picker = document.createElement('input');
      picker.type = 'color';
      picker.value = normalizeColorForPicker(value);
      const inp = document.createElement('input');
      inp.type = 'text';
      inp.value = value || '';
      inp.placeholder = '例如 #333333';
      inp.spellcheck = false;
      inp.dataset.prop = prop;
      picker.addEventListener('input', () => {
        inp.value = picker.value;
        applyPatch({ [prop]: picker.value }, label);
      });
      inp.addEventListener('change', () => {
        picker.value = normalizeColorForPicker(inp.value);
        applyPatch({ [prop]: inp.value }, label);
      });
      wrap.append(picker, inp);
      row.append(lb, wrap);
      return row;
    };

    body.replaceChildren();

    // 1. 識別與類別
    const gId = mkGroup('識別與類別');
    gId.append(
      mkTextField(info.isAsp ? 'ID' : 'id', 'id', info.id, info.isAsp ? '例如 btnSubmit' : '例如 main-title'),
      mkTextField(info.isAsp ? 'CssClass' : 'class', 'cssClass', info.cssClass, '例如 btn btn-primary')
    );
    body.appendChild(gId);

    // 2. 文字與互動
    const gText = mkGroup('文字與內容');
    if (info.textMode !== 'none') {
      const textLabel = info.textAttrName ? `文字（${info.textAttrName}）` : '文字內容';
      gText.append(mkTextField(textLabel, 'text', info.text, '輸入顯示文字'));
    } else {
      const note = document.createElement('div');
      note.className = 'wd-prop-note';
      note.textContent = '此容器包含子元素或伺服器區塊，已鎖定內部文字以保護結構。';
      gText.append(note);
    }
    if (info.tagName.toLowerCase().includes('textbox') || info.tagName.toLowerCase() === 'input' || info.tagName.toLowerCase() === 'textarea') {
      gText.append(mkTextField('提示文字（Placeholder）', 'placeholder', info.placeholder, '輸入提示文字'));
    }
    gText.append(mkTextField(info.isAsp ? '工具提示（ToolTip）' : '工具提示（title）', 'tooltip', info.tooltip, '滑鼠移入說明'));
    if (info.isAsp) {
      const two = document.createElement('div');
      two.className = 'wd-prop-row two-col';
      const c1 = document.createElement('div');
      c1.className = 'wd-prop-col';
      c1.appendChild(mkSelectField('Enabled', 'enabled', info.enabled, [['', '預設'], ['true', 'True'], ['false', 'False']]));
      const c2 = document.createElement('div');
      c2.className = 'wd-prop-col';
      c2.appendChild(mkSelectField('Visible', 'visible', info.visible, [['', '預設'], ['true', 'True'], ['false', 'False']]));
      two.append(c1, c2);
      gText.append(two);
    }
    body.appendChild(gText);

    // 3. 尺寸與外觀
    const gLayout = mkGroup('尺寸與外觀');
    const sizeRow = document.createElement('div');
    sizeRow.className = 'wd-prop-row two-col';
    const wCol = document.createElement('div');
    wCol.className = 'wd-prop-col';
    wCol.appendChild(mkTextField(info.isAsp ? 'Width' : '寬度 (width)', 'width', info.width, '如 200px / 100%'));
    const hCol = document.createElement('div');
    hCol.className = 'wd-prop-col';
    hCol.appendChild(mkTextField(info.isAsp ? 'Height' : '高度 (height)', 'height', info.height, '如 36px'));
    sizeRow.append(wCol, hCol);
    gLayout.append(
      sizeRow,
      mkColorField('文字顏色', 'color', info.color),
      mkColorField('背景顏色', 'backgroundColor', info.backgroundColor)
    );
    const fontRow = document.createElement('div');
    fontRow.className = 'wd-prop-row two-col';
    const fsCol = document.createElement('div');
    fsCol.className = 'wd-prop-col';
    fsCol.appendChild(mkTextField('字型大小', 'fontSize', info.fontSize, '如 14px'));
    const alCol = document.createElement('div');
    alCol.className = 'wd-prop-col';
    alCol.appendChild(mkSelectField('對齊', 'textAlign', info.textAlign, [['', '預設'], ['left', '靠左'], ['center', '置中'], ['right', '靠右']]));
    fontRow.append(fsCol, alCol);
    gLayout.append(fontRow);

    const spaceRow = document.createElement('div');
    spaceRow.className = 'wd-prop-row two-col';
    const pCol = document.createElement('div');
    pCol.className = 'wd-prop-col';
    pCol.appendChild(mkTextField('內距 (padding)', 'padding', info.padding, '如 8px 12px'));
    const mCol = document.createElement('div');
    mCol.className = 'wd-prop-col';
    mCol.appendChild(mkTextField('外距 (margin)', 'margin', info.margin, '如 0 0 8px 0'));
    spaceRow.append(pCol, mCol);
    gLayout.append(spaceRow);
    body.appendChild(gLayout);

    // 4. 進階 style 與操作
    const gAdv = mkGroup('進階樣式（style）');
    const styleRow = document.createElement('div');
    styleRow.className = 'wd-prop-row';
    const ta = document.createElement('textarea');
    ta.value = info.style || '';
    ta.placeholder = '例如 border: 1px solid #ccc; border-radius: 4px;';
    ta.spellcheck = false;
    ta.dataset.prop = 'style';
    ta.addEventListener('change', () => {
      applyPatch({ style: ta.value }, 'style');
      this._renderPropsFromRange();
    });
    styleRow.appendChild(ta);
    gAdv.appendChild(styleRow);

    const acts = document.createElement('div');
    acts.className = 'wd-prop-actions';
    const btnJump = document.createElement('button');
    btnJump.textContent = '定位原始碼';
    btnJump.addEventListener('click', () => {
      if (this.mode === 'design') this.setMode('split');
      if (this.selectedInfo) this.hooks.jumpToSource(this.selectedInfo.line, this.selectedInfo.col);
    });
    acts.appendChild(btnJump);
    gAdv.appendChild(acts);
    body.appendChild(gAdv);
  }
}
