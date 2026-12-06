// 原始檔控制（Git）面板
import { showPopup } from './popup.js';
import { openDialog, prompt } from './dialog.js';
import { iconFor } from './tree.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (x) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[x]);
const basename = (p) => p.split(/[\\/]/).pop();

/** 狀態字母 → 說明與樣式 */
const LETTER = {
  M: ['已修改', 'm'],
  A: ['已新增', 'a'],
  D: ['已刪除', 'd'],
  R: ['已重新命名', 'r'],
  C: ['已複製', 'r'],
  T: ['類型變更', 'm'],
  U: ['衝突', 'c'],
  '?': ['未追蹤', 'u'],
};

/**
 * 把 status 的檔案分成三組
 * @returns {{conflicts:any[], staged:any[], changes:any[]}}
 */
export function groupFiles(files) {
  const conflicts = [];
  const staged = [];
  const changes = [];
  for (const f of files) {
    if (f.conflict) {
      conflicts.push({ ...f, letter: 'U', group: 'conflict' });
      continue;
    }
    if (f.untracked) {
      changes.push({ ...f, letter: '?', group: 'changes' });
      continue;
    }
    if (f.x !== '.') staged.push({ ...f, letter: f.x, group: 'staged' });
    if (f.y !== '.') changes.push({ ...f, letter: f.y, group: 'changes' });
  }
  return { conflicts, staged, changes };
}

/** 檔案總管用的裝飾：路徑 → 字母（工作樹優先） */
export function decorationsOf(st) {
  const map = new Map();
  if (!st || !st.root) return map;
  for (const f of st.files) {
    const letter = f.conflict ? 'U' : f.untracked ? 'U' : f.y !== '.' ? f.y : f.x;
    const cls = f.conflict ? 'c' : f.untracked ? 'u' : (LETTER[letter] || ['', 'm'])[1];
    map.set(f.path, { letter: f.conflict ? '!' : letter, cls, ignoredDelete: letter === 'D' });
  }
  return map;
}

export class ScmView {
  /**
   * @param {object} hooks
   * @param {()=>({path:string}|null)} hooks.getFolder
   * @param {(p:string)=>any} hooks.openFile
   * @param {(item:any)=>any} hooks.openDiff
   * @param {(task:any)=>Promise<any>} hooks.runTask
   * @param {(m:string)=>void} hooks.setMessage
   * @param {(st:any)=>void} hooks.onStatus
   * @param {()=>Promise<boolean>} hooks.saveAll
   */
  constructor(hooks) {
    this.hooks = hooks;
    this.st = null;
    this.timer = null;
    this.busy = false;
    this.collapsed = new Set();
    this.list = $('scm-list');
    this.msg = $('scm-message');
    $('scm-refresh').addEventListener('click', () => this.refresh());
    $('scm-commit').addEventListener('click', () => this.commit());
    $('scm-more').addEventListener('click', (e) => this.moreMenu(e.currentTarget));
    $('scm-pull').addEventListener('click', () => this.remote('pull'));
    $('scm-push').addEventListener('click', () => this.remote('push'));
    $('scm-init').addEventListener('click', () => this.init());
    this.msg.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        this.commit();
      }
    });
    this.msg.addEventListener('input', () => this.autosize());
  }

  autosize() {
    this.msg.style.height = 'auto';
    this.msg.style.height = Math.min(200, this.msg.scrollHeight + 2) + 'px';
  }

  get root() {
    return this.st && this.st.root;
  }

  /** 延遲重新整理（存檔、檔案操作後呼叫） */
  schedule(ms = 400) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.refresh(), ms);
  }

  async refresh() {
    const folder = this.hooks.getFolder();
    if (!folder) {
      this.st = null;
      this.render();
      this.hooks.onStatus(null);
      return null;
    }
    try {
      this.st = await fvs.git('status', { dir: folder.path });
    } catch (e) {
      this.st = { root: null, error: e.message };
    }
    this.render();
    this.hooks.onStatus(this.st);
    return this.st;
  }

  async run(name, args, okMsg) {
    try {
      const r = await fvs.git(name, { root: this.root, ...args });
      if (okMsg) this.hooks.setMessage(okMsg);
      return r ?? true;
    } catch (e) {
      await fvs.ask({ type: 'error', buttons: ['確定'], message: 'Git 操作失敗', detail: cleanGitError(e.message) });
      return null;
    } finally {
      await this.refresh();
    }
  }

  render() {
    const st = this.st;
    const noRepo = !st || !st.root;
    $('scm-empty').classList.toggle('hidden', !noRepo);
    $('scm-body').classList.toggle('hidden', noRepo);
    const badge = $('ab-scm-badge');
    if (noRepo) {
      const folder = this.hooks.getFolder();
      $('scm-empty-text').textContent = !folder
        ? '尚未開啟資料夾'
        : st && st.version === ''
          ? '找不到 git 指令。請先安裝 Git（macOS 可執行 xcode-select --install），再重新整理。'
          : st && st.error
            ? cleanGitError(st.error)
            : '目前的資料夾不是 Git 存放庫。';
      $('scm-init').classList.toggle('hidden', !folder || (st && st.version === ''));
      badge.classList.add('hidden');
      this.list.replaceChildren();
      return;
    }
    const g = groupFiles(st.files);
    const total = g.conflicts.length + g.staged.length + g.changes.length;
    badge.textContent = total > 99 ? '99+' : String(total);
    badge.classList.toggle('hidden', !total);
    const br = st.detached ? `(${(st.oid || '').slice(0, 7)})` : st.branch || '';
    $('scm-commit').innerHTML = `<i class="codicon codicon-check"></i> 提交${br ? ` <span class="dim">(${esc(br)})</span>` : ''}`;
    this.msg.placeholder = `訊息（${navigator.platform.startsWith('Mac') ? '⌘' : 'Ctrl+'}Enter 提交「${br}」）`;
    if (st.merging && !this.msg.value && st.mergeMessage) this.msg.value = st.mergeMessage.replace(/^#.*$/gm, '').trim();
    $('scm-state').textContent = st.merging ? '合併進行中：解決衝突後暫存並提交' : st.rebasing ? '變基進行中：請在終端機完成 git rebase --continue' : '';
    $('scm-state').classList.toggle('hidden', !st.merging && !st.rebasing);
    $('scm-sync-info').textContent = st.upstream ? `${st.behind ? `↓${st.behind} ` : ''}${st.ahead ? `↑${st.ahead}` : ''}`.trim() : '';

    this.list.replaceChildren();
    const section = (key, title, items, actions) => {
      if (!items.length) return;
      const head = document.createElement('div');
      head.className = 'scm-section' + (this.collapsed.has(key) ? ' collapsed' : '');
      head.innerHTML = `<i class="codicon codicon-chevron-down chev"></i><span class="scm-section-title">${title}</span><span class="scm-actions"></span><span class="pill">${items.length}</span>`;
      const acts = head.querySelector('.scm-actions');
      for (const a of actions) acts.appendChild(this.iconButton(a.icon, a.title, a.run));
      head.addEventListener('click', () => {
        if (this.collapsed.has(key)) this.collapsed.delete(key);
        else this.collapsed.add(key);
        this.render();
      });
      this.list.appendChild(head);
      if (this.collapsed.has(key)) return;
      for (const it of items) this.list.appendChild(this.row(it));
    };
    section('conflict', '合併衝突', g.conflicts, [{ icon: 'add', title: '全部暫存（標記為已解決）', run: () => this.stage(g.conflicts) }]);
    section('staged', '暫存的變更', g.staged, [{ icon: 'remove', title: '全部取消暫存', run: () => this.unstage(g.staged) }]);
    section('changes', '變更', g.changes, [
      { icon: 'discard', title: '全部捨棄', run: () => this.discard(g.changes) },
      { icon: 'add', title: '全部暫存', run: () => this.stage(g.changes) },
    ]);
    if (!total) {
      const d = document.createElement('div');
      d.className = 'scm-clean';
      d.textContent = '沒有變更';
      this.list.appendChild(d);
    }
  }

  iconButton(icon, title, run) {
    const b = document.createElement('button');
    b.className = 'icon-btn';
    b.title = title;
    b.innerHTML = `<i class="codicon codicon-${icon}"></i>`;
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      run();
    });
    return b;
  }

  row(it) {
    const el = document.createElement('div');
    el.className = 'scm-row';
    el.title = `${it.rel}${it.orig ? `（原為 ${it.orig}）` : ''} · ${(LETTER[it.letter] || [it.letter])[0]}`;
    const ic = iconFor(basename(it.path), 'file');
    const dir = it.rel.includes('/') ? it.rel.slice(0, it.rel.lastIndexOf('/')) : '';
    const cls = (LETTER[it.letter] || ['', 'm'])[1];
    el.innerHTML = `<span class="tree-icon">${ic}</span><span class="scm-name ${it.letter === 'D' ? 'deleted' : ''}">${esc(basename(it.path))}</span><span class="scm-dir">${esc(dir)}</span><span class="scm-actions"></span><span class="scm-letter git-${cls}">${esc(it.letter === '?' ? 'U' : it.letter === 'U' ? '!' : it.letter)}</span>`;
    const acts = el.querySelector('.scm-actions');
    if (it.letter !== 'D') acts.appendChild(this.iconButton('go-to-file', '開啟檔案', () => this.hooks.openFile(it.path)));
    if (it.group === 'staged') acts.appendChild(this.iconButton('remove', '取消暫存', () => this.unstage([it])));
    else {
      if (it.group === 'changes') acts.appendChild(this.iconButton('discard', '捨棄變更', () => this.discard([it])));
      acts.appendChild(this.iconButton('add', it.conflict ? '暫存（標記為已解決）' : '暫存變更', () => this.stage([it])));
    }
    el.addEventListener('click', () => (it.conflict || it.untracked ? this.hooks.openFile(it.path) : this.hooks.openDiff(it)));
    el.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      this.rowMenu(it);
    });
    return el;
  }

  async rowMenu(it) {
    const items = [
      ...(it.untracked || it.conflict ? [] : [{ id: 'diff', label: '開啟變更' }]),
      ...(it.letter === 'D' ? [] : [{ id: 'open', label: '開啟檔案' }]),
      { type: 'separator' },
      ...(it.group === 'staged' ? [{ id: 'unstage', label: '取消暫存' }] : [{ id: 'stage', label: '暫存變更' }]),
      ...(it.group === 'changes' ? [{ id: 'discard', label: '捨棄變更' }] : []),
      { type: 'separator' },
      { id: 'history', label: '檔案歷程記錄' },
      { id: 'copy', label: '複製相對路徑' },
      { id: 'reveal', label: '在 Finder／檔案總管中顯示' },
    ];
    const id = await fvs.popupMenu(items);
    if (id === 'diff') this.hooks.openDiff(it);
    else if (id === 'open') this.hooks.openFile(it.path);
    else if (id === 'stage') this.stage([it]);
    else if (id === 'unstage') this.unstage([it]);
    else if (id === 'discard') this.discard([it]);
    else if (id === 'history') this.history(it.path);
    else if (id === 'copy') fvs.copyText(it.rel);
    else if (id === 'reveal') fvs.reveal(it.path);
  }

  stage(items) {
    return this.run('stage', { files: items.map((i) => i.path) });
  }

  unstage(items) {
    return this.run('unstage', { files: items.map((i) => i.path) });
  }

  async discard(items) {
    if (!items.length) return;
    const untracked = items.filter((i) => i.untracked || i.x === 'A').length;
    const detail = [
      items.length === 1 ? `「${items[0].rel}」` : `${items.length} 個檔案`,
      '的變更會還原成最後一次暫存或提交的內容，無法復原。',
      untracked ? `\n其中 ${untracked} 個新檔案會移到垃圾桶。` : '',
    ].join('');
    const c = await fvs.ask({ type: 'warning', buttons: ['捨棄', '取消'], cancelId: 1, defaultId: 1, message: '確定要捨棄變更嗎？', detail });
    if (c !== 0) return;
    await this.run('discard', { items: items.map((i) => ({ path: i.path, untracked: !!i.untracked, x: i.x })) }, '已捨棄變更');
    this.hooks.onDiscarded && this.hooks.onDiscarded(items.map((i) => i.path));
  }

  async commit({ amend = false } = {}) {
    if (!this.root) return;
    await this.hooks.saveAll();
    await this.refresh();
    const g = groupFiles(this.st.files);
    let message = this.msg.value.trim();
    if (amend && !message) message = await fvs.git('lastMessage', { root: this.root });
    if (!message) {
      this.msg.focus();
      this.hooks.setMessage('請先輸入提交訊息');
      return;
    }
    if (g.conflicts.length) {
      await fvs.ask({ type: 'warning', buttons: ['確定'], message: '還有合併衝突', detail: '請先解決衝突並暫存這些檔案，再提交。' });
      return;
    }
    let all = false;
    if (!g.staged.length && !amend) {
      const tracked = g.changes.filter((c) => !c.untracked);
      if (!g.changes.length) {
        this.hooks.setMessage('沒有要提交的變更');
        return;
      }
      const c = await fvs.ask({
        type: 'question',
        buttons: ['全部暫存並提交', '取消'],
        cancelId: 1,
        message: '沒有暫存的變更',
        detail: '要把所有變更（包含新檔案）暫存後直接提交嗎？',
      });
      if (c !== 0) return;
      if (tracked.length !== g.changes.length) {
        if (!(await this.run('stage', { files: g.changes.map((i) => i.path) }))) return;
      } else all = true;
    }
    const r = await this.run('commit', { message, opts: { amend, all } });
    if (r) {
      this.msg.value = '';
      this.autosize();
      this.hooks.setMessage(amend ? '已修改上一次提交' : '已提交');
    }
  }

  async remote(op) {
    if (!this.root) return;
    const cmd = await fvs.git('remoteCommand', { root: this.root, op }).catch(() => null);
    if (!cmd) {
      const st = this.st;
      const msg = op === 'push' && st && !st.branch ? '目前不在分支上（detached HEAD），無法推送' : op === 'push' ? '這個存放庫沒有設定遠端（git remote add origin <網址>）' : '目前分支沒有追蹤的上游分支，請先推送';
      await fvs.ask({ type: 'info', buttons: ['確定'], message: msg });
      return;
    }
    const label = { pull: '拉取', push: '推送', fetch: '擷取', sync: '同步' }[op];
    $('scm-sync-info').textContent = `${label}中…`;
    const r = await this.hooks.runTask({ id: `git:${op}`, label: `Git ${label}`, cmd, cwd: this.root, group: 'git', env: { GIT_TERMINAL_PROMPT: '0' } });
    await this.refresh();
    if (r && r.code !== 0) {
      this.hooks.setMessage(`Git ${label}失敗：若需要輸入帳號密碼，請在終端機執行一次 ${cmd}`);
    } else if (r) this.hooks.setMessage(`Git ${label}完成`);
    this.hooks.onRemoteDone && this.hooks.onRemoteDone(op);
  }

  async init() {
    const folder = this.hooks.getFolder();
    if (!folder) return;
    try {
      await fvs.git('init', { dir: folder.path });
      this.hooks.setMessage('已初始化 Git 存放庫');
    } catch (e) {
      await fvs.ask({ type: 'error', buttons: ['確定'], message: '初始化失敗', detail: e.message });
    }
    await this.refresh();
  }

  async moreMenu(anchor) {
    if (!this.root) return;
    const g = groupFiles(this.st.files);
    showPopup(anchor, [
      { label: '提交', hint: '⌘Enter', action: () => this.commit() },
      { label: '修改上一次提交（amend）', action: () => this.commit({ amend: true }) },
      { sep: true },
      { label: '拉取', action: () => this.remote('pull') },
      { label: '推送', action: () => this.remote('push') },
      { label: '擷取', action: () => this.remote('fetch') },
      { label: '同步（拉取後推送）', action: () => this.remote('sync') },
      { sep: true },
      { label: '切換分支…', action: () => this.pickBranch() },
      { label: '建立分支…', action: () => this.createBranch() },
      { sep: true },
      { label: '全部暫存', action: () => this.stage([...g.changes, ...g.conflicts]) },
      { label: '全部取消暫存', action: () => this.unstage(g.staged) },
      { label: '全部捨棄', action: () => this.discard(g.changes) },
      { sep: true },
      { label: '提交歷程記錄', action: () => this.history(null) },
    ]);
  }

  async pickBranch() {
    if (!this.root) return;
    const list = await fvs.git('branches', { root: this.root }).catch(() => []);
    const options = [
      { value: '+new', label: '＋ 建立新分支…' },
      ...list.filter((b) => !b.remote).map((b) => ({ value: b.name, label: `${b.current ? '● ' : ''}${b.name}`, desc: `${b.upstream ? `↔ ${b.upstream} · ` : ''}${b.date}` })),
      ...list.filter((b) => b.remote).map((b) => ({ value: 'remote:' + b.name, label: b.name, desc: `遠端分支 · ${b.date}` })),
    ];
    const cur = list.find((b) => b.current);
    const r = await openDialog({
      title: '切換分支',
      okLabel: '切換',
      fields: [{ id: 'branch', type: 'list', options, value: cur ? cur.name : '' }],
    });
    if (!r || !r.branch) return;
    if (r.branch === '+new') return this.createBranch();
    if (cur && r.branch === cur.name) return;
    await this.hooks.saveAll();
    if (r.branch.startsWith('remote:')) {
      const remoteName = r.branch.slice(7);
      const local = remoteName.slice(remoteName.indexOf('/') + 1);
      if (list.some((b) => !b.remote && b.name === local)) await this.run('checkout', { name: local }, `已切換到 ${local}`);
      else await this.run('checkout', { name: local, opts: { create: true, track: remoteName } }, `已建立並切換到 ${local}`);
    } else await this.run('checkout', { name: r.branch }, `已切換到 ${r.branch}`);
    this.hooks.onCheckout && this.hooks.onCheckout();
  }

  async createBranch() {
    if (!this.root) return;
    const name = await prompt('建立分支', '分支名稱', '', {
      validate: (v) => (!v.trim() ? '請輸入名稱' : /[\s~^:?*[\\]|\.\.|@\{|\/$|^\/|\.lock$/.test(v.trim()) ? '名稱含有不允許的字元' : null),
    });
    if (!name) return;
    await this.run('checkout', { name: name.trim(), opts: { create: true } }, `已建立並切換到 ${name.trim()}`);
    this.hooks.onCheckout && this.hooks.onCheckout();
  }

  async history(file) {
    if (!this.root) return;
    const list = await fvs.git('log', { root: this.root, opts: { file, max: 200 } }).catch(() => []);
    if (!list.length) {
      this.hooks.setMessage('沒有提交記錄');
      return;
    }
    const r = await openDialog({
      title: file ? `歷程記錄：${basename(file)}` : '提交歷程記錄',
      okLabel: file ? '與目前檔案比較' : '關閉',
      fields: [{ id: 'c', type: 'list', options: list.map((c) => ({ value: c.hash, label: `${c.short}  ${c.subject}`, desc: `${c.author} · ${c.date}` })), value: list[0].hash }],
    });
    if (r && r.c && file) this.hooks.openDiff({ path: file, rel: file, ref: r.c, refLabel: list.find((c) => c.hash === r.c).short });
  }
}

/** git 的英文錯誤訊息轉成較好懂的說明 */
export function cleanGitError(msg) {
  const m = String(msg || '');
  if (/Please tell me who you are|user\.email/.test(m)) return '尚未設定提交者名稱與 Email。請在終端機執行：\ngit config --global user.name "你的名字"\ngit config --global user.email "you@example.com"';
  if (/would be overwritten by checkout|Your local changes/.test(m)) return '有尚未提交的變更會被覆蓋，請先提交或捨棄後再切換分支。\n\n' + m;
  if (/not a git repository/.test(m)) return '目前的資料夾不是 Git 存放庫。';
  if (/nothing to commit/.test(m)) return '沒有要提交的變更。';
  if (/Authentication failed|could not read Username|terminal prompts disabled/.test(m)) return '需要登入遠端存放庫。請在終端機執行一次相同的 git 指令輸入帳號密碼（之後會記住）。\n\n' + m;
  return m;
}
