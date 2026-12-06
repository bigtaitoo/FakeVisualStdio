'use strict';
/**
 * Git 整合：直接呼叫系統的 git 指令
 * - 狀態（porcelain v2）、暫存、取消暫存、捨棄、提交、分支
 * - 取得 HEAD／暫存區版本的檔案內容（依工作檔的編碼解碼，Big5 也能正確比較）
 * 拉取、推送、擷取由前端用建置工作的機制執行，輸出顯示在「輸出」分頁。
 */
const { execFile } = require('child_process');
const fs = require('fs/promises');
const path = require('path');
const enc = require('./encoding');

const isWin = process.platform === 'win32';

/** git 指令執行環境：關閉互動提示與分頁器，訊息固定英文以便解析 */
function gitEnv() {
  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_PAGER: 'cat', LC_ALL: 'C', LANG: 'C' };
  delete env.ELECTRON_RUN_AS_NODE;
  return env;
}

/**
 * 執行 git
 * @returns {Promise<{stdout:Buffer|string, stderr:string}>}
 */
function git(cwd, args, { buffer = false, input = null, okCodes = [0] } = {}) {
  return new Promise((resolve, reject) => {
    const child = execFile(
      'git',
      ['-c', 'core.quotepath=off', '-c', 'color.ui=false', ...args],
      { cwd, env: gitEnv(), encoding: buffer ? 'buffer' : 'utf8', maxBuffer: 64 * 1024 * 1024, windowsHide: true },
      (err, stdout, stderr) => {
        const code = err ? (typeof err.code === 'number' ? err.code : -1) : 0;
        if (err && err.code === 'ENOENT') return reject(Object.assign(new Error('找不到 git 指令，請先安裝 Git'), { code: 'NOGIT' }));
        if (!okCodes.includes(code)) {
          const msg = String(stderr || '').trim() || String(err && err.message);
          return reject(Object.assign(new Error(msg), { gitCode: code }));
        }
        resolve({ stdout, stderr: String(stderr || ''), code });
      }
    );
    if (input != null) child.stdin.end(input);
  });
}

let gitVersion = null;
async function available() {
  if (gitVersion !== null) return gitVersion;
  try {
    const r = await git(process.cwd(), ['--version']);
    gitVersion = String(r.stdout).trim();
  } catch {
    gitVersion = '';
  }
  return gitVersion;
}

/** 找出資料夾所在的存放庫根目錄；不是存放庫則回傳 null */
async function rootOf(dir) {
  try {
    const r = await git(dir, ['rev-parse', '--show-toplevel']);
    let root = String(r.stdout).trim();
    if (isWin) root = root.replace(/\//g, '\\');
    return root || null;
  } catch {
    return null;
  }
}

/**
 * 解析 git status --porcelain=v2 --branch -z
 * @param {string} out
 * @param {string} root
 */
function parseStatus(out, root) {
  const res = { branch: null, oid: null, upstream: null, ahead: 0, behind: 0, detached: false, files: [] };
  const parts = out.split('\0');
  const abs = (rel) => path.join(root, isWin ? rel.replace(/\//g, '\\') : rel);
  for (let i = 0; i < parts.length; i++) {
    const line = parts[i];
    if (!line) continue;
    if (line.startsWith('# ')) {
      const [, key, ...rest] = line.split(' ');
      const val = rest.join(' ');
      if (key === 'branch.oid') res.oid = val === '(initial)' ? null : val;
      else if (key === 'branch.head') {
        if (val === '(detached)') res.detached = true;
        else res.branch = val;
      } else if (key === 'branch.upstream') res.upstream = val;
      else if (key === 'branch.ab') {
        const m = val.match(/\+(\d+) -(\d+)/);
        if (m) {
          res.ahead = +m[1];
          res.behind = +m[2];
        }
      }
      continue;
    }
    const kind = line[0];
    if (kind === '1') {
      // 1 XY sub mH mI mW hH hI path
      const f = line.split(' ');
      const rel = f.slice(8).join(' ');
      res.files.push({ rel, path: abs(rel), x: f[1][0], y: f[1][1] });
    } else if (kind === '2') {
      // 2 XY sub mH mI mW hH hI Xscore path \0 origPath
      const f = line.split(' ');
      const rel = f.slice(9).join(' ');
      const orig = parts[++i];
      res.files.push({ rel, path: abs(rel), x: f[1][0], y: f[1][1], orig, origPath: abs(orig) });
    } else if (kind === 'u') {
      // u XY sub m1 m2 m3 mW h1 h2 h3 path
      const f = line.split(' ');
      const rel = f.slice(10).join(' ');
      res.files.push({ rel, path: abs(rel), x: f[1][0], y: f[1][1], conflict: true });
    } else if (kind === '?') {
      const rel = line.slice(2);
      res.files.push({ rel, path: abs(rel), x: '?', y: '?', untracked: true });
    }
  }
  return res;
}

async function status(dir) {
  const root = await rootOf(dir);
  if (!root) return { root: null, version: await available() };
  const r = await git(root, ['status', '--porcelain=v2', '--branch', '-z', '--untracked-files=all']);
  const st = parseStatus(String(r.stdout), root);
  // 進行中的合併／變基
  const gitDir = String((await git(root, ['rev-parse', '--git-dir'])).stdout).trim();
  const gd = path.isAbsolute(gitDir) ? gitDir : path.join(root, gitDir);
  const exists = async (p) => !!(await fs.stat(path.join(gd, p)).catch(() => null));
  st.merging = await exists('MERGE_HEAD');
  st.rebasing = (await exists('rebase-merge')) || (await exists('rebase-apply'));
  if (st.merging) st.mergeMessage = await fs.readFile(path.join(gd, 'MERGE_MSG'), 'utf8').catch(() => '');
  return { root, ...st };
}

function relOf(root, p) {
  return path.relative(root, p).split(path.sep).join('/');
}

/**
 * 取得某版本的檔案內容
 * @param {string} root
 * @param {string} file 絕對路徑
 * @param {'HEAD'|'INDEX'|string} ref
 * @param {string} [encoding] 以這個編碼解碼（通常是工作檔的編碼）
 */
async function show(root, file, ref = 'HEAD', encoding) {
  const rel = relOf(root, file);
  const spec = ref === 'INDEX' ? `:${rel}` : `${ref}:${rel}`;
  let buf;
  try {
    buf = (await git(root, ['show', spec], { buffer: true })).stdout;
  } catch {
    return { exists: false, text: '' };
  }
  if (enc.looksBinary(buf)) return { exists: true, binary: true, text: '' };
  const r = encoding && enc.isEncodingSupported(encoding) ? enc.decodeFile(buf, encoding) : enc.decodeFile(buf);
  return { exists: true, text: r.text, encoding: r.encoding, eol: r.eol };
}

const chunk = (arr, n = 200) => {
  const out = [];
  for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
  return out;
};

async function stage(root, files) {
  for (const c of chunk(files.map((f) => relOf(root, f)))) await git(root, ['add', '-A', '--', ...c]);
}

async function unstage(root, files) {
  const hasHead = await git(root, ['rev-parse', '--verify', 'HEAD']).then(() => true, () => false);
  for (const c of chunk(files.map((f) => relOf(root, f)))) {
    if (hasHead) await git(root, ['reset', '-q', 'HEAD', '--', ...c]);
    else await git(root, ['rm', '-q', '--cached', '-r', '--', ...c]);
  }
}

/**
 * 捨棄工作樹的變更
 * @param {{path:string, untracked?:boolean, x?:string}[]} items
 * @param {(p:string)=>Promise<void>} trash 未追蹤檔案移到垃圾桶
 */
async function discard(root, items, trash) {
  const tracked = items.filter((i) => !i.untracked && i.x !== 'A');
  const added = items.filter((i) => !i.untracked && i.x === 'A');
  const untracked = items.filter((i) => i.untracked);
  for (const c of chunk(tracked.map((i) => relOf(root, i.path)))) await git(root, ['checkout', '--', ...c]);
  // 新增（已暫存）的檔案：取消暫存後移到垃圾桶
  if (added.length) await unstage(root, added.map((i) => i.path));
  for (const i of [...untracked, ...added]) await trash(i.path);
}

async function commit(root, message, { amend = false, all = false, signoff = false } = {}) {
  const args = ['commit', '-F', '-'];
  if (amend) args.push('--amend');
  if (all) args.push('-a');
  if (signoff) args.push('-s');
  const r = await git(root, args, { input: message });
  return String(r.stdout).trim();
}

async function lastCommitMessage(root) {
  try {
    return String((await git(root, ['log', '-1', '--format=%B'])).stdout).trim();
  } catch {
    return '';
  }
}

async function branches(root) {
  const r = await git(root, ['for-each-ref', '--sort=-committerdate', '--format=%(refname)%00%(refname:short)%00%(HEAD)%00%(upstream:short)%00%(committerdate:relative)', 'refs/heads', 'refs/remotes']);
  const out = [];
  for (const line of String(r.stdout).split('\n')) {
    if (!line) continue;
    const [ref, name, head, upstream, date] = line.split('\0');
    if (ref.endsWith('/HEAD')) continue;
    out.push({ name, remote: ref.startsWith('refs/remotes/'), current: head === '*', upstream, date });
  }
  return out;
}

async function checkout(root, name, { create = false, track = null } = {}) {
  if (create) await git(root, ['checkout', '-b', name, ...(track ? [track] : [])]);
  else if (track) await git(root, ['checkout', '--track', track]);
  else await git(root, ['checkout', name]);
}

async function init(dir) {
  await git(dir, ['init']);
  return rootOf(dir);
}

async function remotes(root) {
  const r = await git(root, ['remote']);
  return String(r.stdout).split('\n').filter(Boolean);
}

async function log(root, { file = null, max = 100 } = {}) {
  const args = ['log', `-n${max}`, '--format=%H%x00%h%x00%an%x00%ad%x00%s', '--date=format:%Y-%m-%d %H:%M'];
  if (file) args.push('--follow', '--', relOf(root, file));
  try {
    const r = await git(root, args);
    return String(r.stdout)
      .split('\n')
      .filter(Boolean)
      .map((l) => {
        const [hash, short, author, date, subject] = l.split('\0');
        return { hash, short, author, date, subject };
      });
  } catch {
    return [];
  }
}

/** 拉取／推送／擷取的指令（交給工作執行器，輸出顯示在面板） */
async function remoteCommand(root, op) {
  const st = await status(root);
  const q = (s) => (isWin ? `"${s}"` : `'${String(s).replace(/'/g, "'\\''")}'`);
  if (op === 'fetch') return 'git fetch --all --prune';
  if (op === 'pull') return st.upstream ? 'git pull --no-rebase' : null;
  if (op === 'push') {
    if (st.upstream) return 'git push';
    const rs = await remotes(root);
    if (!rs.length || !st.branch) return null;
    return `git push -u ${q(rs.includes('origin') ? 'origin' : rs[0])} ${q(st.branch)}`;
  }
  if (op === 'sync') return st.upstream ? 'git pull --no-rebase && git push' : null;
  return null;
}

module.exports = { available, rootOf, status, parseStatus, show, stage, unstage, discard, commit, lastCommitMessage, branches, checkout, init, log, remotes, remoteCommand, relOf };
