// 檔案樹（延遲載入 + 大型資料夾虛擬捲動渲染）
import { badgeOf } from './languages.js';
import { gitDecoFor, onGitDecorations } from './gitDeco.js';

const ROW_H = 22;
const VIRTUAL_THRESHOLD = 120;
const OVERSCAN = 12;

/** 檔案圖示（HTML） */
export function iconFor(name, type = 'file') {
  if (type === 'dir') return '<i class="codicon codicon-folder folder-icon"></i>';
  const b = badgeOf(name);
  return b ? `<span class="badge ${b[1]}">${b[0]}</span>` : '<i class="codicon codicon-file file-icon"></i>';
}

export class FileTree {
  /**
   * @param {HTMLElement} el
   * @param {{onOpenFile:(path:string, opts:{preview:boolean})=>void, onError:(e:Error)=>void}} handlers
   */
  constructor(el, handlers) {
    this.el = el;
    this.handlers = handlers;
    this.root = null; // { path, name }
    this.expanded = new Set();
    this.children = new Map(); // dirPath -> entries
    this.selected = null;
    this.rows = []; // 目前顯示的展平列（{ entry, depth }）
    this.rafId = 0;
    onGitDecorations(() => this.scheduleRender());

    el.addEventListener('scroll', () => {
      if (this.rows.length > VIRTUAL_THRESHOLD) this.scheduleRender(true);
    });
    el.addEventListener('click', (e) => this.onClick(e));
    el.addEventListener('dblclick', (e) => this.onDblClick(e));
    el.addEventListener('keydown', (e) => this.onKey(e));
    el.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      const row = this.rowOf(e);
      if (row) this.select(row.dataset.path);
      if (this.handlers.onContextMenu) this.handlers.onContextMenu(row ? row.dataset.path : null, row ? row.dataset.type : 'dir');
    });
    // 剪下 / 貼上（選單的 ⌘X / ⌘V 會在焦點元素上觸發 cut / paste 事件）
    el.addEventListener('cut', (e) => {
      e.preventDefault();
      if (this.selected && this.handlers.onCut) this.handlers.onCut(this.selected);
    });
    el.addEventListener('paste', (e) => {
      e.preventDefault();
      if (!this.handlers.onPaste || !this.root) return;
      const cur = this.selectedEntry();
      const dir = cur ? (cur.type === 'dir' ? cur.path : cur.path.slice(0, Math.max(cur.path.lastIndexOf('/'), cur.path.lastIndexOf('\\')))) : this.root.path;
      this.handlers.onPaste(dir);
    });
  }

  selectedEntry() {
    const r = this.rows.find((x) => x.entry.path === this.selected);
    return r ? r.entry : null;
  }

  scheduleRender(viewportOnly = false) {
    if (this.rafId) return;
    this.rafId = requestAnimationFrame(() => {
      this.rafId = 0;
      if (viewportOnly) this.renderViewport();
      else this.render();
    });
  }

  async setRoot(root) {
    this.root = root;
    this.expanded = new Set([root.path]);
    this.children.clear();
    this.selected = null;
    await this.load(root.path);
    this.render();
  }

  clear() {
    this.root = null;
    this.children.clear();
    this.expanded.clear();
    this.rows = [];
    this.el.innerHTML = '';
  }

  async load(dir) {
    try {
      this.children.set(dir, await window.fvs.listDir(dir));
    } catch (e) {
      this.children.set(dir, []);
      this.handlers.onError(e);
    }
  }

  /** 重新讀取所有已展開的資料夾 */
  async refresh() {
    if (!this.root) return;
    const dirs = [...this.expanded];
    await Promise.all(dirs.map((d) => this.load(d)));
    this.render();
  }

  collapseAll() {
    if (!this.root) return;
    this.expanded = new Set([this.root.path]);
    this.render();
  }

  async toggle(dir) {
    if (this.expanded.has(dir)) {
      this.expanded.delete(dir);
    } else {
      this.expanded.add(dir);
      if (!this.children.has(dir)) await this.load(dir);
    }
    this.render();
  }

  /** 在樹上標出目前編輯中的檔案（必要時展開上層資料夾） */
  async reveal(filePath) {
    if (!this.root || !filePath.startsWith(this.root.path)) return;
    const sep = /^[A-Za-z]:\\|^\\\\/.test(this.root.path) ? '\\' : '/';
    const parts = filePath.slice(this.root.path.length).split(/[\\/]/).filter(Boolean);
    let cur = this.root.path;
    for (let i = 0; i < parts.length - 1; i++) {
      cur = cur + sep + parts[i];
      if (!this.expanded.has(cur)) {
        this.expanded.add(cur);
        if (!this.children.has(cur)) await this.load(cur);
      }
    }
    this.selected = filePath;
    this.render();
    this.scrollToIndex(this.rows.findIndex((r) => r.entry.path === filePath));
  }

  flattenDir(dir, depth) {
    const entries = this.children.get(dir) || [];
    for (const e of entries) {
      this.rows.push({ entry: e, depth });
      if (e.type === 'dir' && this.expanded.has(e.path)) this.flattenDir(e.path, depth + 1);
    }
  }

  buildRow(e, depth) {
    const row = document.createElement('div');
    row.className = 'tree-row' + (e.path === this.selected ? ' selected' : '');
    row.dataset.path = e.path;
    row.dataset.type = e.type;
    row.style.paddingLeft = `${8 + depth * 12}px`;
    row.title = e.path;

    const tw = document.createElement('span');
    tw.className = 'twistie';
    const icon = document.createElement('span');
    icon.className = 'icon';
    if (e.type === 'dir') {
      const open = this.expanded.has(e.path);
      tw.innerHTML = `<i class="codicon codicon-chevron-${open ? 'down' : 'right'}"></i>`;
      icon.innerHTML = `<i class="codicon codicon-${open ? 'folder-opened' : 'folder'} folder-icon"></i>`;
    } else {
      const b = badgeOf(e.name);
      icon.innerHTML = b
        ? `<span class="badge ${b[1]}">${b[0]}</span>`
        : '<i class="codicon codicon-file file-icon"></i>';
    }
    const label = document.createElement('span');
    label.className = 'label';
    label.textContent = e.name;
    row.append(tw, icon, label);
    const g = gitDecoFor(e.path, e.type === 'dir');
    if (g) {
      label.classList.add(`git-${g.cls}`);
      if (g.letter) {
        const gl = document.createElement('span');
        gl.className = `git-letter git-${g.cls}`;
        gl.textContent = g.letter;
        row.appendChild(gl);
      }
    }
    return row;
  }

  render() {
    this.rows = [];
    if (this.root) this.flattenDir(this.root.path, 0);
    this.renderViewport();
  }

  renderViewport() {
    const total = this.rows.length;
    const frag = document.createDocumentFragment();
    if (total <= VIRTUAL_THRESHOLD) {
      for (const { entry, depth } of this.rows) frag.appendChild(this.buildRow(entry, depth));
      this.el.replaceChildren(frag);
      return;
    }
    const scrollTop = this.el.scrollTop;
    const viewH = this.el.clientHeight || 600;
    const start = Math.max(0, Math.floor(scrollTop / ROW_H) - OVERSCAN);
    const end = Math.min(total, Math.ceil((scrollTop + viewH) / ROW_H) + OVERSCAN);

    if (start > 0) {
      const topSpacer = document.createElement('div');
      topSpacer.style.height = `${start * ROW_H}px`;
      frag.appendChild(topSpacer);
    }
    for (let i = start; i < end; i++) {
      frag.appendChild(this.buildRow(this.rows[i].entry, this.rows[i].depth));
    }
    if (end < total) {
      const bottomSpacer = document.createElement('div');
      bottomSpacer.style.height = `${(total - end) * ROW_H}px`;
      frag.appendChild(bottomSpacer);
    }
    this.el.replaceChildren(frag);
  }

  scrollToIndex(idx) {
    if (idx < 0) return;
    if (this.rows.length > VIRTUAL_THRESHOLD) {
      const y = idx * ROW_H;
      const viewH = this.el.clientHeight || 600;
      if (y < this.el.scrollTop || y + ROW_H > this.el.scrollTop + viewH) {
        this.el.scrollTop = Math.max(0, y - Math.floor(viewH / 2));
        this.renderViewport();
      }
    } else {
      const row = this.el.querySelector(`.tree-row[data-path="${CSS.escape(this.rows[idx].entry.path)}"]`);
      if (row) row.scrollIntoView({ block: 'nearest' });
    }
  }

  rowOf(evt) {
    return evt.target.closest('.tree-row');
  }

  onClick(evt) {
    const row = this.rowOf(evt);
    if (!row) return;
    this.select(row.dataset.path);
    if (row.dataset.type === 'dir') this.toggle(row.dataset.path);
    else this.handlers.onOpenFile(row.dataset.path, { preview: true });
  }

  onDblClick(evt) {
    const row = this.rowOf(evt);
    if (!row || row.dataset.type !== 'file') return;
    // 雙擊 .sln：以方案開啟
    if (/\.(sln|slnx)$/i.test(row.dataset.path) && this.handlers.onOpenSolution) this.handlers.onOpenSolution(row.dataset.path);
    else this.handlers.onOpenFile(row.dataset.path, { preview: false });
  }

  select(p) {
    this.selected = p;
    for (const r of this.el.querySelectorAll('.tree-row.selected')) r.classList.remove('selected');
    const row = this.el.querySelector(`.tree-row[data-path="${CSS.escape(p)}"]`);
    if (row) {
      row.classList.add('selected');
      row.scrollIntoView({ block: 'nearest' });
    } else {
      this.scrollToIndex(this.rows.findIndex((r) => r.entry.path === p));
    }
  }

  onKey(e) {
    if (!this.rows.length) return;
    let idx = this.rows.findIndex((r) => r.entry.path === this.selected);
    const cur = idx >= 0 ? this.rows[idx].entry : null;
    switch (e.key) {
      case 'ArrowDown':
        idx = Math.min(this.rows.length - 1, idx + 1);
        this.select(this.rows[idx].entry.path);
        break;
      case 'ArrowUp':
        idx = Math.max(0, idx - 1);
        this.select(this.rows[idx].entry.path);
        break;
      case 'ArrowRight':
        if (cur && cur.type === 'dir' && !this.expanded.has(cur.path)) this.toggle(cur.path);
        break;
      case 'ArrowLeft':
        if (cur && cur.type === 'dir' && this.expanded.has(cur.path)) this.toggle(cur.path);
        break;
      case 'Enter':
        if (!cur) return;
        if (cur.type === 'dir') this.toggle(cur.path);
        else this.handlers.onOpenFile(cur.path, { preview: false });
        break;
      case 'F2':
        if (cur && this.handlers.onRename) this.handlers.onRename(cur.path);
        break;
      case 'Delete':
        if (cur && this.handlers.onDelete) this.handlers.onDelete(cur.path);
        break;
      case 'Backspace':
        if (!(e.metaKey || e.ctrlKey) || !cur || !this.handlers.onDelete) return;
        this.handlers.onDelete(cur.path);
        break;
      default:
        return;
    }
    e.preventDefault();
  }
}
