// 下方面板：問題（錯誤清單）、輸出（建置）、終端機
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import { badgeOf } from './languages.js';

const fvs = window.fvs;
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (x) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[x]);
const basename = (p) => p.split(/[\\/]/).pop();

const THEMES = {
  dark: { background: '#1e1e1e', foreground: '#cccccc', cursor: '#aeafad', selectionBackground: '#264f78' },
  light: { background: '#ffffff', foreground: '#333333', cursor: '#333333', selectionBackground: '#add6ff', black: '#000000', brightBlack: '#666666', yellow: '#949800', brightYellow: '#b5ba00' },
};
const FONT = "Menlo, Consolas, 'Courier New', 'PingFang TC', 'Microsoft JhengHei', monospace";

export class Panel {
  /**
   * @param {{openAt:(p:string,line:number,col:number)=>void, onProblems:(all:any[])=>void, getCwd:()=>string|null, setMessage:(t:string)=>void}} hooks
   */
  constructor(hooks) {
    this.hooks = hooks;
    this.el = $('panel');
    this.view = 'problems';
    this.theme = 'dark';
    this.problems = new Map(); // 來源 → 問題清單
    this.terms = new Map(); // id → { term, fit, el, title, exited }
    this.activeTerm = null;
    this.tasks = new Map(); // runId → { resolve }
    this.runSeq = 0;
    this.collapsed = new Set();

    // 輸出（唯讀終端機）
    this.output = new Terminal({ fontFamily: FONT, fontSize: 12.5, convertEol: false, disableStdin: true, scrollback: 20000, theme: THEMES.dark, cursorStyle: 'bar', cursorInactiveStyle: 'none' });
    this.outputFit = new FitAddon();
    this.output.loadAddon(this.outputFit);
    this.output.open($('panel-output'));

    for (const b of this.el.querySelectorAll('.panel-tab')) b.addEventListener('click', () => this.show(b.dataset.view));
    $('panel-close').addEventListener('click', () => this.hide());
    $('panel-new-term').addEventListener('click', () => this.newTerminal({ cwd: this.hooks.getCwd() }));
    $('panel-kill-term').addEventListener('click', () => this.activeTerm && this.closeTerminal(this.activeTerm));
    $('panel-clear').addEventListener('click', () => {
      if (this.view === 'output') this.output.clear();
      else if (this.view === 'terminal' && this.activeTerm) this.terms.get(this.activeTerm).term.clear();
      else if (this.view === 'debug') $('debug-console-out').replaceChildren();
      else if (this.view === 'problems') this.clearProblems();
    });
    $('panel-term-select').addEventListener('change', (e) => this.selectTerminal(e.target.value));
    $('problems-list').addEventListener('click', (e) => this.onProblemClick(e));

    fvs.on('term:data', ({ id, data }) => {
      const t = this.terms.get(id);
      if (t) t.term.write(data);
    });
    fvs.on('term:exit', ({ id, code, problems, cmd }) => {
      const t = this.terms.get(id);
      if (!t) return;
      t.exited = true;
      if (cmd) {
        t.term.write(`\r\n\x1b[90m[程序已結束，代碼 ${code}]\x1b[0m\r\n`);
        this.renderTermSelect();
      } else this.closeTerminal(id, true);
      if (problems) this.setProblems(`run:${id}`, problems);
    });
    fvs.on('task:data', ({ id, data }) => {
      if (this.tasks.has(id)) this.output.write(data);
    });
    fvs.on('task:exit', ({ id, code, ms, problems, hint }) => {
      const t = this.tasks.get(id);
      if (!t) return;
      this.tasks.delete(id);
      if (hint) this.output.write(`\r\n\x1b[33m${hint}\x1b[0m\r\n`);
      const errs = problems.filter((p) => p.severity === 'error').length;
      const warns = problems.length - errs;
      const sec = (ms / 1000).toFixed(1);
      this.output.write(
        code === 0
          ? `\r\n\x1b[32m✓ 完成（${sec} 秒）${warns ? `，${warns} 個警告` : ''}\x1b[0m\r\n`
          : `\r\n\x1b[31m✗ 失敗（代碼 ${code}，${sec} 秒）${errs ? `，${errs} 個錯誤` : ''}${warns ? `，${warns} 個警告` : ''}\x1b[0m\r\n`
      );
      this.setProblems('build', problems);
      t.resolve({ code, problems, errors: errs, warnings: warns });
      this.renderRunning();
    });

    // 面板大小變動時調整終端機（只在尺寸真的改變時，且延遲執行，避免與 xterm 互相觸發）
    let lastSize = '';
    let fitTimer = null;
    new ResizeObserver((entries) => {
      const r = entries[0].contentRect;
      const size = `${Math.round(r.width)}x${Math.round(r.height)}`;
      if (size === lastSize) return;
      lastSize = size;
      clearTimeout(fitTimer);
      fitTimer = setTimeout(() => this.fitActive(), 60);
    }).observe($('panel-body'));
    this.setupSplitter();
  }

  // ------------------------------------------------------------ 顯示

  isOpen() {
    return !this.el.classList.contains('hidden');
  }

  show(view = this.view, { autoCreate = true } = {}) {
    this.view = view;
    this.el.classList.remove('hidden');
    $('panel-splitter').classList.remove('hidden');
    for (const b of this.el.querySelectorAll('.panel-tab')) b.classList.toggle('active', b.dataset.view === view);
    $('panel-problems').classList.toggle('hidden', view !== 'problems');
    $('panel-output').classList.toggle('hidden', view !== 'output');
    $('panel-terminals').classList.toggle('hidden', view !== 'terminal');
    $('panel-debug').classList.toggle('hidden', view !== 'debug');
    if (view === 'debug') setTimeout(() => $('debug-console-input').focus(), 0);
    for (const id of ['panel-term-select', 'panel-new-term', 'panel-kill-term']) $(id).classList.toggle('hidden', view !== 'terminal');
    if (view === 'terminal' && autoCreate && !this.terms.size && !this.creating) this.newTerminal({ cwd: this.hooks.getCwd() });
    requestAnimationFrame(() => {
      this.fitActive();
      if (view === 'terminal' && this.activeTerm) this.terms.get(this.activeTerm).term.focus();
    });
  }

  hide() {
    this.el.classList.add('hidden');
    $('panel-splitter').classList.add('hidden');
  }

  toggle(view) {
    if (this.isOpen() && (!view || view === this.view)) this.hide();
    else this.show(view || this.view);
  }

  setTheme(theme) {
    this.theme = theme === 'light' ? 'light' : 'dark';
    const th = THEMES[this.theme];
    this.output.options.theme = th;
    for (const t of this.terms.values()) t.term.options.theme = th;
  }

  fitActive() {
    if (!this.isOpen()) return;
    try {
      const fitIfChanged = (term, fit) => {
        const d = fit.proposeDimensions();
        if (!d || !d.cols || !d.rows || isNaN(d.cols)) return false;
        if (d.cols === term.cols && d.rows === term.rows) return false;
        term.resize(d.cols, d.rows);
        return true;
      };
      if (this.view === 'output') fitIfChanged(this.output, this.outputFit);
      if (this.view === 'terminal' && this.activeTerm) {
        const t = this.terms.get(this.activeTerm);
        if (fitIfChanged(t.term, t.fit)) fvs.termResize(this.activeTerm, t.term.cols, t.term.rows);
      }
    } catch {
      /* 面板隱藏時無法計算 */
    }
  }

  setupSplitter() {
    const sp = $('panel-splitter');
    sp.addEventListener('mousedown', (e) => {
      e.preventDefault();
      const startY = e.clientY;
      const startH = this.el.offsetHeight;
      const move = (ev) => (this.el.style.height = `${Math.max(100, Math.min(window.innerHeight - 160, startH - (ev.clientY - startY)))}px`);
      const up = () => {
        document.removeEventListener('mousemove', move);
        document.removeEventListener('mouseup', up);
        this.fitActive();
      };
      document.addEventListener('mousemove', move);
      document.addEventListener('mouseup', up);
    });
  }

  // ------------------------------------------------------------ 建置工作（輸出）

  /** 在「輸出」執行；完成時回傳 { code, problems, errors, warnings } */
  runTask(task) {
    const runId = `r${++this.runSeq}`;
    this.output.clear();
    this.output.reset();
    this.output.write(`\x1b[36m> ${task.label}\x1b[0m\r\n\x1b[90m${task.cmd}\r\n（${task.cwd}）\x1b[0m\r\n\r\n`);
    if (task.note) this.output.write(`\x1b[33m${task.note}\x1b[0m\r\n\r\n`);
    this.show('output');
    return new Promise((resolve) => {
      this.tasks.set(runId, { resolve, task });
      this.renderRunning();
      fvs.runTask({ ...task, runId }).catch((e) => {
        this.tasks.delete(runId);
        this.output.write(`\r\n\x1b[31m${e.message}\x1b[0m\r\n`);
        resolve({ code: -1, problems: [], errors: 1, warnings: 0 });
      });
    });
  }

  runningCount() {
    return this.tasks.size + [...this.terms.values()].filter((t) => t.cmd && !t.exited).length;
  }

  renderRunning() {
    this.hooks.onRunning && this.hooks.onRunning(this.runningCount());
  }

  /** 停止所有執行中的工作與執行程式的終端機 */
  stopAll() {
    for (const id of this.tasks.keys()) fvs.stopTask(id);
    for (const [id, t] of this.terms) if (t.cmd && !t.exited) fvs.termKill(id).then(() => this.closeTerminal(id, true));
  }

  // ------------------------------------------------------------ 終端機

  async newTerminal({ cwd, cmd, title, matchProblems } = {}) {
    this.creating = (this.creating || 0) + 1;
    const el = document.createElement('div');
    el.className = 'term-host';
    $('panel-terminals').appendChild(el);
    const term = new Terminal({ fontFamily: FONT, fontSize: 12.5, cursorBlink: true, scrollback: 10000, theme: THEMES[this.theme], allowProposedApi: false });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(el);
    this.view = 'terminal';
    this.show('terminal', { autoCreate: false });
    try {
      const d = fit.proposeDimensions();
      if (d && d.cols && d.rows) term.resize(d.cols, d.rows);
    } catch {
      /* 尚未顯示 */
    }
    let r;
    try {
      r = await fvs.termCreate({ cwd, cmd, title, cols: term.cols || 100, rows: term.rows || 30, matchProblems });
    } catch (e) {
      el.remove();
      term.dispose();
      this.hooks.setMessage?.(`無法開啟終端機：${e.message || e}`);
      return null;
    } finally {
      this.creating--;
    }
    const entry = { term, fit, el, title: title || r.title, cmd, exited: false };
    this.terms.set(r.id, entry);
    term.onData((d) => {
      if (!entry.exited) fvs.termWrite(r.id, d);
    });
    if (!r.pty && !this.warnedPty) {
      this.warnedPty = true;
      term.write('\x1b[33m（沒有 node-pty：終端機以簡易模式執行，互動程式與色彩有限。請在專案資料夾執行 npm install 安裝 node-pty。）\x1b[0m\r\n');
    }
    this.selectTerminal(r.id);
    this.renderRunning();
    return r.id;
  }

  selectTerminal(id) {
    if (!this.terms.has(id)) return;
    this.activeTerm = id;
    for (const [tid, t] of this.terms) t.el.classList.toggle('hidden', tid !== id);
    this.renderTermSelect();
    requestAnimationFrame(() => {
      this.fitActive();
      this.terms.get(id).term.focus();
    });
  }

  renderTermSelect() {
    const sel = $('panel-term-select');
    let i = 0;
    sel.innerHTML = [...this.terms.entries()]
      .map(([id, t]) => `<option value="${id}">${++i}: ${esc(t.title)}${t.exited ? '（已結束）' : ''}</option>`)
      .join('');
    if (this.activeTerm) sel.value = this.activeTerm;
  }

  closeTerminal(id, already = false) {
    const t = this.terms.get(id);
    if (!t) return;
    if (!already) fvs.termKill(id);
    t.term.dispose();
    t.el.remove();
    this.terms.delete(id);
    if (this.activeTerm === id) {
      const next = [...this.terms.keys()].pop();
      this.activeTerm = null;
      if (next) this.selectTerminal(next);
    }
    this.renderTermSelect();
    this.renderRunning();
  }

  // ------------------------------------------------------------ 問題

  setProblems(source, list) {
    // 新的執行取代同一類來源的舊結果
    if (source.startsWith('run:')) for (const k of [...this.problems.keys()]) if (k.startsWith('run:')) this.problems.delete(k);
    if (list && list.length) this.problems.set(source, list);
    else this.problems.delete(source);
    this.renderProblems();
  }

  clearProblems() {
    this.problems.clear();
    this.renderProblems();
  }

  all() {
    return [...this.problems.values()].flat();
  }

  renderProblems() {
    const all = this.all();
    const errs = all.filter((p) => p.severity === 'error').length;
    const warns = all.length - errs;
    $('problems-count').textContent = all.length ? String(all.length) : '';
    const byFile = new Map();
    for (const p of all) {
      const k = p.file || '';
      if (!byFile.has(k)) byFile.set(k, []);
      byFile.get(k).push(p);
    }
    const html = [];
    if (!all.length) html.push('<div class="pr-empty">沒有偵測到問題。建置或執行後，錯誤與警告會列在這裡。</div>');
    for (const [file, list] of byFile) {
      list.sort((a, b) => (a.severity === b.severity ? a.line - b.line : a.severity === 'error' ? -1 : 1));
      const open = !this.collapsed.has(file);
      const b = file ? badgeOf(basename(file)) : null;
      html.push(
        `<div class="pr-file" data-file="${esc(file)}"><span class="twistie"><i class="codicon codicon-chevron-${open ? 'down' : 'right'}"></i></span>` +
          `<span class="icon">${b ? `<span class="badge ${b[1]}">${b[0]}</span>` : '<i class="codicon codicon-file file-icon"></i>'}</span>` +
          `<span class="label">${file ? esc(basename(file)) : '（一般）'}</span><span class="dir">${esc(file ? file.slice(0, file.length - basename(file).length - 1) : '')}</span><span class="count">${list.length}</span></div>`
      );
      if (!open) continue;
      for (const p of list) {
        html.push(
          `<div class="pr-item" data-file="${esc(file)}" data-line="${p.line}" data-col="${p.col}">` +
            `<i class="codicon codicon-${p.severity === 'error' ? 'error' : 'warning'} pr-${p.severity}"></i>` +
            `<span class="pr-msg">${esc(p.message)}</span>` +
            `<span class="pr-code">${esc(p.code || '')}</span>` +
            (p.line ? `<span class="pr-pos">[${p.line}, ${p.col}]</span>` : '') +
            '</div>'
        );
      }
    }
    $('problems-list').innerHTML = html.join('');
    this.hooks.onProblems(all, errs, warns);
  }

  onProblemClick(e) {
    const f = e.target.closest('.pr-file');
    if (f) {
      const k = f.dataset.file;
      this.collapsed.has(k) ? this.collapsed.delete(k) : this.collapsed.add(k);
      this.renderProblems();
      return;
    }
    const it = e.target.closest('.pr-item');
    if (!it || !it.dataset.file) return;
    for (const x of $('problems-list').querySelectorAll('.pr-item.selected')) x.classList.remove('selected');
    it.classList.add('selected');
    this.hooks.openAt(it.dataset.file, +it.dataset.line || 1, +it.dataset.col || 1);
  }
}
