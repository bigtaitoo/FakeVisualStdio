// 快速開檔（⌘P / Ctrl+P）
//   輸入檔名片段     → 模糊比對資料夾內的檔案，可加「:行號」直接跳行（例如 Form1.vb:120）
//   以 : 開頭        → 跳到目前檔案的某一行
//   以 @ 開頭        → 跳到目前檔案的符號（類別、方法…）
import { badgeOf } from './languages.js';
import { flattenSymbols } from '../shared/symbols.mjs';
import { iconHtml, KIND_NAME } from './outline.js';

const MAX_ITEMS = 60;

/** 模糊比對：回傳 { score, pos[] } 或 null；字元需依序出現 */
export function fuzzyMatch(query, target) {
  if (!query) return { score: 0, pos: [] };
  const q = query.toLowerCase();
  const t = target.toLowerCase();
  const pos = [];
  let score = 0;
  let ti = 0;
  let prev = -2;
  for (let qi = 0; qi < q.length; qi++) {
    const ch = q[qi];
    let found = -1;
    // 優先找「字首」位置（/ . _ - 之後或大寫字母）
    for (let j = ti; j < t.length; j++) {
      if (t[j] !== ch) continue;
      if (found < 0) found = j;
      const isStart = j === 0 || '/\\._- '.includes(target[j - 1]) || (target[j] !== t[j] && target[j - 1] === t[j - 1]);
      if (j === prev + 1 || isStart) {
        found = j;
        break;
      }
    }
    if (found < 0) return null;
    const isStart = found === 0 || '/\\._- '.includes(target[found - 1]) || (target[found] !== t[found] && target[found - 1] === t[found - 1]);
    score += 1;
    if (found === prev + 1) score += 5;
    if (isStart) score += 3;
    pos.push(found);
    prev = found;
    ti = found + 1;
  }
  score -= target.length * 0.02;
  return { score, pos };
}

/** 對「相對路徑」比對：檔名比中加分 */
function matchPath(query, rel) {
  const slash = Math.max(rel.lastIndexOf('/'), rel.lastIndexOf('\\'));
  const base = rel.slice(slash + 1);
  const mb = fuzzyMatch(query, base);
  if (mb) return { score: mb.score + 20, pos: mb.pos.map((p) => p + slash + 1) };
  return fuzzyMatch(query, rel);
}

function highlight(text, pos, offset = 0) {
  const set = new Set(pos.map((p) => p - offset));
  let html = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i].replace(/[&<>"]/g, (x) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[x]);
    html += set.has(i) ? `<b>${c}</b>` : c;
  }
  return html;
}

export class QuickOpen {
  /**
   * @param {{getRoot:()=>any, getRecent:()=>string[], getActive:()=>any, openFile:(p:string, line?:number, col?:number)=>void,
   *          gotoLine:(line:number, col?:number)=>void, getSymbols:()=>any[], sep:()=>string}} hooks
   */
  constructor(hooks) {
    this.hooks = hooks;
    this.el = document.getElementById('quickopen');
    this.input = this.el.querySelector('input');
    this.list = this.el.querySelector('.qo-list');
    this.items = [];
    this.index = 0;
    this.files = null;
    this.filesRoot = null;
    this.filesAt = 0;
    this.loading = null;

    this.input.addEventListener('input', () => this.update());
    this.input.addEventListener('keydown', (e) => this.onKey(e));
    this.input.addEventListener('blur', () =>
      setTimeout(() => {
        if (document.activeElement !== this.input) this.hide();
      }, 150)
    );
    this.list.addEventListener('mousedown', (e) => {
      const row = e.target.closest('.qo-item');
      if (!row) return;
      e.preventDefault();
      this.index = parseInt(row.dataset.i, 10);
      this.accept();
    });
  }

  invalidate() {
    this.files = null;
  }

  async loadFiles() {
    const root = this.hooks.getRoot();
    if (!root) return [];
    const fresh = this.files && this.filesRoot === root.path && Date.now() - this.filesAt < 30000;
    if (fresh) return this.files;
    if (!this.loading) {
      this.loading = window.fvs
        .listFiles(root.path)
        .then((r) => {
          this.files = r.files;
          this.filesRoot = root.path;
          this.filesAt = Date.now();
          return r.files;
        })
        .catch(() => [])
        .finally(() => (this.loading = null));
    }
    return this.loading;
  }

  show(prefix = '') {
    this.el.classList.remove('hidden');
    this.input.value = prefix;
    this.input.focus();
    this.update();
    if (!prefix) this.loadFiles().then(() => this.isOpen() && this.update());
  }

  isOpen() {
    return !this.el.classList.contains('hidden');
  }

  hide() {
    this.el.classList.add('hidden');
  }

  async update() {
    const v = this.input.value;
    let items = [];
    if (v.startsWith(':')) items = this.lineItems(v.slice(1));
    else if (v.startsWith('@')) items = this.symbolItems(v.slice(1).trim());
    else items = await this.fileItems(v.trim());
    if (this.input.value !== v) return; // 期間又輸入了其他字
    this.items = items;
    this.index = 0;
    this.render();
  }

  lineItems(text) {
    const active = this.hooks.getActive();
    if (!active) return [{ html: '請先開啟檔案', disabled: true }];
    const total = active.model.getLineCount();
    const m = text.trim().match(/^(\d+)(?:[:,](\d+))?$/);
    if (!m) return [{ html: `輸入要前往的行號（1～${total}），可加「:欄」`, disabled: true }];
    const line = Math.min(total, Math.max(1, parseInt(m[1], 10)));
    const col = m[2] ? parseInt(m[2], 10) : 1;
    return [{ html: `前往第 ${line} 行${m[2] ? `，第 ${col} 欄` : ''}`, run: () => this.hooks.gotoLine(line, col) }];
  }

  symbolItems(q) {
    const active = this.hooks.getActive();
    if (!active) return [{ html: '請先開啟檔案', disabled: true }];
    const syms = flattenSymbols(this.hooks.getSymbols() || []);
    if (!syms.length) return [{ html: '此檔案沒有符號', disabled: true }];
    const scored = [];
    for (const s of syms) {
      const m = fuzzyMatch(q, s.name);
      if (m) scored.push({ s, m });
    }
    if (q) scored.sort((a, b) => b.m.score - a.m.score);
    return scored.slice(0, MAX_ITEMS * 2).map(({ s, m }) => ({
      icon: iconHtml(s.kind),
      html: highlight(s.name, m.pos),
      desc: `${s.container ? s.container + ' · ' : ''}${KIND_NAME[s.kind] || ''} · 第 ${s.line} 行`,
      run: () => this.hooks.gotoLine(s.line, 1),
    }));
  }

  async fileItems(q) {
    const root = this.hooks.getRoot();
    if (!root) return [{ html: '請先開啟資料夾', disabled: true }];
    // 「檔名:行號」
    let line = null;
    let col = null;
    const lm = q.match(/^(.*?)[:(](\d+)(?:[:,](\d+))?\)?$/);
    if (lm && lm[1]) {
      q = lm[1];
      line = parseInt(lm[2], 10);
      col = lm[3] ? parseInt(lm[3], 10) : null;
    }
    const sep = this.hooks.sep();
    const toFull = (rel) => root.path + sep + rel.split('/').join(sep);
    if (!q) {
      const recent = this.hooks.getRecent().slice(0, 20);
      if (!recent.length) return [{ html: '輸入檔名搜尋（例如 form1 或 Form1.vb:120）', disabled: true }];
      return recent.map((p) => {
        const rel = p.startsWith(root.path) ? p.slice(root.path.length + 1).split(sep).join('/') : p;
        return this.fileItem(rel, [], () => this.hooks.openFile(p, line, col), '最近開啟');
      });
    }
    const files = this.files && this.filesRoot === root.path ? this.files : await this.loadFiles();
    const query = q.replace(/\s+/g, '');
    const scored = [];
    for (const rel of files) {
      const m = matchPath(query, rel);
      if (m) scored.push({ rel, m });
    }
    scored.sort((a, b) => b.m.score - a.m.score || a.rel.length - b.rel.length);
    if (!scored.length) return [{ html: '找不到符合的檔案', disabled: true }];
    return scored.slice(0, MAX_ITEMS).map(({ rel, m }) => this.fileItem(rel, m.pos, () => this.hooks.openFile(toFull(rel), line, col)));
  }

  fileItem(rel, pos, run, note) {
    const slash = rel.lastIndexOf('/');
    const name = rel.slice(slash + 1);
    const dir = slash >= 0 ? rel.slice(0, slash) : '';
    const b = badgeOf(name);
    return {
      icon: b ? `<span class="badge ${b[1]}">${b[0]}</span>` : '<i class="codicon codicon-file file-icon"></i>',
      html: highlight(name, pos, slash + 1),
      desc: (note ? note + ' · ' : '') + dir,
      run,
    };
  }

  render() {
    const frag = document.createDocumentFragment();
    this.items.forEach((it, i) => {
      const d = document.createElement('div');
      d.className = 'qo-item' + (i === this.index && !it.disabled ? ' active' : '') + (it.disabled ? ' disabled' : '');
      d.dataset.i = i;
      d.innerHTML = `<span class="qo-icon">${it.icon || ''}</span><span class="qo-label">${it.html}</span><span class="qo-desc"></span>`;
      d.querySelector('.qo-desc').textContent = it.desc || '';
      frag.appendChild(d);
    });
    this.list.replaceChildren(frag);
    const act = this.list.querySelector('.qo-item.active');
    if (act) act.scrollIntoView({ block: 'nearest' });
  }

  onKey(e) {
    const n = this.items.length;
    switch (e.key) {
      case 'ArrowDown':
        this.index = (this.index + 1) % Math.max(1, n);
        break;
      case 'ArrowUp':
        this.index = (this.index - 1 + n) % Math.max(1, n);
        break;
      case 'PageDown':
        this.index = Math.min(n - 1, this.index + 10);
        break;
      case 'PageUp':
        this.index = Math.max(0, this.index - 10);
        break;
      case 'Enter':
        this.accept();
        break;
      case 'Escape':
        this.hide();
        this.hooks.onClose && this.hooks.onClose();
        break;
      default:
        return;
    }
    e.preventDefault();
    if (e.key !== 'Enter' && e.key !== 'Escape') this.render();
  }

  accept() {
    const it = this.items[this.index];
    if (!it || it.disabled || !it.run) return;
    this.hide();
    it.run();
  }
}
