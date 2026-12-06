// 方案總管（Visual Studio 方案檢視）：支援多方案並列顯示與大型方案虛擬捲動渲染
import { gitDecoFor, onGitDecorations } from './gitDeco.js';
import { badgeOf } from './languages.js';

const ROW_H = 22;
const VIRTUAL_THRESHOLD = 120;
const OVERSCAN = 12;

const esc = (s) => String(s).replace(/[&<>"]/g, (x) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[x]);

const PROJECT_BADGE = {
  vb: ['VB', 'b-vb'],
  csharp: ['C#', 'b-cs'],
  fsharp: ['F#', 'b-cs'],
  node: ['JS', 'b-js'],
  php: ['php', 'b-php'],
  web: ['WEB', 'b-html'],
  sql: ['SQL', 'b-sql'],
  cpp: ['C++', 'b-ts'],
  java: ['J', 'b-java'],
};
const REF_ICON = { assembly: 'library', com: 'library', project: 'project', package: 'package', framework: 'symbol-namespace' };

export class SolutionTree {
  /**
   * @param {HTMLElement} el
   * @param {{onOpenFile:(p:string, o:{preview:boolean})=>void, onEditFile:(p:string)=>void, onCloseSolution?:(n:any)=>void, onMessage:(t:string)=>void}} handlers
   */
  constructor(el, handlers) {
    this.el = el;
    this.handlers = handlers;
    this.roots = [];
    this.data = null;
    this.expanded = new Set();
    this.selected = null;
    this.rows = []; // 展平列：[{ node, depth }]
    this.byKey = new Map();
    this.startup = null; // string | Set<string> | null
    this.rafId = 0;
    onGitDecorations(() => this.roots.length && this.scheduleRender());

    el.addEventListener('scroll', () => {
      if (this.rows.length > VIRTUAL_THRESHOLD) this.scheduleRender(true);
    });
    el.addEventListener('click', (e) => this.onClick(e));
    el.addEventListener('dblclick', (e) => this.onDblClick(e));
    el.addEventListener('keydown', (e) => this.onKey(e));
    el.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      const n = this.nodeOf(e) || this.data;
      if (!n) return;
      this.select(n);
      if (this.handlers.onContextMenu) this.handlers.onContextMenu(n);
    });
    el.addEventListener('cut', (e) => {
      e.preventDefault();
      const n = this.selectedNode();
      if (n && n.path && (n.t === 'file' || n.t === 'folder') && this.handlers.onCut) this.handlers.onCut(n);
    });
    el.addEventListener('paste', (e) => {
      e.preventDefault();
      const n = this.selectedNode();
      if (n && this.handlers.onPaste) this.handlers.onPaste(n);
    });
  }

  selectedNode() {
    return this.selected ? this.byKey.get(this.selected) || null : null;
  }

  scheduleRender(viewportOnly = false) {
    if (this.rafId) return;
    this.rafId = requestAnimationFrame(() => {
      this.rafId = 0;
      if (viewportOnly) this.renderViewport();
      else this.render();
    });
  }

  isStartupPath(p) {
    if (!this.startup || !p) return false;
    return this.startup instanceof Set ? this.startup.has(p) : this.startup === p;
  }

  expandDefault(sol) {
    this.expanded.add(sol.key);
    const walk = (list) => {
      for (const n of list || []) {
        if (n.t === 'sfolder') {
          this.expanded.add(n.key);
          walk(n.children);
        } else if (n.t === 'project' && sol.projectCount <= 3) {
          this.expanded.add(n.key);
          for (const c of n.children || []) if (c.t === 'srcroot' && /main\/java|main\/kotlin/.test(c.name)) this.expanded.add(c.key);
          walk((n.children || []).filter((c) => c.t === 'project'));
        }
      }
    };
    walk(sol.children);
  }

  /** 載入單一或多個方案資料；keepState=true 時保留已開啟方案的展開狀態 */
  setData(solOrList, keepState = false) {
    const roots = Array.isArray(solOrList) ? solOrList.filter(Boolean) : solOrList ? [solOrList] : [];
    const prevRootKeys = new Set(this.roots.map((r) => r.key));
    this.roots = roots;
    this.data = roots[0] || null;
    this.byKey.clear();

    const assign = (node, parentKey, parent, isRoot = false) => {
      node.key = isRoot ? `/${node.t}:${node.path || node.name}` : `${parentKey}/${node.t}:${node.name}`;
      node.parent = parent;
      this.byKey.set(node.key, node);
      for (const c of node.children || []) assign(c, node.key, node, false);
    };
    for (const root of roots) assign(root, '', null, true);

    if (!keepState) {
      this.expanded = new Set();
      for (const root of roots) this.expandDefault(root);
    } else {
      for (const root of roots) {
        if (!prevRootKeys.has(root.key)) this.expandDefault(root);
      }
    }
    if (this.selected && !this.byKey.has(this.selected)) this.selected = null;
    this.render();
  }

  clear() {
    this.roots = [];
    this.data = null;
    this.byKey.clear();
    this.expanded.clear();
    this.selected = null;
    this.rows = [];
    this.el.innerHTML = '';
  }

  collapseAll() {
    if (!this.roots.length) return;
    this.expanded = this.roots.length === 1 ? new Set([this.roots[0].key]) : new Set();
    this.render();
  }

  flattenNode(n, depth) {
    this.rows.push({ node: n, depth });
    if (this.expanded.has(n.key) && n.children) {
      for (const c of n.children) this.flattenNode(c, depth + 1);
    }
  }

  render() {
    this.rows = [];
    for (const root of this.roots) this.flattenNode(root, 0);
    this.renderViewport();
  }

  renderViewport() {
    const total = this.rows.length;
    if (!total) {
      this.el.replaceChildren();
      return;
    }
    const frag = document.createDocumentFragment();
    if (total <= VIRTUAL_THRESHOLD) {
      for (const { node, depth } of this.rows) frag.appendChild(this.buildRow(node, depth));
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
      frag.appendChild(this.buildRow(this.rows[i].node, this.rows[i].depth));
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
      const row = this.el.querySelector(`.sln-row[data-key="${CSS.escape(this.rows[idx].node.key)}"]`);
      if (row) row.scrollIntoView({ block: 'nearest' });
    }
  }

  hasKids(n) {
    return (n.children && n.children.length > 0) || ['project', 'sfolder', 'refs', 'refgroup', 'solution', 'workspace', 'srcroot', 'package', 'scripts'].includes(n.t) || (n.t === 'folder' && !n.shallow);
  }

  buildRow(n, depth) {
    const row = document.createElement('div');
    const open = this.expanded.has(n.key);
    row.className =
      'tree-row sln-row' +
      (n.key === this.selected ? ' selected' : '') +
      (n.notInProject ? ' not-in-project' : '') +
      (n.missing ? ' missing' : '') +
      (n.t === 'project' && this.isStartupPath(n.path) ? ' startup' : '');
    row.dataset.key = n.key;
    row.style.paddingLeft = `${8 + depth * 12}px`;
    const kids = this.hasKids(n) && (n.children.length > 0 || (n.t !== 'file' && !n.missing));
    let icon = '';
    let label = esc(n.name);
    let detail = '';
    let actions = '';
    let title = n.path || n.name;

    switch (n.t) {
      case 'solution':
        icon = '<span class="badge b-sln">SLN</span>';
        label = n.projectOnly ? `專案 '${esc(n.name)}'` : `方案 '${esc(n.name)}'（${n.projectCount} 個專案）`;
        actions =
          `<button class="icon-btn" data-act="edit" title="編輯${n.projectOnly ? '專案' : '方案'}檔"><i class="codicon codicon-go-to-file"></i></button>` +
          `<button class="icon-btn" data-act="close" title="關閉方案"><i class="codicon codicon-close"></i></button>`;
        break;
      case 'workspace':
        icon = '<i class="codicon codicon-root-folder ws-icon"></i>';
        label = `資料夾 '${esc(n.name)}'（${n.projectCount} 個專案）`;
        break;
      case 'srcroot':
        icon = `<i class="codicon codicon-${n.resource ? 'folder-library' : 'root-folder'} srcroot-icon"></i>`;
        title = n.path;
        break;
      case 'package':
        icon = '<i class="codicon codicon-symbol-package sym-symbol-package"></i>';
        title = `${n.name}\n${n.path}`;
        break;
      case 'scripts':
        icon = '<i class="codicon codicon-terminal refs-icon"></i>';
        title = '雙擊指令碼即可執行';
        break;
      case 'script':
        icon = '<i class="codicon codicon-play refs-icon"></i>';
        detail = n.detail || '';
        title = `${n.name}: ${n.detail || ''}\n雙擊執行`;
        break;
      case 'sfolder':
        icon = `<i class="codicon codicon-${open ? 'folder-opened' : 'folder'} sfolder-icon"></i>`;
        title = '方案資料夾';
        break;
      case 'project': {
        const b = PROJECT_BADGE[n.lang] || ['PRJ', 'b-sln'];
        icon = n.missing ? '<i class="codicon codicon-warning warn-icon"></i>' : `<span class="badge ${b[1]}">${b[0]}</span>`;
        if (n.missing) label += '（無法使用）';
        detail = [n.framework, n.outputType].filter(Boolean).join(' · ');
        if (n.error) title = `${n.path || ''}\n${n.error}`;
        if (!n.missing && !n.website && n.path) actions = `<button class="icon-btn" data-act="edit" title="編輯 ${esc(n.path.split(/[\\/]/).pop())}"><i class="codicon codicon-go-to-file"></i></button>`;
        break;
      }
      case 'refs':
        icon = '<i class="codicon codicon-references refs-icon"></i>';
        title = n.name;
        break;
      case 'refgroup':
        icon = '<i class="codicon codicon-folder-library refs-icon"></i>';
        title = n.name;
        break;
      case 'ref':
        icon = n.missing ? '<i class="codicon codicon-warning warn-icon"></i>' : `<i class="codicon codicon-${REF_ICON[n.kind] || 'library'} refs-icon"></i>`;
        detail = n.detail || '';
        title = `${n.name}${n.detail ? '\n' + n.detail : ''}`;
        break;
      case 'folder':
        icon = n.special
          ? '<i class="codicon codicon-settings-gear special-icon"></i>'
          : `<i class="codicon codicon-${open && kids ? 'folder-opened' : 'folder'} folder-icon"></i>`;
        break;
      case 'file': {
        const b = badgeOf(n.name);
        icon = n.missing
          ? '<i class="codicon codicon-warning warn-icon"></i>'
          : b
            ? `<span class="badge ${b[1]}">${b[0]}</span>`
            : '<i class="codicon codicon-file file-icon"></i>';
        if (n.linked) label += ' <i class="codicon codicon-file-symlink-file link-icon" title="連結的檔案"></i>';
        if (n.missing) title = `${n.path}\n找不到檔案`;
        else if (n.notInProject) title = `${n.path}\n不在專案中`;
        break;
      }
    }

    row.title = title;
    const g = (n.t === 'file' || n.t === 'folder' || n.t === 'project' || n.t === 'srcroot') && !n.missing ? gitDecoFor(n.t === 'project' ? n.dir : n.path, n.t !== 'file') : null;
    row.innerHTML =
      `<span class="twistie">${kids ? `<i class="codicon codicon-chevron-${open ? 'down' : 'right'}"></i>` : ''}</span>` +
      `<span class="icon">${icon}</span>` +
      `<span class="label${g ? ` git-${g.cls}` : ''}">${label}</span>` +
      (detail ? `<span class="detail">${esc(detail)}</span>` : '') +
      (actions ? `<span class="row-actions">${actions}</span>` : '') +
      (g && g.letter ? `<span class="git-letter git-${g.cls}">${esc(g.letter)}</span>` : '');
    return row;
  }

  nodeOf(evt) {
    const row = evt.target.closest('.sln-row');
    return row ? this.byKey.get(row.dataset.key) : null;
  }

  toggle(n) {
    if (!n) return;
    this.expanded.has(n.key) ? this.expanded.delete(n.key) : this.expanded.add(n.key);
    this.render();
  }

  select(n) {
    this.selected = n ? n.key : null;
    for (const r of this.el.querySelectorAll('.sln-row.selected')) r.classList.remove('selected');
    if (!n) return;
    const row = this.el.querySelector(`.sln-row[data-key="${CSS.escape(n.key)}"]`);
    if (row) {
      row.classList.add('selected');
      row.scrollIntoView({ block: 'nearest' });
    } else {
      this.scrollToIndex(this.rows.findIndex((r) => r.node.key === n.key));
    }
  }

  onClick(e) {
    const n = this.nodeOf(e);
    if (!n) return;
    const act = e.target.closest('button[data-act]');
    if (act) {
      e.stopPropagation();
      if (act.dataset.act === 'edit') this.handlers.onEditFile(n.path);
      else if (act.dataset.act === 'close' && this.handlers.onCloseSolution) this.handlers.onCloseSolution(n);
      return;
    }
    this.select(n);
    if (n.t === 'file') {
      if (n.missing) this.handlers.onMessage(`找不到檔案：${n.path}`);
      else this.handlers.onOpenFile(n.path, { preview: true });
      if (e.target.closest('.twistie') && n.children.length) this.toggle(n);
      return;
    }
    if (n.t === 'project' && n.error && n.missing) this.handlers.onMessage(n.error);
    this.toggle(n);
  }

  onDblClick(e) {
    const n = this.nodeOf(e);
    if (n && n.t === 'file' && !n.missing) this.handlers.onOpenFile(n.path, { preview: false });
    if (n && n.t === 'script' && this.handlers.onRunScript) this.handlers.onRunScript(n);
  }

  /** 標出目前編輯中的檔案，必要時展開上層 */
  reveal(filePath) {
    if (!this.roots.length) return;
    const norm = (p) => (p || '').toLowerCase();
    let found = null;
    const dfs = (n) => {
      if (found) return;
      if (n.t === 'file' && norm(n.path) === norm(filePath)) {
        found = n;
        return;
      }
      for (const c of n.children || []) dfs(c);
    };
    for (const root of this.roots) dfs(root);
    if (!found) return;
    let p = found.parent;
    let changed = false;
    while (p) {
      if (!this.expanded.has(p.key)) {
        this.expanded.add(p.key);
        changed = true;
      }
      p = p.parent;
    }
    this.selected = found.key;
    if (changed) this.render();
    this.select(found);
  }

  onKey(e) {
    if (!this.rows.length) return;
    let idx = this.rows.findIndex((r) => r.node.key === this.selected);
    const cur = idx >= 0 ? this.rows[idx].node : null;
    switch (e.key) {
      case 'ArrowDown':
        this.select(this.rows[Math.min(this.rows.length - 1, idx + 1)].node);
        break;
      case 'ArrowUp':
        this.select(this.rows[Math.max(0, idx - 1)].node);
        break;
      case 'ArrowRight':
        if (cur && !this.expanded.has(cur.key) && this.hasKids(cur)) this.toggle(cur);
        break;
      case 'ArrowLeft':
        if (cur && this.expanded.has(cur.key)) this.toggle(cur);
        else if (cur && cur.parent) this.select(cur.parent);
        break;
      case 'Enter':
        if (!cur) return;
        if (cur.t === 'file' && !cur.missing) this.handlers.onOpenFile(cur.path, { preview: false });
        else this.toggle(cur);
        break;
      case 'F2':
        if (cur && this.handlers.onRename) this.handlers.onRename(cur);
        break;
      case 'Delete':
        if (cur && this.handlers.onDelete) this.handlers.onDelete(cur);
        break;
      case 'Backspace':
        if (!(e.metaKey || e.ctrlKey) || !cur || !this.handlers.onDelete) return;
        this.handlers.onDelete(cur);
        break;
      default:
        return;
    }
    e.preventDefault();
  }
}
