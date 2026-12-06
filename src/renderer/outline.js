// 大綱面板：列出目前檔案的類別、方法、屬性…，點選跳到該行
import { parseSymbols, symbolAtLine, SymbolKind as K } from '../shared/symbols.mjs';

export const KIND_ICON = {
  [K.File]: 'symbol-file', [K.Module]: 'symbol-module', [K.Namespace]: 'symbol-namespace', [K.Package]: 'symbol-package',
  [K.Class]: 'symbol-class', [K.Method]: 'symbol-method', [K.Property]: 'symbol-property', [K.Field]: 'symbol-field',
  [K.Constructor]: 'symbol-constructor', [K.Enum]: 'symbol-enum', [K.Interface]: 'symbol-interface',
  [K.Function]: 'symbol-function', [K.Variable]: 'symbol-variable', [K.Constant]: 'symbol-constant',
  [K.EnumMember]: 'symbol-enum-member', [K.Struct]: 'symbol-structure', [K.Event]: 'symbol-event', [K.Operator]: 'symbol-operator',
};
export const KIND_NAME = {
  [K.Module]: '模組', [K.Namespace]: '命名空間', [K.Package]: '套件', [K.Class]: '類別', [K.Method]: '方法',
  [K.Property]: '屬性', [K.Field]: '欄位', [K.Constructor]: '建構函式', [K.Enum]: '列舉', [K.Interface]: '介面',
  [K.Function]: '函式', [K.Variable]: '變數', [K.Constant]: '常數', [K.EnumMember]: '列舉成員', [K.Struct]: '結構',
  [K.Event]: '事件', [K.Operator]: '運算子',
};

export function iconHtml(kind) {
  return `<i class="codicon codicon-${KIND_ICON[kind] || 'symbol-misc'} sym-${KIND_ICON[kind] || 'misc'}"></i>`;
}

export class OutlineView {
  /**
   * @param {HTMLElement} el
   * @param {{getLspSymbols:(model:any)=>Promise<any[]|null>, onReveal:(line:number)=>void}} hooks
   */
  constructor(el, hooks) {
    this.el = el;
    this.hooks = hooks;
    this.tab = null;
    this.symbols = [];
    this.collapsed = new Set();
    this.timer = null;
    this.currentKey = null;
    this.seq = 0;
    el.addEventListener('click', (e) => {
      const tw = e.target.closest('.twistie');
      const row = e.target.closest('.ol-row');
      if (!row) return;
      if (tw && row.dataset.hasKids) {
        const k = row.dataset.key;
        this.collapsed.has(k) ? this.collapsed.delete(k) : this.collapsed.add(k);
        this.render();
        return;
      }
      this.hooks.onReveal(parseInt(row.dataset.line, 10));
    });
  }

  /** 切換分頁或內容變更後呼叫 */
  setTab(tab, immediate = false) {
    if (tab !== this.tab) {
      this.tab = tab;
      this.collapsed.clear();
      immediate = true;
    }
    clearTimeout(this.timer);
    if (immediate) this.refresh();
    else this.timer = setTimeout(() => this.refresh(), 400);
  }

  async refresh() {
    const tab = this.tab;
    const seq = ++this.seq;
    if (!tab || tab.model.isDisposed()) {
      this.symbols = [];
      this.render();
      return;
    }
    let syms = null;
    try {
      syms = await this.hooks.getLspSymbols(tab.model);
    } catch {
      syms = null;
    }
    if (seq !== this.seq || tab.model.isDisposed()) return;
    if (!syms) syms = parseSymbols(tab.model.getValue(), tab.model.getLanguageId());
    this.symbols = syms;
    tab.symbols = syms;
    this.render();
    if (this.hooks.onSymbols) this.hooks.onSymbols(tab, syms);
  }

  /** 游標移動時標示目前所在的符號 */
  highlight(line) {
    const s = symbolAtLine(this.symbols, line);
    const key = s ? `${s.line}:${s.name}` : null;
    if (key === this.currentKey) return;
    this.currentKey = key;
    for (const r of this.el.querySelectorAll('.ol-row.current')) r.classList.remove('current');
    if (key) {
      const row = this.el.querySelector(`.ol-row[data-key="${CSS.escape(key)}"]`);
      if (row) {
        row.classList.add('current');
        row.scrollIntoView({ block: 'nearest' });
      }
    }
  }

  render() {
    const frag = document.createDocumentFragment();
    if (!this.tab) {
      this.el.innerHTML = '<div class="ol-empty">沒有開啟的檔案</div>';
      return;
    }
    if (!this.symbols.length) {
      this.el.innerHTML = '<div class="ol-empty">此檔案沒有可顯示的大綱</div>';
      return;
    }
    const walk = (list, depth) => {
      for (const s of list) {
        const key = `${s.line}:${s.name}`;
        const kids = s.children && s.children.length;
        const row = document.createElement('div');
        row.className = 'ol-row' + (key === this.currentKey ? ' current' : '');
        row.dataset.key = key;
        row.dataset.line = s.line;
        if (kids) row.dataset.hasKids = '1';
        row.style.paddingLeft = `${6 + depth * 12}px`;
        row.title = `${KIND_NAME[s.kind] || ''} ${s.name}${s.detail ? ' ' + s.detail : ''}（第 ${s.line} 行）`;
        const open = !this.collapsed.has(key);
        row.innerHTML =
          `<span class="twistie">${kids ? `<i class="codicon codicon-chevron-${open ? 'down' : 'right'}"></i>` : ''}</span>` +
          `<span class="icon">${iconHtml(s.kind)}</span>` +
          '<span class="label"></span><span class="detail"></span>';
        row.querySelector('.label').textContent = s.name;
        row.querySelector('.detail').textContent = s.detail || '';
        frag.appendChild(row);
        if (kids && open) walk(s.children, depth + 1);
      }
    };
    walk(this.symbols, 0);
    this.el.replaceChildren(frag);
  }
}
