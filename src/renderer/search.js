// 搜尋面板：跨檔案搜尋與取代
// 已開啟的檔案用編輯器裡的內容（含未儲存的修改）搜尋；其他檔案交給主程序依各檔編碼搜尋。
import ts from '../shared/textSearch.js';
import { badgeOf } from './languages.js';

const fvs = window.fvs;
const $ = (id) => document.getElementById(id);
const esc = (s) => s.replace(/[&<>"]/g, (x) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[x]);
const normSlash = (p) => String(p || '').replace(/\\/g, '/').replace(/\/+$/, '');
const baseOf = (p) => normSlash(p).split('/').pop() || p;

export class SearchView {
  /**
   * @param {{getRoot:()=>any, getDefaultRoots?:()=>string[], getTabs:()=>any[], findTab:(p:string)=>any, openAt:(p:string, line:number, col:number, len:number, preview:boolean)=>Promise<any>,
   *          ask:(o:any)=>Promise<number>, setMessage:(t:string)=>void, labelOf:(enc:string)=>string, onReplacedOnDisk:(paths:string[])=>void}} hooks
   */
  constructor(hooks) {
    this.hooks = hooks;
    this.input = $('search-input');
    this.replaceInput = $('replace-input');
    this.include = $('search-include');
    this.exclude = $('search-exclude');
    this.useDefault = $('search-default-excludes');
    this.scopeBar = $('search-scope-bar');
    this.scopeLabel = $('search-scope-label');
    this.resultsEl = $('search-results');
    this.summaryEl = $('search-summary');
    this.scope = null; // { kind, label, roots: string[] } | null
    this.opts = { matchCase: false, wholeWord: false, isRegex: false };
    this.results = []; // [{ path, rel, encoding, open, matches: [...] }]
    this.collapsed = new Set();
    this.searchId = 0;
    this.timer = null;
    this.lastQuery = null;

    for (const b of document.querySelectorAll('#view-search .toggle-btn')) {
      b.addEventListener('click', () => {
        const k = b.dataset.opt;
        this.opts[k] = !this.opts[k];
        b.classList.toggle('on', this.opts[k]);
        this.run();
      });
    }
    $('btn-toggle-replace').addEventListener('click', () => this.setReplaceMode(!this.replaceMode));
    $('btn-toggle-details').addEventListener('click', () => $('search-details').classList.toggle('hidden'));
    $('btn-replace-all').addEventListener('click', () => this.replaceAll());
    $('btn-search-refresh').addEventListener('click', () => this.run(true));
    $('btn-search-clear').addEventListener('click', () => this.clear());
    const clearScopeBtn = $('btn-search-scope-clear');
    if (clearScopeBtn) {
      clearScopeBtn.addEventListener('click', () => {
        this.setScope(null);
        if (this.input.value) this.run(true);
        else this.summaryEl.textContent = '';
      });
    }
    $('btn-search-collapse').addEventListener('click', () => {
      const allCollapsed = this.results.every((r) => this.collapsed.has(r.path));
      this.collapsed = allCollapsed ? new Set() : new Set(this.results.map((r) => r.path));
      this.render();
    });

    const onType = () => {
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.run(), 450);
    };
    this.input.addEventListener('input', onType);
    for (const el of [this.include, this.exclude]) el.addEventListener('input', onType);
    this.useDefault.addEventListener('change', () => this.run());
    this.replaceInput.addEventListener('input', () => this.render());
    for (const el of [this.input, this.include, this.exclude]) {
      el.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          clearTimeout(this.timer);
          this.run(true);
        }
      });
    }
    this.replaceInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        this.replaceAll();
      }
    });

    this.resultsEl.addEventListener('click', (e) => this.onResultClick(e));
    fvs.on('search:batch', ({ id, files }) => {
      if (id !== this.searchId) return;
      for (const f of files) this.results.push({ ...f, open: false });
      this.scheduleRender();
    });
  }

  setScope(scope) {
    const roots = scope && Array.isArray(scope.roots)
      ? [...new Set(scope.roots.map((r) => String(r || '').trim()).filter(Boolean))]
      : [];
    this.scope = roots.length ? { kind: scope.kind || 'scope', label: scope.label || baseOf(roots[0]), roots } : null;
    if (this.scopeBar && this.scopeLabel) {
      this.scopeBar.classList.toggle('hidden', !this.scope);
      this.scopeLabel.textContent = this.scope ? `搜尋範圍：${this.scope.label}` : '';
      this.scopeBar.title = this.scope ? `${this.scope.label}\n${this.scope.roots.join('\n')}` : '';
    }
  }

  _activeRoots() {
    if (this.scope && this.scope.roots.length) return this.scope.roots;
    if (this.hooks.getDefaultRoots) {
      const list = this.hooks.getDefaultRoots().filter(Boolean);
      if (list.length) return list;
    }
    const root = this.hooks.getRoot();
    return root && root.path ? [root.path] : [];
  }

  _matchRootForPath(filePath, roots) {
    const fp = normSlash(filePath);
    const fpLow = fp.toLowerCase();
    let best = null;
    for (const r of roots) {
      const rn = normSlash(r);
      const rnLow = rn.toLowerCase();
      if (fpLow === rnLow || fpLow.startsWith(rnLow + '/')) {
        if (!best || rn.length > best.rn.length) best = { r, rn };
      }
    }
    if (!best) return null;
    const inner = fp.slice(best.rn.length + 1);
    const rel = roots.length > 1 ? `${baseOf(best.r)}/${inner}` : inner;
    return { root: best.r, rel };
  }

  setReplaceMode(on) {
    this.replaceMode = on;
    $('replace-row').classList.toggle('hidden', !on);
    $('btn-toggle-replace').innerHTML = `<i class="codicon codicon-chevron-${on ? 'down' : 'right'}"></i>`;
    this.render();
  }

  focus(mode, seed, scope) {
    if (scope !== undefined) this.setScope(scope);
    if (mode === 'replace') this.setReplaceMode(true);
    else if (scope !== undefined && mode === 'find') this.setReplaceMode(false);
    if (seed) {
      this.input.value = seed;
      this.run(true);
    } else if (scope !== undefined && this.input.value) {
      this.run(true);
    }
    const target = mode === 'replace' && this.input.value ? this.replaceInput : this.input;
    target.focus();
    target.select();
  }

  clear() {
    this.input.value = '';
    this.replaceInput.value = '';
    this.results = [];
    this.lastQuery = null;
    this.searchId++;
    fvs.cancelSearch();
    this.summaryEl.textContent = '';
    this.render();
  }

  buildRegex() {
    return ts.buildRegex(this.input.value, this.opts);
  }

  /** 搜尋一個編輯器模型 */
  searchModel(tab, re) {
    const lines = tab.model.getLinesContent();
    const matches = [];
    for (let i = 0; i < lines.length; i++) {
      for (const m of ts.findInLine(re, lines[i])) {
        const pv = ts.previewOf(lines[i], m.col, m.len);
        matches.push({ line: i + 1, col: m.col + 1, len: m.len, preview: pv.text, ps: pv.start, pe: pv.end, cut: pv.cut });
      }
    }
    return matches;
  }

  async run(force = false) {
    const roots = this._activeRoots();
    const q = this.input.value;
    const key = JSON.stringify([q, this.opts, this.include.value, this.exclude.value, this.useDefault.checked, roots]);
    if (!force && key === this.lastQuery) return;
    this.lastQuery = key;
    const id = ++this.searchId;
    this.results = [];
    this.collapsed.clear();
    if (!q) {
      fvs.cancelSearch();
      this.summaryEl.textContent = '';
      this.render();
      return;
    }
    if (!roots.length) {
      this.summaryEl.textContent = '請先開啟資料夾或方案';
      this.render();
      return;
    }
    let re;
    try {
      re = this.buildRegex();
    } catch (e) {
      this.summaryEl.innerHTML = `<span class="err">正規表示式錯誤：${esc(e.message)}</span>`;
      this.render();
      return;
    }
    this.summaryEl.innerHTML = '<i class="codicon codicon-sync codicon-modifier-spin"></i> 搜尋中…';

    // 已開啟的檔案：用編輯器內容（僅限目前搜尋範圍內）
    const seenTabs = new Set();
    const tabs = [];
    for (const t of this.hooks.getTabs()) {
      if (t.readOnly || (t.diff && t.diff.virtual)) continue;
      const hit = this._matchRootForPath(t.path, roots);
      if (!hit) continue;
      const k = normSlash(t.path).toLowerCase();
      if (seenTabs.has(k)) continue;
      seenTabs.add(k);
      tabs.push({ tab: t, rel: hit.rel });
    }
    for (const { tab: t, rel } of tabs) {
      const matches = this.searchModel(t, re);
      if (matches.length) {
        this.results.push({ path: t.path, rel, encoding: t.meta.encoding, open: true, matches });
      }
    }
    this.render();

    let summary;
    try {
      summary = await fvs.search({
        id,
        root: roots[0],
        roots,
        query: q,
        ...this.opts,
        include: this.include.value,
        exclude: this.exclude.value,
        useDefaultExcludes: this.useDefault.checked,
        skipPaths: tabs.map((x) => x.tab.path),
      });
    } catch (e) {
      if (id !== this.searchId) return;
      this.summaryEl.innerHTML = `<span class="err">${esc(String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))}</span>`;
      return;
    }
    if (id !== this.searchId) return;
    this.render();
    const files = this.results.length;
    const count = this.results.reduce((n, r) => n + r.matches.length, 0);
    const scopeNote = this.scope ? `（${this.scope.label}）` : '';
    this.summaryEl.textContent = count
      ? `${files} 個檔案中有 ${count} 個結果${scopeNote}${summary.limitHit ? '（已達上限，請縮小範圍）' : ''} · ${(summary.ms / 1000).toFixed(1)} 秒`
      : `沒有找到結果${scopeNote}（搜尋了 ${summary.searched + tabs.length} 個檔案）`;
  }

  scheduleRender() {
    if (this.renderPending) return;
    this.renderPending = true;
    requestAnimationFrame(() => {
      this.renderPending = false;
      this.render();
    });
  }

  replacementPreview(matchText) {
    try {
      const re = ts.buildRegex(this.input.value, this.opts);
      return ts.replaceInText(matchText, re, this.replaceInput.value, this.opts.isRegex).text;
    } catch {
      return this.replaceInput.value;
    }
  }

  render() {
    const showReplace = this.replaceMode && this.input.value;
    const frag = document.createDocumentFragment();
    this.results.forEach((r, fi) => {
      const head = document.createElement('div');
      head.className = 'sr-file';
      head.dataset.fi = fi;
      const slash = r.rel.lastIndexOf('/');
      const name = r.rel.slice(slash + 1);
      const dir = slash >= 0 ? r.rel.slice(0, slash) : '';
      const b = badgeOf(name);
      const open = !this.collapsed.has(r.path);
      head.title = r.path + (r.encoding && r.encoding !== 'utf8' ? `（${this.hooks.labelOf(r.encoding)}）` : '');
      head.innerHTML =
        `<span class="twistie"><i class="codicon codicon-chevron-${open ? 'down' : 'right'}"></i></span>` +
        `<span class="icon">${b ? `<span class="badge ${b[1]}">${b[0]}</span>` : '<i class="codicon codicon-file file-icon"></i>'}</span>` +
        `<span class="label">${esc(name)}</span><span class="dir">${esc(dir)}</span>` +
        `<span class="actions">${showReplace ? '<button class="icon-btn" data-act="replace-file" title="取代此檔案中的全部"><i class="codicon codicon-replace-all"></i></button>' : ''}` +
        '<button class="icon-btn" data-act="dismiss-file" title="從結果中移除"><i class="codicon codicon-close"></i></button></span>' +
        `<span class="count">${r.matches.length}</span>`;
      frag.appendChild(head);
      if (!open) return;
      r.matches.forEach((m, mi) => {
        const row = document.createElement('div');
        row.className = 'sr-match';
        row.dataset.fi = fi;
        row.dataset.mi = mi;
        row.title = `第 ${m.line} 行，第 ${m.col} 欄`;
        const before = (m.cut ? '…' : '') + m.preview.slice(0, m.ps);
        const hit = m.preview.slice(m.ps, m.pe);
        const after = m.preview.slice(m.pe);
        const middle = showReplace
          ? `<del>${esc(hit)}</del><ins>${esc(this.replacementPreview(hit))}</ins>`
          : `<mark>${esc(hit)}</mark>`;
        row.innerHTML =
          `<span class="preview">${esc(before)}${middle}${esc(after)}</span>` +
          `<span class="actions">${showReplace ? '<button class="icon-btn" data-act="replace-one" title="取代"><i class="codicon codicon-replace"></i></button>' : ''}` +
          '<button class="icon-btn" data-act="dismiss" title="從結果中移除"><i class="codicon codicon-close"></i></button></span>';
        frag.appendChild(row);
      });
    });
    this.resultsEl.replaceChildren(frag);
  }

  async onResultClick(e) {
    const btn = e.target.closest('button[data-act]');
    const fileRow = e.target.closest('.sr-file');
    const matchRow = e.target.closest('.sr-match');
    const fi = parseInt((fileRow || matchRow)?.dataset.fi, 10);
    const r = this.results[fi];
    if (!r) return;

    if (btn) {
      e.stopPropagation();
      const act = btn.dataset.act;
      if (act === 'dismiss-file') {
        this.results.splice(fi, 1);
        this.render();
      } else if (act === 'dismiss') {
        r.matches.splice(parseInt(matchRow.dataset.mi, 10), 1);
        if (!r.matches.length) this.results.splice(fi, 1);
        this.render();
      } else if (act === 'replace-file') {
        await this.replaceFiles([r]);
      } else if (act === 'replace-one') {
        await this.replaceOne(r, parseInt(matchRow.dataset.mi, 10));
      }
      return;
    }
    if (fileRow) {
      this.collapsed.has(r.path) ? this.collapsed.delete(r.path) : this.collapsed.add(r.path);
      this.render();
      return;
    }
    if (matchRow) {
      for (const x of this.resultsEl.querySelectorAll('.sr-match.selected')) x.classList.remove('selected');
      matchRow.classList.add('selected');
      const m = r.matches[parseInt(matchRow.dataset.mi, 10)];
      await this.hooks.openAt(r.path, m.line, m.col, m.len, e.detail < 2);
    }
  }

  /** 取代一筆：開啟檔案後在編輯器內取代（之後由使用者存檔） */
  async replaceOne(r, mi) {
    const m = r.matches[mi];
    const tab = await this.hooks.openAt(r.path, m.line, m.col, m.len, false);
    if (!tab) return;
    let re;
    try {
      re = this.buildRegex();
    } catch {
      return;
    }
    const lineText = tab.model.getLineContent(m.line);
    // 這一行裡的第幾個符合項
    const found = ts.findInLine(re, lineText);
    const nth = found.findIndex((f) => f.col === m.col - 1);
    if (nth < 0) {
      this.hooks.setMessage('內容已變更，請重新搜尋');
      return;
    }
    const newLine = ts.replaceNthInLine(lineText, re, nth, this.replaceInput.value, this.opts.isRegex);
    tab.model.pushEditOperations([], [{ range: { startLineNumber: m.line, startColumn: 1, endLineNumber: m.line, endColumn: lineText.length + 1 }, text: newLine }], () => null);
    // 重新計算這個檔案的結果
    r.open = true;
    r.matches = this.searchModel(tab, re);
    if (!r.matches.length) this.results.splice(this.results.indexOf(r), 1);
    this.render();
  }

  async replaceAll() {
    if (!this.input.value || !this.results.length) return;
    await this.replaceFiles(this.results.slice());
  }

  async replaceFiles(list) {
    let re;
    try {
      re = this.buildRegex();
    } catch (e) {
      this.hooks.setMessage(e.message);
      return;
    }
    const total = list.reduce((n, r) => n + r.matches.length, 0);
    const rep = this.replaceInput.value;
    const c = await this.hooks.ask({
      type: 'warning',
      buttons: ['取代', '取消'],
      message: `要將 ${list.length} 個檔案中的 ${total} 處取代嗎？`,
      detail: `「${this.input.value}」→「${rep}」\n\n已開啟的檔案會在編輯器中取代（需要再存檔，可復原）；未開啟的檔案會直接寫回磁碟，並保留原本的編碼與換行。`,
    });
    if (c !== 0) return;

    let done = 0;
    const diskPaths = [];
    for (const r of list) {
      const tab = this.hooks.findTab(r.path);
      if (tab) {
        const lines = tab.model.getLinesContent();
        const edits = [];
        const replacer = ts.makeReplacer(rep, this.opts.isRegex);
        lines.forEach((text, i) => {
          re.lastIndex = 0;
          if (!re.test(text)) return;
          re.lastIndex = 0;
          let n = 0;
          const out = text.replace(re, (...a) => {
            n++;
            return replacer(...a);
          });
          done += n;
          edits.push({ range: { startLineNumber: i + 1, startColumn: 1, endLineNumber: i + 1, endColumn: text.length + 1 }, text: out });
        });
        re.lastIndex = 0;
        if (edits.length) tab.model.pushEditOperations([], edits, () => null);
      } else {
        diskPaths.push(r.path);
      }
    }
    const problems = [];
    if (diskPaths.length) {
      const res = await fvs.replaceInFiles({ paths: diskPaths, query: this.input.value, ...this.opts, replacement: rep });
      done += res.total;
      for (const x of res.results) {
        if (x.error === 'lossy') problems.push(`${x.path}\n    ${x.encoding} 無法表示「${x.char}」，未取代`);
        else if (x.error) problems.push(`${x.path}\n    ${x.error}`);
      }
      this.hooks.onReplacedOnDisk(diskPaths);
    }
    this.hooks.setMessage(`已取代 ${done} 處`);
    if (problems.length) {
      await this.hooks.ask({ type: 'warning', buttons: ['確定'], message: `有 ${problems.length} 個檔案沒有取代`, detail: problems.join('\n') });
    }
    this.run(true);
  }
}
