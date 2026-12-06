'use strict';
/**
 * 終端機與工作執行
 * - 終端機：node-pty 開登入 shell（macOS：zsh -l，Windows：PowerShell），完整支援互動、色彩
 * - 沒有 node-pty（例如安裝失敗）時，改用一般管線（可執行指令，但互動與色彩有限）
 * - 建置類工作：一般子行程，輸出串流給前端，結束時解析錯誤清單
 */
const { spawn } = require('child_process');
const os = require('os');
const path = require('path');
const { parseProblems, stripAnsi } = require('../shared/problems');

let pty = null;
let ptyError = null;
try {
  pty = require('node-pty');
} catch (e) {
  ptyError = e.message;
}

// macOS：node-pty 的 spawn-helper 必須可執行（npm 安裝或打包後有時會遺失執行權限）
if (pty && process.platform === 'darwin') {
  try {
    const fs = require('fs');
    const dir = path.dirname(require.resolve('node-pty/package.json')).replace('app.asar', 'app.asar.unpacked');
    for (const sub of ['build/Release', `prebuilds/darwin-${process.arch}`]) {
      const helper = path.join(dir, sub, 'spawn-helper');
      if (fs.existsSync(helper) && !(fs.statSync(helper).mode & 0o111)) fs.chmodSync(helper, 0o755);
    }
  } catch {
    /* 無法修改權限：開終端機時若失敗會改用一般管線 */
  }
}

const isWin = process.platform === 'win32';

function shellInfo() {
  if (isWin) {
    // 互動終端機用 PowerShell；執行指令用 cmd.exe（&&、引號規則與一般 Windows 指令相同）
    return { shell: 'powershell.exe', loginArgs: ['-NoLogo'], cmdShell: process.env.ComSpec || 'cmd.exe', cmdArgs: (c) => ['/d', '/s', '/c', c] };
  }
  const sh = process.env.SHELL || (process.platform === 'darwin' ? '/bin/zsh' : '/bin/bash');
  return { shell: sh, loginArgs: ['-l'], cmdShell: sh, cmdArgs: (c) => ['-lc', c] };
}

function cleanEnv(extra = {}) {
  const env = { ...process.env, ...extra };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.ELECTRON_NO_ATTACH_CONSOLE;
  env.TERM = 'xterm-256color';
  env.COLORTERM = 'truecolor';
  if (!env.LANG) env.LANG = 'zh_TW.UTF-8';
  return env;
}

/** 結束整個行程群組（避免 npm start 底下的 node 留著） */
function killTree(child) {
  if (!child || child.exitCode !== null) return;
  try {
    if (isWin) spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true });
    else process.kill(-child.pid, 'SIGTERM');
  } catch {
    try {
      child.kill('SIGTERM');
    } catch {
      /* 已結束 */
    }
  }
}

class TerminalManager {
  /** @param {(channel:string, data:any)=>void} send */
  constructor(send) {
    this.send = send;
    this.terms = new Map();
    this.tasks = new Map();
    this.seq = 0;
  }

  info() {
    return { pty: !!pty, ptyError, shell: shellInfo().shell, platform: process.platform };
  }

  /**
   * 開終端機；指定 cmd 時執行該指令（執行完保留分頁顯示結束代碼）
   * @returns {{id:string, pty:boolean, title:string}}
   */
  create({ cwd, cols = 100, rows = 30, cmd, title, matchProblems }) {
    const id = `t${++this.seq}`;
    const info = shellInfo();
    const shell = cmd ? info.cmdShell : info.shell;
    const args = cmd ? info.cmdArgs(cmd) : info.loginArgs;
    const dir = cwd || os.homedir();
    const t = { id, buffer: '', cwd: dir, matchProblems, cmd };
    let ptyProc = null;
    if (pty) {
      try {
        ptyProc = pty.spawn(shell, args, { name: 'xterm-256color', cols, rows, cwd: dir, env: cleanEnv(), useConpty: isWin });
      } catch (e) {
        ptyError = e.message;
        pty = null; // 之後都改用一般管線
      }
    }
    if (ptyProc) {
      t.proc = ptyProc;
      t.proc.onData((d) => {
        this.send('term:data', { id, data: d });
        if (matchProblems && t.buffer.length < 2_000_000) t.buffer += d;
      });
      t.proc.onExit(({ exitCode }) => this.onExit(t, exitCode));
    } else {
      // 沒有 node-pty：一般管線
      t.proc = spawn(shell, cmd ? args : isWin ? [] : ['-i'], { cwd: dir, env: cleanEnv({ FORCE_COLOR: '1' }), windowsHide: true, detached: !isWin });
      const onOut = (b) => {
        const d = b.toString('utf8').replace(/\r?\n/g, '\r\n');
        this.send('term:data', { id, data: d });
        if (matchProblems && t.buffer.length < 2_000_000) t.buffer += d;
      };
      t.proc.stdout.on('data', onOut);
      t.proc.stderr.on('data', onOut);
      t.proc.on('error', (e) => this.send('term:data', { id, data: `\r\n無法啟動：${e.message}\r\n` }));
      t.proc.on('close', (code) => this.onExit(t, code));
      t.pipe = true;
    }
    this.terms.set(id, t);
    return { id, pty: !!pty, title: title || (cmd ? cmd : path.basename(shell)) };
  }

  onExit(t, code) {
    const problems = t.matchProblems ? parseProblems(t.buffer, t.cwd) : null;
    t.exited = true;
    this.send('term:exit', { id: t.id, code, problems, cmd: t.cmd });
  }

  write(id, data) {
    const t = this.terms.get(id);
    if (!t || t.exited) return;
    if (t.pipe) {
      // 管線模式沒有回顯：自己把輸入顯示出來
      const shown = data.replace(/\r/g, '\r\n');
      this.send('term:data', { id, data: shown });
      t.proc.stdin.write(data.replace(/\r/g, '\n'));
    } else t.proc.write(data);
  }

  resize(id, cols, rows) {
    const t = this.terms.get(id);
    if (t && !t.pipe && !t.exited) {
      try {
        t.proc.resize(Math.max(2, cols), Math.max(1, rows));
      } catch {
        /* 已結束 */
      }
    }
  }

  kill(id) {
    const t = this.terms.get(id);
    if (!t) return;
    if (!t.exited) {
      try {
        if (t.pipe) killTree(t.proc);
        else t.proc.kill();
      } catch {
        /* 已結束 */
      }
    }
    this.terms.delete(id);
  }

  // ------------------------------------------------------------ 建置類工作（輸出面板）

  /**
   * @param {{id:string, cmd:string, cwd:string}} task
   */
  runTask(task) {
    const id = task.runId;
    const { cmdShell, cmdArgs } = shellInfo();
    const started = Date.now();
    let buffer = '';
    const child = spawn(isWin ? task.cmd : cmdShell, isWin ? [] : cmdArgs(task.cmd), {
      shell: isWin, // Windows：交給 cmd.exe 處理引號
      cwd: task.cwd,
      env: cleanEnv({ FORCE_COLOR: '1', DOTNET_CLI_FORCE_UTF8_ENCODING: '1', MSBUILDTERMINALLOGGER: 'off', DOTNET_NOLOGO: '1', ...(task.env || {}) }),
      windowsHide: true,
      detached: !isWin,
    });
    this.tasks.set(id, child);
    const onOut = (b) => {
      const d = b.toString('utf8');
      if (buffer.length < 5_000_000) buffer += d;
      this.send('task:data', { id, data: d.replace(/\r?\n/g, '\r\n') });
    };
    child.stdout.on('data', onOut);
    child.stderr.on('data', onOut);
    child.on('error', (e) => {
      const msg = e.code === 'ENOENT' ? `找不到指令（${task.cmd.split(' ')[0]}），請確認已安裝並在 PATH 中` : e.message;
      this.send('task:data', { id, data: `\r\n${msg}\r\n` });
    });
    child.on('close', (code, signal) => {
      this.tasks.delete(id);
      const problems = parseProblems(buffer, task.cwd);
      // 找不到指令（shell 回 127）時補一句說明
      let hint = null;
      if (code === 127 || /command not found|不是內部或外部命令|is not recognized/.test(stripAnsi(buffer))) {
        hint = `找不到「${task.cmd.split(' ')[0].replace(/['"]/g, '')}」，請確認已安裝，並能在終端機中執行。`;
      }
      this.send('task:exit', { id, code, signal, ms: Date.now() - started, problems, hint });
    });
    return { id };
  }

  stopTask(id) {
    const c = this.tasks.get(id);
    if (c) killTree(c);
  }

  killAll() {
    for (const id of [...this.terms.keys()]) this.kill(id);
    for (const c of this.tasks.values()) killTree(c);
    this.tasks.clear();
  }
}

module.exports = { TerminalManager };
