// 偵錯介面：中斷點、偵錯工具列、變數／監看式／呼叫堆疊／中斷點清單、偵錯主控台
import * as monaco from 'monaco-editor';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (x) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[x]);
const basename = (p) => String(p || '').split(/[\\/]/).pop();

export class DebugView {
  /**
   * @param {object} hooks
   * @param {(p:string)=>boolean} hooks.samePath
   * @param {(p:string, line:number, col?:number)=>Promise<any>} hooks.openAt
   * @param {()=>any} hooks.getSettings
   * @param {(patch:object)=>void} hooks.saveSettings
   * @param {(m:string)=>void} hooks.setMessage
   * @param {(v:string)=>void} hooks.showPanel
   * @param {()=>void} hooks.showView
   * @param {()=>Promise<any>} hooks.restart
   */
  constructor(hooks) {
    this.hooks = hooks;
    this.session = 0;
    this.status = 'idle'; // idle | starting | running | paused
    this.threadId = null;
    this.frames = [];
    this.frameId = null;
    this.caps = {};
    this.watches = [];
    this.expanded = new Set();
    this.decos = new Map(); // model -> decoration ids（中斷點）
    this.currentDeco = { model: null, ids: [] };
    this.config = null;
    // 中斷點：路徑 → [{ line, condition, enabled, verified, id }]
    this.bps = new Map();
    const saved = hooks.getSettings().breakpoints || {};
    for (const [p, list] of Object.entries(saved)) this.bps.set(p, list.map((b) => ({ ...b, verified: null })));
    this.filters = new Set(hooks.getSettings().debugExceptions || ['uncaught', 'user-unhandled']);
    this.watches = hooks.getSettings().debugWatches || [];

    fvs.on('debug:event', (e) => this.onEvent(e));
    this.setupToolbar();
    this.setupConsole();
    this.setupSidebar();
    this.registerHover();
    this.render();
  }

  // ---------------------------------------------------------------- 中斷點

  keyOf(path) {
    for (const k of this.bps.keys()) if (this.hooks.samePath(k, path)) return k;
    return path;
  }

  listFor(path) {
    return this.bps.get(this.keyOf(path)) || [];
  }

  /** 編輯時中斷點的行號會跟著移動：從裝飾讀回目前行號 */
  syncLines(model) {
    const ids = this.decos.get(model);
    if (!ids || model.isDisposed()) return;
    const path = model.uri.fsPath;
    const list = this.listFor(path);
    const lines = ids.map((id) => model.getDecorationRange(id)).map((r) => (r ? r.startLineNumber : null));
    list.forEach((b, i) => {
      if (lines[i]) b.line = lines[i];
    });
  }

  toggle(model, line) {
    if (!model) return;
    const path = model.uri.fsPath;
    this.syncLines(model);
    const key = this.keyOf(path);
    const list = this.bps.get(key) || [];
    const i = list.findIndex((b) => b.line === line);
    if (i >= 0) list.splice(i, 1);
    else list.push({ line, condition: '', enabled: true, verified: null });
    list.sort((a, b) => a.line - b.line);
    if (list.length) this.bps.set(key, list);
    else this.bps.delete(key);
    this.decorate(model);
    this.persist();
    this.sendBreakpoints(path);
    this.renderBreakpoints();
  }

  clearAll() {
    const paths = [...this.bps.keys()];
    this.bps.clear();
    for (const m of monaco.editor.getModels()) this.decorate(m);
    this.persist();
    for (const p of paths) this.sendBreakpoints(p);
    this.renderBreakpoints();
  }

  persist() {
    clearTimeout(this.persistTimer);
    this.persistTimer = setTimeout(() => {
      for (const m of this.decos.keys()) this.syncLines(m);
      const out = {};
      for (const [p, list] of this.bps) if (list.length) out[p] = list.map((b) => ({ line: b.line, condition: b.condition || '', enabled: b.enabled !== false }));
      this.hooks.saveSettings({ breakpoints: out });
    }, 500);
  }

  /** 為模型畫上中斷點 */
  decorate(model) {
    if (!model || model.isDisposed() || model.uri.scheme !== 'file') return;
    const list = this.listFor(model.uri.fsPath);
    const max = model.getLineCount();
    const old = this.decos.get(model) || [];
    const ids = model.deltaDecorations(
      old,
      list.map((b) => {
        const cls = b.enabled === false ? 'bp-disabled' : b.verified === false && this.status !== 'idle' ? 'bp-unverified' : b.condition ? 'bp-conditional' : 'bp-normal';
        return {
          range: new monaco.Range(Math.min(b.line, max), 1, Math.min(b.line, max), 1),
          options: {
            glyphMarginClassName: `codicon codicon-debug-breakpoint${b.condition ? '-conditional' : ''} bp-glyph ${cls}`,
            glyphMarginHoverMessage: { value: b.condition ? `中斷點（條件：\`${b.condition}\`）` : '中斷點' },
            stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
            overviewRuler: { color: '#e51400', position: monaco.editor.OverviewRulerLane.Left },
          },
        };
      })
    );
    this.decos.set(model, ids);
    if (!this.modelHooks) this.modelHooks = new WeakSet();
    if (!this.modelHooks.has(model)) {
      this.modelHooks.add(model);
      model.onWillDispose(() => {
        this.syncLines(model);
        this.decos.delete(model);
      });
      model.onDidChangeContent(() => {
        clearTimeout(this.syncTimer);
        this.syncTimer = setTimeout(() => {
          this.syncLines(model);
          this.persist();
          this.renderBreakpoints();
        }, 400);
      });
    }
  }

  /** 讓編輯器可以點左邊界切換中斷點 */
  attachEditor(ed) {
    ed.updateOptions({ glyphMargin: true });
    ed.onMouseDown((e) => {
      if (e.target.type !== monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN) return;
      const model = ed.getModel();
      if (!model || model.uri.scheme !== 'file') return;
      if (e.event.rightButton) {
        setTimeout(() => this.glyphMenu(model, e.target.position.lineNumber), 0);
        return;
      }
      this.toggle(model, e.target.position.lineNumber);
    });
    // 滑過左邊界顯示淡淡的中斷點
    let hint = [];
    ed.onMouseMove((e) => {
      const model = ed.getModel();
      if (!model) return;
      const on = e.target.type === monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN && e.target.position;
      const line = on ? e.target.position.lineNumber : 0;
      if (line && this.listFor(model.uri.fsPath).some((b) => b.line === line)) {
        hint = ed.deltaDecorations(hint, []);
        return;
      }
      hint = ed.deltaDecorations(hint, line ? [{ range: new monaco.Range(line, 1, line, 1), options: { glyphMarginClassName: 'codicon codicon-debug-breakpoint bp-glyph bp-hint' } }] : []);
    });
    ed.onMouseLeave(() => (hint = ed.deltaDecorations(hint, [])));
  }

  async glyphMenu(model, line) {
    const path = model.uri.fsPath;
    this.syncLines(model);
    const b = this.listFor(path).find((x) => x.line === line);
    const items = b
      ? [
          { id: 'remove', label: '刪除中斷點' },
          { id: 'cond', label: '編輯條件…' },
          { id: 'toggle', label: b.enabled === false ? '啟用中斷點' : '停用中斷點' },
        ]
      : [
          { id: 'add', label: '新增中斷點' },
          { id: 'addCond', label: '新增條件式中斷點…' },
        ];
    const id = await fvs.popupMenu(items);
    if (id === 'remove' || id === 'add') this.toggle(model, line);
    else if (id === 'toggle') {
      b.enabled = b.enabled === false;
      this.changed(path, model);
    } else if (id === 'cond' || id === 'addCond') {
      const { prompt } = await import('./dialog.js');
      const cond = await prompt('中斷點條件', '條件運算式（成立時才停下來，例如 i > 10）', b ? b.condition || '' : '', { validate: () => null, okLabel: '確定' });
      if (cond === null) return;
      if (!b) {
        this.toggle(model, line);
        const nb = this.listFor(path).find((x) => x.line === line);
        if (nb) nb.condition = cond;
      } else b.condition = cond;
      this.changed(path, model);
    }
  }

  changed(path, model) {
    if (model) this.decorate(model);
    this.persist();
    this.sendBreakpoints(path);
    this.renderBreakpoints();
  }

  /** 偵錯中修改中斷點：送給配接器 */
  async sendBreakpoints(path) {
    if (this.status === 'idle' || this.status === 'starting') return;
    const list = this.listFor(path).filter((b) => b.enabled !== false);
    const r = await fvs.debugRequest('setBreakpoints', { source: { path, name: basename(path) }, breakpoints: list.map((b) => ({ line: b.line, condition: b.condition || undefined })), lines: list.map((b) => b.line) });
    if (r.body && r.body.breakpoints) this.applyVerified(path, r.body.breakpoints);
  }

  applyVerified(path, results) {
    const list = this.listFor(path).filter((b) => b.enabled !== false);
    results.forEach((res, i) => {
      if (!list[i]) return;
      list[i].verified = !!res.verified;
      list[i].id = res.id;
    });
    const model = monaco.editor.getModel(monaco.Uri.file(path));
    if (model) this.decorate(model);
    this.renderBreakpoints();
  }

  /** 開始偵錯時要送的中斷點 */
  collect() {
    for (const m of this.decos.keys()) this.syncLines(m);
    const out = [];
    for (const [p, list] of this.bps) {
      const on = list.filter((b) => b.enabled !== false);
      if (on.length) out.push({ path: p, breakpoints: on.map((b) => ({ line: b.line, condition: b.condition || undefined })) });
    }
    return out;
  }

  // ---------------------------------------------------------------- 工作階段

  get active() {
    return this.status !== 'idle';
  }

  /** @param {object} config  偵錯設定（type、program、cwd…） */
  async start(config) {
    if (this.active) await this.stop();
    this.config = config;
    this.status = 'starting';
    this.consoleClear();
    this.consoleAppend(`偵錯：${config.name || config.program}\n`, 'info');
    this.hooks.showPanel('debug');
    this.hooks.showView();
    this.render();
    const r = await fvs.debugStart(config, this.collect(), [...this.filters]);
    if (r.error) {
      this.status = 'idle';
      this.render();
      this.consoleAppend(`無法開始偵錯：${r.error}\n`, 'stderr');
      return r;
    }
    this.session = r.session;
    this.caps = r.capabilities || {};
    if (this.status === 'starting') this.status = 'running';
    for (const v of r.verified || []) if (v.breakpoints) this.applyVerified(v.path, v.breakpoints);
    this.render();
    this.hooks.setMessage('偵錯中…');
    return r;
  }

  async stop() {
    if (!this.active) return;
    await fvs.debugStop();
    this.onTerminated();
  }

  async request(command, args = {}) {
    const r = await fvs.debugRequest(command, args);
    if (r.error) throw new Error(r.error);
    return r.body || {};
  }

  async control(cmd) {
    if (!this.active) return;
    const t = this.threadId || 1;
    try {
      if (cmd === 'continue' && this.status === 'paused') await this.request('continue', { threadId: t });
      else if (cmd === 'pause' && this.status === 'running') await this.request('pause', { threadId: t });
      else if (['next', 'stepIn', 'stepOut'].includes(cmd) && this.status === 'paused') await this.request(cmd, { threadId: t });
    } catch (e) {
      this.hooks.setMessage(`偵錯：${e.message}`);
    }
  }

  onEvent(e) {
    if (e.session !== this.session && this.status !== 'starting') return;
    const b = e.body || {};
    switch (e.type) {
      case 'output':
        if (b.category === 'telemetry') return;
        this.consoleAppend(b.output || '', b.category === 'stderr' ? 'stderr' : b.category === 'console' ? 'info' : 'stdout');
        break;
      case 'stopped':
        this.onStopped(b);
        break;
      case 'continued':
        if (this.status === 'paused') {
          this.status = 'running';
          this.clearCurrent();
          this.render();
        }
        break;
      case 'breakpoint':
        if (b.breakpoint && b.breakpoint.id != null) {
          for (const [p, list] of this.bps) {
            const bp = list.find((x) => x.id === b.breakpoint.id);
            if (bp) {
              bp.verified = !!b.breakpoint.verified;
              const m = monaco.editor.getModel(monaco.Uri.file(p));
              if (m) this.decorate(m);
            }
          }
          this.renderBreakpoints();
        }
        break;
      case 'exited':
        this.consoleAppend(`\n程式已結束（代碼 ${b.exitCode}）\n`, 'info');
        break;
      case 'terminated':
        this.onTerminated();
        break;
      default:
        break;
    }
  }

  onTerminated() {
    if (this.status === 'idle') return;
    this.status = 'idle';
    this.frames = [];
    this.vars = null;
    this.clearCurrent();
    for (const list of this.bps.values()) for (const bp of list) bp.verified = null;
    for (const m of [...this.decos.keys()]) this.decorate(m);
    this.render();
    this.hooks.setMessage('偵錯已結束');
  }

  async onStopped(b) {
    this.status = 'paused';
    this.threadId = b.threadId || this.threadId || 1;
    if (b.reason === 'exception') this.consoleAppend(`例外狀況：${b.text || b.description || ''}\n`, 'stderr');
    try {
      const th = await this.request('threads');
      this.threads = th.threads || [];
      if (!b.threadId && this.threads.length) this.threadId = this.threads[0].id;
      const st = await this.request('stackTrace', { threadId: this.threadId, startFrame: 0, levels: 100 });
      this.frames = st.stackFrames || [];
    } catch (e) {
      this.frames = [];
      this.consoleAppend(`無法取得呼叫堆疊：${e.message}\n`, 'stderr');
    }
    const top = this.frames.find((f) => f.source && f.source.path && f.presentationHint !== 'subtle') || this.frames.find((f) => f.source && f.source.path) || this.frames[0];
    this.render();
    if (top) await this.selectFrame(top, true);
    const reasons = { breakpoint: '中斷點', step: '逐步執行', exception: '例外狀況', pause: '暫停', entry: '進入點' };
    this.hooks.setMessage(`已暫停（${reasons[b.reason] || b.reason}）`);
    window.focus();
  }

  async selectFrame(f, reveal) {
    this.frameId = f.id;
    if (f.source && f.source.path) {
      if (reveal !== false) await this.hooks.openAt(f.source.path, f.line, f.column || 1);
      this.showCurrent(f);
    }
    await this.loadScopes();
    await this.refreshWatches();
    this.renderStack();
  }

  showCurrent(f) {
    this.clearCurrent();
    const model = monaco.editor.getModel(monaco.Uri.file(f.source.path));
    if (!model) return;
    const top = this.frames[0] && this.frames[0].id === f.id;
    this.currentDeco = {
      model,
      ids: model.deltaDecorations([], [
        {
          range: new monaco.Range(f.line, 1, f.line, 1),
          options: {
            isWholeLine: true,
            className: top ? 'debug-current-line' : 'debug-frame-line',
            glyphMarginClassName: `codicon ${top ? 'codicon-debug-stackframe' : 'codicon-debug-stackframe-focused'} debug-current-glyph`,
            stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
          },
        },
      ]),
    };
  }

  clearCurrent() {
    const c = this.currentDeco;
    if (c.model && !c.model.isDisposed()) c.model.deltaDecorations(c.ids, []);
    this.currentDeco = { model: null, ids: [] };
  }

  /** 檔案開啟後重新畫上目前位置與中斷點 */
  onModel(model) {
    this.decorate(model);
    if (this.status === 'paused') {
      const f = this.frames.find((x) => x.id === this.frameId);
      if (f && f.source && f.source.path && this.hooks.samePath(f.source.path, model.uri.fsPath)) this.showCurrent(f);
    }
  }

  // ---------------------------------------------------------------- 變數

  async loadScopes() {
    this.vars = [];
    if (!this.frameId) return this.renderVars();
    try {
      const r = await this.request('scopes', { frameId: this.frameId });
      for (const s of r.scopes || []) {
        const node = { name: s.name, value: '', ref: s.variablesReference, scope: true, children: null, expensive: s.expensive };
        if (!s.expensive) {
          node.children = await this.loadVars(s.variablesReference);
          this.expanded.add(`s:${s.name}`);
        }
        this.vars.push(node);
      }
    } catch (e) {
      this.vars = [{ name: '無法取得變數', value: e.message, ref: 0 }];
    }
    this.renderVars();
  }

  async loadVars(ref) {
    if (!ref) return [];
    try {
      const r = await this.request('variables', { variablesReference: ref });
      return (r.variables || []).map((v) => ({ name: v.name, value: v.value, type: v.type, ref: v.variablesReference, children: null, evaluateName: v.evaluateName }));
    } catch {
      return [];
    }
  }

  renderVars() {
    const box = $('dbg-vars');
    box.replaceChildren();
    if (this.status !== 'paused') {
      box.innerHTML = `<div class="dbg-empty">${this.status === 'idle' ? '尚未偵錯' : '執行中…'}</div>`;
      return;
    }
    const draw = (nodes, depth, prefix) => {
      for (const n of nodes) {
        const key = `${prefix}/${n.name}`;
        const row = document.createElement('div');
        row.className = 'dbg-row' + (n.scope ? ' dbg-scope' : '');
        row.style.paddingLeft = `${6 + depth * 14}px`;
        const open = this.expanded.has(n.scope ? `s:${n.name}` : key);
        const tw = n.ref ? `<i class="codicon codicon-chevron-${open ? 'down' : 'right'}"></i>` : '<span class="tw-space"></span>';
        row.innerHTML = n.scope
          ? `${tw}<span class="dbg-name">${esc(n.name)}</span>`
          : `${tw}<span class="dbg-name">${esc(n.name)}</span><span class="dbg-sep">:</span><span class="dbg-value ${valueClass(n.value)}" title="${esc(n.type || '')}">${esc(n.value)}</span>`;
        row.addEventListener('click', async () => {
          if (!n.ref) return;
          const k = n.scope ? `s:${n.name}` : key;
          if (this.expanded.has(k)) this.expanded.delete(k);
          else {
            this.expanded.add(k);
            if (!n.children) n.children = await this.loadVars(n.ref);
          }
          this.renderVars();
        });
        row.addEventListener('contextmenu', async (e) => {
          e.preventDefault();
          if (n.scope) return;
          const id = await fvs.popupMenu([{ id: 'copy', label: '複製值' }, { id: 'watch', label: '加入監看式' }]);
          if (id === 'copy') fvs.copyText(n.value);
          else if (id === 'watch') this.addWatch(n.evaluateName || n.name);
        });
        box.appendChild(row);
        if (open && n.children) draw(n.children, depth + 1, key);
      }
    };
    draw(this.vars || [], 0, '');
  }

  // ---------------------------------------------------------------- 監看式

  addWatch(expr) {
    expr = String(expr || '').trim();
    if (!expr) return;
    this.watches.push(expr);
    this.hooks.saveSettings({ debugWatches: this.watches });
    this.refreshWatches();
  }

  async refreshWatches() {
    this.watchValues = [];
    for (const w of this.watches) {
      if (this.status !== 'paused') {
        this.watchValues.push({ expr: w, value: '', error: false });
        continue;
      }
      try {
        const r = await this.request('evaluate', { expression: w, frameId: this.frameId, context: 'watch' });
        this.watchValues.push({ expr: w, value: r.result, ref: r.variablesReference });
      } catch (e) {
        this.watchValues.push({ expr: w, value: e.message, error: true });
      }
    }
    this.renderWatches();
  }

  renderWatches() {
    const box = $('dbg-watch');
    box.replaceChildren();
    (this.watchValues || this.watches.map((w) => ({ expr: w, value: '' }))).forEach((w, i) => {
      const row = document.createElement('div');
      row.className = 'dbg-row';
      row.innerHTML = `<span class="tw-space"></span><span class="dbg-name">${esc(w.expr)}</span>${w.value !== '' ? `<span class="dbg-sep">:</span><span class="dbg-value ${w.error ? 'err' : valueClass(w.value)}">${esc(w.value)}</span>` : ''}<span class="row-actions"><button class="icon-btn" title="移除"><i class="codicon codicon-close"></i></button></span>`;
      row.querySelector('button').addEventListener('click', (e) => {
        e.stopPropagation();
        this.watches.splice(i, 1);
        this.hooks.saveSettings({ debugWatches: this.watches });
        this.refreshWatches();
      });
      row.addEventListener('dblclick', async () => {
        const { prompt } = await import('./dialog.js');
        const v = await prompt('編輯監看式', '運算式', w.expr, { validate: () => null });
        if (v === null) return;
        if (v) this.watches[i] = v;
        else this.watches.splice(i, 1);
        this.hooks.saveSettings({ debugWatches: this.watches });
        this.refreshWatches();
      });
      box.appendChild(row);
    });
  }

  // ---------------------------------------------------------------- 呼叫堆疊、中斷點清單

  renderStack() {
    const box = $('dbg-stack');
    box.replaceChildren();
    if (this.status !== 'paused') {
      box.innerHTML = `<div class="dbg-empty">${this.status === 'running' ? '執行中…' : ''}</div>`;
      return;
    }
    for (const f of this.frames) {
      const row = document.createElement('div');
      row.className = 'dbg-row dbg-frame' + (f.id === this.frameId ? ' active' : '') + (f.presentationHint === 'subtle' ? ' subtle' : '');
      const src = f.source ? f.source.name || basename(f.source.path) : '';
      row.innerHTML = `<span class="dbg-name">${esc(f.name)}</span><span class="dbg-loc">${esc(src)}${f.line ? `:${f.line}` : ''}</span>`;
      row.title = f.source && f.source.path ? `${f.source.path}:${f.line}` : f.name;
      row.addEventListener('click', () => this.selectFrame(f, true));
      box.appendChild(row);
    }
  }

  renderBreakpoints() {
    const box = $('dbg-bps');
    if (!box) return;
    box.replaceChildren();
    // 例外狀況
    const filters = this.caps.exceptionBreakpointFilters && this.caps.exceptionBreakpointFilters.length
      ? this.caps.exceptionBreakpointFilters
      : [{ filter: 'uncaught', label: '未處理的例外狀況' }, { filter: 'all', label: '所有例外狀況' }];
    for (const f of filters) {
      const row = document.createElement('label');
      row.className = 'dbg-row dbg-check';
      row.innerHTML = `<input type="checkbox" ${this.filters.has(f.filter) ? 'checked' : ''}/> <span>${esc(f.label)}</span>`;
      row.querySelector('input').addEventListener('change', (e) => {
        if (e.target.checked) this.filters.add(f.filter);
        else this.filters.delete(f.filter);
        this.hooks.saveSettings({ debugExceptions: [...this.filters] });
        if (this.active && this.status !== 'starting') this.request('setExceptionBreakpoints', { filters: [...this.filters] }).catch(() => {});
      });
      box.appendChild(row);
    }
    for (const [p, list] of this.bps) {
      for (const b of list) {
        const row = document.createElement('div');
        row.className = 'dbg-row dbg-bp';
        const state = b.enabled === false ? 'off' : b.verified === false && this.active ? 'unverified' : 'on';
        row.innerHTML = `<input type="checkbox" ${b.enabled !== false ? 'checked' : ''}/><i class="codicon codicon-debug-breakpoint${b.condition ? '-conditional' : ''} bp-dot ${state}"></i><span class="dbg-name">${esc(basename(p))}</span><span class="dbg-loc">${b.line}${b.condition ? ` · ${esc(b.condition)}` : ''}</span><span class="row-actions"><button class="icon-btn" title="刪除"><i class="codicon codicon-close"></i></button></span>`;
        row.title = `${p}:${b.line}${b.verified === false ? '\n（尚未確認：程式碼可能還沒載入，或這一行沒有可執行的程式碼）' : ''}`;
        row.querySelector('input').addEventListener('click', (e) => {
          e.stopPropagation();
          b.enabled = e.target.checked;
          this.changed(p, monaco.editor.getModel(monaco.Uri.file(p)));
        });
        row.querySelector('button').addEventListener('click', (e) => {
          e.stopPropagation();
          list.splice(list.indexOf(b), 1);
          if (!list.length) this.bps.delete(p);
          this.changed(p, monaco.editor.getModel(monaco.Uri.file(p)));
        });
        row.addEventListener('click', () => this.hooks.openAt(p, b.line, 1));
        box.appendChild(row);
      }
    }
    $('dbg-bp-count').textContent = String([...this.bps.values()].reduce((n, l) => n + l.length, 0) || '');
  }

  // ---------------------------------------------------------------- 介面

  setupSidebar() {
    for (const h of document.querySelectorAll('#view-debug .dbg-section-header')) {
      h.addEventListener('click', (e) => {
        if (e.target.closest('button')) return;
        h.parentElement.classList.toggle('collapsed');
      });
    }
    $('dbg-start').addEventListener('click', () => this.hooks.onStartClick());
    $('dbg-add-watch').addEventListener('click', async () => {
      const { prompt } = await import('./dialog.js');
      const v = await prompt('新增監看式', '運算式', '', { validate: (x) => (x.trim() ? null : '請輸入運算式') });
      if (v) this.addWatch(v);
    });
    $('dbg-clear-bps').addEventListener('click', () => this.clearAll());
  }

  setupToolbar() {
    const map = { 'dbg-tb-continue': 'continue', 'dbg-tb-pause': 'pause', 'dbg-tb-next': 'next', 'dbg-tb-in': 'stepIn', 'dbg-tb-out': 'stepOut' };
    for (const [id, cmd] of Object.entries(map)) $(id).addEventListener('click', () => this.control(cmd));
    $('dbg-tb-stop').addEventListener('click', () => this.stop());
    $('dbg-tb-restart').addEventListener('click', () => this.hooks.restart());
    // 可拖曳
    const tb = $('debug-toolbar');
    tb.querySelector('.dbg-grip').addEventListener('mousedown', (e) => {
      e.preventDefault();
      const startX = e.clientX;
      const startLeft = tb.offsetLeft;
      const move = (ev) => (tb.style.left = `${Math.max(0, startLeft + ev.clientX - startX)}px`);
      const up = () => {
        document.removeEventListener('mousemove', move);
        document.removeEventListener('mouseup', up);
      };
      document.addEventListener('mousemove', move);
      document.addEventListener('mouseup', up);
    });
  }

  setupConsole() {
    const input = $('debug-console-input');
    const history = [];
    let hi = 0;
    input.addEventListener('keydown', async (e) => {
      if (e.key === 'ArrowUp' && history.length) {
        hi = Math.max(0, hi - 1);
        input.value = history[hi] || '';
        e.preventDefault();
      } else if (e.key === 'ArrowDown' && history.length) {
        hi = Math.min(history.length, hi + 1);
        input.value = history[hi] || '';
        e.preventDefault();
      } else if (e.key === 'Enter') {
        const expr = input.value.trim();
        if (!expr) return;
        history.push(expr);
        hi = history.length;
        input.value = '';
        this.consoleAppend(`> ${expr}\n`, 'input');
        if (!this.active || this.status === 'starting') {
          this.consoleAppend('沒有進行中的偵錯\n', 'stderr');
          return;
        }
        try {
          const r = await this.request('evaluate', { expression: expr, frameId: this.status === 'paused' ? this.frameId : undefined, context: 'repl' });
          this.consoleAppend(`${r.result}\n`, 'result');
          if (this.status === 'paused') this.refreshWatches();
        } catch (err) {
          this.consoleAppend(`${err.message}\n`, 'stderr');
        }
      }
    });
    $('debug-console-out').addEventListener('click', () => {
      if (!window.getSelection().toString()) input.focus();
    });
  }

  consoleClear() {
    $('debug-console-out').replaceChildren();
  }

  consoleAppend(text, kind) {
    const out = $('debug-console-out');
    const atBottom = out.scrollTop + out.clientHeight >= out.scrollHeight - 4;
    const last = out.lastElementChild;
    if (last && last.dataset.kind === kind && !last.textContent.endsWith('\n') && kind !== 'input') last.textContent += text;
    else {
      const span = document.createElement('span');
      span.className = `dc-${kind}`;
      span.dataset.kind = kind;
      span.textContent = text;
      out.appendChild(span);
    }
    while (out.childNodes.length > 5000) out.firstChild.remove();
    if (atBottom) out.scrollTop = out.scrollHeight;
  }

  /** 暫停時滑鼠停在變數上顯示值 */
  registerHover() {
    const self = this;
    const provider = {
      async provideHover(model, position) {
        if (self.status !== 'paused' || model.uri.scheme !== 'file') return null;
        const line = model.getLineContent(position.lineNumber);
        const word = model.getWordAtPosition(position);
        if (!word) return null;
        // 往前包含 a.b.c 這樣的成員存取
        let start = word.startColumn - 1;
        while (start > 1 && line[start - 1] === '.' && /[\w$\])]/.test(line[start - 2] || '')) {
          let s = start - 2;
          while (s > 0 && /[\w$]/.test(line[s - 1])) s--;
          start = s;
        }
        const expr = line.slice(start, word.endColumn - 1);
        if (!expr || /^\d/.test(expr)) return null;
        try {
          const r = await self.request('evaluate', { expression: expr, frameId: self.frameId, context: 'hover' });
          if (!r.result) return null;
          return {
            range: new monaco.Range(position.lineNumber, start + 1, position.lineNumber, word.endColumn),
            contents: [{ value: '```\n' + `${expr} = ${r.result}`.slice(0, 2000) + '\n```' }],
          };
        } catch {
          return null;
        }
      },
    };
    for (const lang of ['javascript', 'typescript', 'vb', 'csharp']) monaco.languages.registerHoverProvider(lang, provider);
  }

  render() {
    const active = this.active;
    $('debug-toolbar').classList.toggle('hidden', !active);
    const paused = this.status === 'paused';
    $('dbg-tb-continue').classList.toggle('hidden', !paused);
    $('dbg-tb-pause').classList.toggle('hidden', paused);
    for (const id of ['dbg-tb-next', 'dbg-tb-in', 'dbg-tb-out']) $(id).disabled = !paused;
    $('dbg-start').innerHTML = active ? '<i class="codicon codicon-debug-stop"></i> 停止偵錯' : '<i class="codicon codicon-debug-alt"></i> 開始偵錯 (F5)';
    $('dbg-start').classList.toggle('danger', active);
    $('dbg-state').textContent = { idle: '', starting: '啟動中…', running: '執行中', paused: '已暫停' }[this.status];
    document.body.classList.toggle('debugging', active);
    this.renderVars();
    this.renderStack();
    this.renderWatches();
    this.renderBreakpoints();
  }
}

function valueClass(v) {
  const s = String(v);
  if (/^".*"$/.test(s)) return 'str';
  if (/^-?\d/.test(s)) return 'num';
  if (/^(true|false|True|False|null|Nothing|undefined)$/.test(s)) return 'kw';
  return '';
}
