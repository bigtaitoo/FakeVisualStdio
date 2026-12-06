'use strict';
/**
 * 偵錯（Debug Adapter Protocol）
 * - DapClient：外部偵錯配接器（例如 .NET 用的 netcoredbg），以 stdio 溝通
 * - NodeAdapter：內建的 Node.js 偵錯，直接用 Chrome DevTools Protocol 連到 node --inspect-brk，
 *   對外提供與 DAP 相同的要求／事件，前端不必區分
 * - DebugManager：管理目前的偵錯工作階段，把事件轉給前端
 */
const { spawn, execFile } = require('child_process');
const { EventEmitter } = require('events');
const fs = require('fs');
const path = require('path');
const { pathToFileURL, fileURLToPath } = require('url');

const isWin = process.platform === 'win32';

// ====================================================================== 外部配接器

class DapClient extends EventEmitter {
  constructor(command, args, opts = {}) {
    super();
    this.seq = 0;
    this.pending = new Map();
    this.buffer = Buffer.alloc(0);
    this.proc = spawn(command, args, { cwd: opts.cwd, env: { ...process.env, ...(opts.env || {}) }, windowsHide: true });
    this.proc.on('error', (e) => this.emit('error', e));
    this.proc.on('exit', (code) => {
      for (const p of this.pending.values()) p.reject(new Error('偵錯配接器已結束'));
      this.pending.clear();
      this.emit('adapterExit', code);
    });
    this.proc.stdout.on('data', (c) => this.onData(c));
    this.proc.stderr.on('data', (c) => this.emit('log', c.toString('utf8')));
    this.proc.stdin.on('error', () => {});
  }

  onData(chunk) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    for (;;) {
      const he = this.buffer.indexOf('\r\n\r\n');
      if (he < 0) return;
      const m = /Content-Length:\s*(\d+)/i.exec(this.buffer.subarray(0, he).toString('ascii'));
      if (!m) {
        this.buffer = this.buffer.subarray(he + 4);
        continue;
      }
      const len = +m[1];
      if (this.buffer.length < he + 4 + len) return;
      let msg;
      try {
        msg = JSON.parse(this.buffer.subarray(he + 4, he + 4 + len).toString('utf8'));
      } catch {
        msg = null;
      }
      this.buffer = this.buffer.subarray(he + 4 + len);
      if (msg) this.dispatch(msg);
    }
  }

  dispatch(msg) {
    if (msg.type === 'response') {
      const p = this.pending.get(msg.request_seq);
      if (!p) return;
      this.pending.delete(msg.request_seq);
      if (msg.success) p.resolve(msg.body || {});
      else p.reject(new Error((msg.body && msg.body.error && msg.body.error.format) || msg.message || `${p.command} 失敗`));
    } else if (msg.type === 'event') {
      this.emit('event', msg.event, msg.body || {});
    } else if (msg.type === 'request') {
      // 配接器反向要求（runInTerminal 等）：目前不支援
      this.write({ type: 'response', request_seq: msg.seq, command: msg.command, success: false, message: '不支援' });
    }
  }

  write(msg) {
    msg.seq = ++this.seq;
    const body = Buffer.from(JSON.stringify(msg), 'utf8');
    if (!this.proc.stdin.writable) return msg.seq;
    this.proc.stdin.write(`Content-Length: ${body.length}\r\n\r\n`);
    this.proc.stdin.write(body);
    return msg.seq;
  }

  request(command, args = {}) {
    return new Promise((resolve, reject) => {
      const seq = this.write({ type: 'request', command, arguments: args });
      this.pending.set(seq, { resolve, reject, command });
    });
  }

  kill() {
    try {
      this.proc.kill();
    } catch {
      /* 已結束 */
    }
  }
}

// ====================================================================== 內建 Node.js 偵錯

const INSPECTOR_NOISE = /^(Debugger listening on |For help, see: |Debugger attached\.|Waiting for the debugger to disconnect\.\.\.|Debugger ending on )/;

/** 檔案路徑 → CDP urlRegex（同時符合 file:// 網址（中文會被編碼）與一般路徑） */
function urlRegexFor(file) {
  const abs = path.resolve(file);
  const caseless = isWin || process.platform === 'darwin';
  const esc = (str, sepClass) => {
    let out = '';
    for (const ch of str) {
      if (sepClass && (ch === '/' || ch === '\\')) out += '[\\\\/]';
      else if (caseless && /[a-zA-Z]/.test(ch)) out += `[${ch.toLowerCase()}${ch.toUpperCase()}]`;
      else out += ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }
    return out;
  };
  const url = pathToFileURL(abs).href;
  return `^(?:${esc(url, false)}|${esc(abs, true)})$`;
}

function urlToPath(url) {
  if (!url) return null;
  if (url.startsWith('file:')) {
    try {
      return fileURLToPath(url);
    } catch {
      return null;
    }
  }
  if (path.isAbsolute(url)) return url;
  return null;
}

function formatValue(o, maxLen = 120) {
  if (!o) return 'undefined';
  switch (o.type) {
    case 'undefined':
      return 'undefined';
    case 'string':
      return JSON.stringify(o.value);
    case 'number':
    case 'boolean':
      return o.unserializableValue || String(o.value);
    case 'bigint':
      return o.unserializableValue || o.description;
    case 'symbol':
      return o.description;
    case 'function': {
      const d = (o.description || 'function').split('\n')[0];
      return d.length > maxLen ? d.slice(0, maxLen) + '…' : d;
    }
    case 'object': {
      if (o.subtype === 'null') return 'null';
      if (o.preview && o.preview.properties) {
        const pv = o.preview;
        const items = pv.properties.map((p) => {
          const v = p.type === 'string' ? JSON.stringify(p.value) : p.value === undefined ? p.subtype || p.type : p.value;
          return pv.subtype === 'array' ? v : `${p.name}: ${v}`;
        });
        let s = pv.subtype === 'array' ? `[${items.join(', ')}${pv.overflow ? ', …' : ''}]` : `{${items.join(', ')}${pv.overflow ? ', …' : ''}}`;
        if (pv.subtype === 'array') s = `${o.description} ${s}`;
        else if (o.className && o.className !== 'Object') s = `${o.className} ${s}`;
        return s.length > maxLen ? s.slice(0, maxLen) + '…' : s;
      }
      return o.description || o.className || 'Object';
    }
    default:
      return o.description || String(o.value);
  }
}

const SCOPE_NAMES = { local: '區域變數', closure: 'Closure', block: '區塊', global: '全域', script: 'Script', module: 'Module', catch: 'Catch', with: 'With', eval: 'Eval' };

class NodeAdapter extends EventEmitter {
  constructor() {
    super();
    this.ws = null;
    this.cdpSeq = 0;
    this.cdpPending = new Map();
    this.scripts = new Map(); // scriptId -> url
    this.bpIds = new Map(); // file -> [cdp breakpointId]
    this.bpInfo = new Map(); // cdp breakpointId -> {file, id}
    this.handles = new Map();
    this.handleSeq = 0;
    this.frames = [];
    this.paused = false;
    this.lastAction = null;
    this.entryHandled = false;
    this.stopOnEntry = false;
    this.terminated = false;
    this.dapBpSeq = 0;
  }

  // ---------------------------------------------------------------- CDP

  cdp(method, params = {}) {
    if (!this.ws || this.ws.readyState !== 1) return Promise.reject(new Error('偵錯連線已中斷'));
    const id = ++this.cdpSeq;
    return new Promise((resolve, reject) => {
      this.cdpPending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  onCdp(msg) {
    if (msg.id !== undefined) {
      const p = this.cdpPending.get(msg.id);
      if (!p) return;
      this.cdpPending.delete(msg.id);
      if (msg.error) p.reject(new Error(msg.error.message));
      else p.resolve(msg.result || {});
      return;
    }
    const prm = msg.params || {};
    switch (msg.method) {
      case 'Debugger.scriptParsed':
        if (prm.url) this.scripts.set(prm.scriptId, prm.url);
        break;
      case 'Debugger.paused':
        this.onPaused(prm);
        break;
      case 'Debugger.resumed':
        this.paused = false;
        this.handles.clear();
        this.emit('event', 'continued', { threadId: 1, allThreadsContinued: true });
        break;
      case 'Debugger.breakpointResolved': {
        const info = this.bpInfo.get(prm.breakpointId);
        if (info) this.emit('event', 'breakpoint', { reason: 'changed', breakpoint: { id: info.id, verified: true, line: prm.location.lineNumber + 1 } });
        break;
      }
      case 'Runtime.executionContextDestroyed':
        // 程式執行完畢：node 會等偵錯工具中斷連線才結束
        if (this.ws) setTimeout(() => this.closeWs(), 50);
        break;
      default:
        break;
    }
  }

  onPaused(prm) {
    this.paused = true;
    this.frames = prm.callFrames || [];
    this.handles.clear();
    // --inspect-brk 在程式第一行停下來：設定好中斷點後自動繼續
    if (!this.entryHandled) {
      this.entryHandled = true;
      if (!this.stopOnEntry && !(prm.hitBreakpoints && prm.hitBreakpoints.length)) {
        this.cdp('Debugger.resume').catch(() => {});
        return;
      }
      this.emit('event', 'stopped', { reason: prm.hitBreakpoints && prm.hitBreakpoints.length ? 'breakpoint' : 'entry', threadId: 1, allThreadsStopped: true });
      return;
    }
    let reason = 'pause';
    let text;
    if (prm.hitBreakpoints && prm.hitBreakpoints.length) reason = 'breakpoint';
    else if (prm.reason === 'exception' || prm.reason === 'promiseRejection') {
      reason = 'exception';
      text = prm.data && (prm.data.description || prm.data.value);
    } else if (this.lastAction === 'step') reason = 'step';
    else if (prm.reason === 'debugCommand' || prm.reason === 'other') reason = this.lastAction === 'pause' ? 'pause' : 'step';
    this.lastAction = null;
    const body = { reason, threadId: 1, allThreadsStopped: true };
    if (text) {
      body.text = text;
      body.description = '發生例外狀況';
    }
    this.emit('event', 'stopped', body);
  }

  closeWs() {
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        /* 已關閉 */
      }
    }
  }

  // ---------------------------------------------------------------- DAP 要求

  async request(command, args = {}) {
    const fn = this[`req_${command}`];
    if (!fn) throw new Error(`不支援的偵錯要求：${command}`);
    return fn.call(this, args);
  }

  req_initialize() {
    return {
      supportsConfigurationDoneRequest: true,
      supportsConditionalBreakpoints: true,
      supportsHitConditionalBreakpoints: false,
      supportsEvaluateForHovers: true,
      supportsTerminateRequest: true,
      exceptionBreakpointFilters: [
        { filter: 'all', label: '所有例外狀況', default: false },
        { filter: 'uncaught', label: '未處理的例外狀況', default: true },
      ],
    };
  }

  async req_launch(args) {
    this.stopOnEntry = !!args.stopOnEntry;
    const runtime = args.runtimeExecutable || 'node';
    const nodeArgs = [...(args.runtimeArgs || []), '--inspect-brk=127.0.0.1:0', args.program, ...(args.args || [])];
    const env = { ...process.env, ...(args.env || {}), FORCE_COLOR: '0' };
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.NODE_OPTIONS;
    this.proc = spawn(runtime, nodeArgs, { cwd: args.cwd || path.dirname(args.program), env, windowsHide: true });
    const wsUrl = await new Promise((resolve, reject) => {
      let errBuf = '';
      const timer = setTimeout(() => reject(new Error('Node.js 沒有回應偵錯連線（逾時）')), 15000);
      this.proc.on('error', (e) => {
        clearTimeout(timer);
        reject(e.code === 'ENOENT' ? new Error(`找不到 ${runtime}，請先安裝 Node.js`) : e);
      });
      this.proc.stderr.on('data', (c) => {
        const s = c.toString('utf8');
        errBuf += s;
        const m = /Debugger listening on (ws:\/\/\S+)/.exec(errBuf);
        if (m) {
          clearTimeout(timer);
          resolve(m[1]);
        }
        this.emitOutput(s, 'stderr');
      });
      this.proc.stdout.on('data', (c) => this.emitOutput(c.toString('utf8'), 'stdout'));
      this.proc.on('exit', (code) => {
        clearTimeout(timer);
        reject(new Error(`程式在偵錯開始前就結束了（代碼 ${code}）`));
      });
    });
    this.proc.removeAllListeners('exit');
    this.proc.on('exit', (code) => this.onExit(code));
    this.emit('event', 'process', { name: args.program, systemProcessId: this.proc.pid, startMethod: 'launch' });

    await new Promise((resolve, reject) => {
      const ws = new WebSocket(wsUrl);
      this.ws = ws;
      ws.onopen = () => resolve();
      ws.onerror = () => reject(new Error('無法連線到 Node.js 偵錯介面'));
      ws.onmessage = (e) => {
        try {
          this.onCdp(JSON.parse(typeof e.data === 'string' ? e.data : Buffer.from(e.data).toString('utf8')));
        } catch {
          /* 忽略 */
        }
      };
      ws.onclose = () => {
        for (const p of this.cdpPending.values()) p.reject(new Error('偵錯連線已中斷'));
        this.cdpPending.clear();
      };
    });
    await this.cdp('Runtime.enable');
    await this.cdp('Debugger.enable');
    await this.cdp('Debugger.setAsyncCallStackDepth', { maxDepth: 16 }).catch(() => {});
    this.emit('event', 'initialized', {});
    return {};
  }

  emitOutput(text, category) {
    const lines = text.split(/(?<=\n)/).filter((l) => !INSPECTOR_NOISE.test(l.trim()));
    if (!lines.length) return;
    const out = lines.join('');
    if (out.trim() === '' && !out.includes('\n')) return;
    if (/Waiting for the debugger to disconnect/.test(text)) this.closeWs();
    this.emit('event', 'output', { category, output: out });
  }

  onExit(code) {
    if (this.terminated) return;
    this.terminated = true;
    this.closeWs();
    this.emit('event', 'exited', { exitCode: code == null ? 0 : code });
    this.emit('event', 'terminated', {});
  }

  async req_setBreakpoints(args) {
    const file = args.source && args.source.path;
    const old = this.bpIds.get(file) || [];
    for (const id of old) {
      this.bpInfo.delete(id);
      await this.cdp('Debugger.removeBreakpoint', { breakpointId: id }).catch(() => {});
    }
    const ids = [];
    const result = [];
    for (const bp of args.breakpoints || []) {
      const dapId = ++this.dapBpSeq;
      try {
        const r = await this.cdp('Debugger.setBreakpointByUrl', {
          lineNumber: bp.line - 1,
          urlRegex: urlRegexFor(file),
          columnNumber: 0,
          condition: bp.condition || '',
        });
        ids.push(r.breakpointId);
        this.bpInfo.set(r.breakpointId, { file, id: dapId });
        const loc = r.locations && r.locations[0];
        result.push({ id: dapId, verified: !!loc, line: loc ? loc.lineNumber + 1 : bp.line });
      } catch (e) {
        result.push({ id: dapId, verified: false, line: bp.line, message: e.message });
      }
    }
    this.bpIds.set(file, ids);
    return { breakpoints: result };
  }

  async req_setExceptionBreakpoints(args) {
    const f = args.filters || [];
    const state = f.includes('all') ? 'all' : f.includes('uncaught') ? 'uncaught' : 'none';
    await this.cdp('Debugger.setPauseOnExceptions', { state });
    return {};
  }

  async req_configurationDone() {
    await this.cdp('Runtime.runIfWaitingForDebugger');
    return {};
  }

  req_threads() {
    return { threads: [{ id: 1, name: '主執行緒' }] };
  }

  handle(obj) {
    const id = ++this.handleSeq;
    this.handles.set(id, obj);
    return id;
  }

  req_stackTrace() {
    const frames = this.frames.map((f, i) => {
      const url = f.url || this.scripts.get(f.location.scriptId) || '';
      const p = urlToPath(url);
      const frame = {
        id: i + 1,
        name: f.functionName || '(anonymous)',
        line: f.location.lineNumber + 1,
        column: (f.location.columnNumber || 0) + 1,
      };
      if (p) frame.source = { name: path.basename(p), path: p };
      else {
        frame.source = { name: url || '(未知)', sourceReference: Number(f.location.scriptId) || 0, presentationHint: 'deemphasize' };
        frame.presentationHint = 'subtle';
      }
      if (p && /[\\/]node_modules[\\/]/.test(p)) frame.presentationHint = 'subtle';
      return frame;
    });
    return { stackFrames: frames, totalFrames: frames.length };
  }

  req_scopes(args) {
    const f = this.frames[args.frameId - 1];
    if (!f) return { scopes: [] };
    const scopes = [];
    f.scopeChain.forEach((s, i) => {
      const ref = this.handle({ objectId: s.object.objectId, thisObj: i === 0 ? f.this : null });
      const name = SCOPE_NAMES[s.type] || s.type;
      scopes.push({ name: s.name && s.type === 'closure' ? `Closure (${s.name})` : name, variablesReference: ref, expensive: s.type === 'global' });
    });
    return { scopes };
  }

  toVariable(name, o) {
    const v = { name, value: formatValue(o), type: o ? o.className || o.type : 'undefined', variablesReference: 0, evaluateName: name };
    if (o && o.objectId && (o.type === 'object' || o.type === 'function') && o.subtype !== 'null') {
      v.variablesReference = o.type === 'function' ? 0 : this.handle({ objectId: o.objectId });
      if (o.subtype === 'array') v.indexedVariables = undefined;
    }
    return v;
  }

  async req_variables(args) {
    const h = this.handles.get(args.variablesReference);
    if (!h) return { variables: [] };
    const r = await this.cdp('Runtime.getProperties', { objectId: h.objectId, ownProperties: true, generatePreview: true });
    const vars = [];
    if (h.thisObj && h.thisObj.type !== 'undefined') vars.push(this.toVariable('this', h.thisObj));
    for (const p of r.result || []) {
      if (!p.value && !p.get) continue;
      if (p.name === '__proto__') continue;
      if (p.get && !p.value) {
        vars.push({ name: p.name, value: '(…)', variablesReference: 0 });
        continue;
      }
      vars.push(this.toVariable(p.name, p.value));
    }
    for (const p of r.internalProperties || []) {
      if (p.value && ['[[Entries]]', '[[PrimitiveValue]]', '[[Target]]'].includes(p.name)) vars.push(this.toVariable(p.name, p.value));
    }
    // 陣列依數字排序，其他依名稱
    const isIdx = (n) => /^\d+$/.test(n);
    vars.sort((a, b) => (isIdx(a.name) && isIdx(b.name) ? a.name - b.name : 0));
    return { variables: vars };
  }

  async req_evaluate(args) {
    const hover = args.context === 'hover';
    let r;
    if (this.paused && args.frameId && this.frames[args.frameId - 1]) {
      r = await this.cdp('Debugger.evaluateOnCallFrame', {
        callFrameId: this.frames[args.frameId - 1].callFrameId,
        expression: args.expression,
        generatePreview: true,
        silent: hover,
        throwOnSideEffect: hover,
        timeout: hover ? 500 : undefined,
      });
    } else {
      r = await this.cdp('Runtime.evaluate', { expression: args.expression, generatePreview: true, replMode: true, silent: hover, throwOnSideEffect: hover });
    }
    if (r.exceptionDetails) {
      const d = r.exceptionDetails;
      throw new Error((d.exception && d.exception.description ? d.exception.description.split('\n')[0] : d.text) || '運算式錯誤');
    }
    const v = this.toVariable(args.expression, r.result);
    return { result: v.value, type: v.type, variablesReference: v.variablesReference };
  }

  async req_source(args) {
    const r = await this.cdp('Debugger.getScriptSource', { scriptId: String(args.sourceReference) });
    return { content: r.scriptSource || '', mimeType: 'text/javascript' };
  }

  async req_continue() {
    this.lastAction = null;
    await this.cdp('Debugger.resume');
    return { allThreadsContinued: true };
  }

  async req_next() {
    this.lastAction = 'step';
    await this.cdp('Debugger.stepOver');
    return {};
  }

  async req_stepIn() {
    this.lastAction = 'step';
    await this.cdp('Debugger.stepInto');
    return {};
  }

  async req_stepOut() {
    this.lastAction = 'step';
    await this.cdp('Debugger.stepOut');
    return {};
  }

  async req_pause() {
    this.lastAction = 'pause';
    await this.cdp('Debugger.pause');
    return {};
  }

  async req_terminate() {
    return this.req_disconnect({ terminateDebuggee: true });
  }

  async req_disconnect() {
    this.closeWs();
    if (this.proc && this.proc.exitCode === null) {
      try {
        if (isWin) spawn('taskkill', ['/pid', String(this.proc.pid), '/T', '/F'], { windowsHide: true });
        else this.proc.kill('SIGTERM');
      } catch {
        /* 已結束 */
      }
    }
    return {};
  }

  kill() {
    this.req_disconnect().catch(() => {});
  }
}

// ====================================================================== 工作階段管理

/** 找 netcoredbg：設定值 → userData/netcoredbg → PATH */
function findNetcoredbg(configured, userData) {
  const exe = isWin ? 'netcoredbg.exe' : 'netcoredbg';
  const cands = [];
  if (configured) cands.push(configured, path.join(configured, exe));
  cands.push(path.join(userData, 'netcoredbg', exe), path.join(userData, 'netcoredbg', 'netcoredbg', exe));
  for (const dir of (process.env.PATH || '').split(path.delimiter)) if (dir) cands.push(path.join(dir, exe));
  if (!isWin) cands.push('/usr/local/bin/netcoredbg', '/opt/homebrew/bin/netcoredbg', path.join(process.env.HOME || '', '.local', 'bin', 'netcoredbg'));
  for (const c of cands) {
    try {
      if (fs.statSync(c).isFile()) return c;
    } catch {
      /* 不存在 */
    }
  }
  return null;
}

/** 取得 .NET 專案建置後的 dll 路徑 */
function dotnetTargetPath(projectFile, configuration = 'Debug') {
  return new Promise((resolve) => {
    execFile('dotnet', ['msbuild', projectFile, '-getProperty:TargetPath', '-getProperty:TargetFramework', '-getProperty:TargetFrameworks', '-getProperty:TargetFrameworkIdentifier', `-p:Configuration=${configuration}`, '-nologo'],
      { cwd: path.dirname(projectFile), timeout: 60000, windowsHide: true, env: { ...process.env, DOTNET_NOLOGO: '1', DOTNET_CLI_TELEMETRY_OPTOUT: '1' } },
      (err, stdout) => {
        if (err) return resolve({ error: String(err.message || err).split('\n')[0] });
        try {
          const j = JSON.parse(stdout);
          const p = j.Properties || {};
          let target = p.TargetPath;
          if (!target && p.TargetFrameworks) {
            // 多目標：取第一個
            const tfm = p.TargetFrameworks.split(';')[0];
            return execFile('dotnet', ['msbuild', projectFile, '-getProperty:TargetPath', `-p:Configuration=${configuration}`, `-p:TargetFramework=${tfm}`, '-nologo'], { cwd: path.dirname(projectFile), timeout: 60000, windowsHide: true }, (e2, out2) => {
              try {
                resolve({ targetPath: JSON.parse(out2).Properties.TargetPath, framework: tfm });
              } catch {
                resolve({ error: '無法取得建置輸出路徑' });
              }
            });
          }
          resolve({ targetPath: target, framework: p.TargetFramework, netFramework: p.TargetFrameworkIdentifier === '.NETFramework' });
        } catch {
          resolve({ error: '無法取得建置輸出路徑（需要 .NET SDK 8 以上）' });
        }
      }
    );
  });
}

class DebugManager {
  /** @param {{send:(channel:string, data:any)=>void, userData:string, getSettings:()=>any}} opts */
  constructor(opts) {
    this.send = opts.send;
    this.userData = opts.userData;
    this.getSettings = opts.getSettings;
    this.adapter = null;
    this.session = 0;
  }

  emit(type, body) {
    this.send('debug:event', { session: this.session, type, body });
  }

  /**
   * 開始偵錯
   * @param {{type:'node'|'coreclr', program:string, args?:string[], cwd?:string, env?:object, stopOnEntry?:boolean, name?:string}} config
   * @param {{path:string, breakpoints:{line:number, condition?:string}[]}[]} breakpoints
   * @param {string[]} exceptionFilters
   */
  async start(config, breakpoints, exceptionFilters) {
    this.stop();
    const session = ++this.session;
    let adapter;
    let launchArgs;
    if (config.type === 'node') {
      adapter = new NodeAdapter();
      launchArgs = { program: config.program, args: config.args || [], cwd: config.cwd, env: config.env || {}, stopOnEntry: !!config.stopOnEntry, runtimeExecutable: config.runtimeExecutable };
    } else if (config.type === 'coreclr') {
      const dbg = findNetcoredbg(this.getSettings().netcoredbgPath, this.userData);
      if (!dbg) {
        const e = new Error('找不到 netcoredbg');
        e.code = 'NO_NETCOREDBG';
        throw e;
      }
      adapter = new DapClient(dbg, ['--interpreter=vscode'], { cwd: config.cwd });
      // 以 dotnet 主機執行 dll（netcoredbg 會在執行階段啟動時附加）
      launchArgs = {
        name: config.name || '.NET',
        type: 'coreclr',
        request: 'launch',
        program: config.dotnet || 'dotnet',
        args: [config.program, ...(config.args || [])],
        cwd: config.cwd,
        env: { DOTNET_NOLOGO: '1', ...(config.env || {}) },
        stopAtEntry: !!config.stopOnEntry,
        console: 'internalConsole',
        justMyCode: true,
      };
      adapter.on('log', (t) => this.emit('output', { category: 'console', output: t }));
    } else {
      throw new Error(`不支援的偵錯類型：${config.type}`);
    }
    this.adapter = adapter;
    this.config = config;
    let initialized;
    const initializedP = new Promise((r) => (initialized = r));
    adapter.on('event', (type, body) => {
      if (session !== this.session) return;
      if (type === 'initialized') initialized();
      this.emit(type, body);
      if (type === 'terminated' || type === 'exited') {
        if (type === 'terminated') this.cleanup(session);
      }
    });
    adapter.on('adapterExit', () => {
      if (session !== this.session) return;
      this.emit('terminated', {});
      this.cleanup(session);
    });
    adapter.on('error', (e) => {
      if (session !== this.session) return;
      this.emit('output', { category: 'stderr', output: `偵錯配接器錯誤：${e.message}\n` });
      this.emit('terminated', {});
      this.cleanup(session);
    });

    const caps = await adapter.request('initialize', {
      clientID: 'fakevisualstudio',
      clientName: 'FakeVisualStudio',
      adapterID: config.type,
      pathFormat: 'path',
      linesStartAt1: true,
      columnsStartAt1: true,
      supportsVariableType: true,
      supportsVariablePaging: false,
      supportsRunInTerminalRequest: false,
      locale: 'zh-tw',
    });
    this.caps = caps || {};
    const launchP = adapter.request('launch', launchArgs);
    launchP.catch(() => {});
    // 等配接器準備好（有些配接器在 launch 回應前送 initialized）
    const ok = await Promise.race([initializedP.then(() => true), launchP.then(() => null, (e) => e), new Promise((r) => setTimeout(() => r(false), 20000))]);
    if (ok instanceof Error) throw ok;
    if (ok === null) await Promise.race([initializedP, new Promise((r) => setTimeout(r, 5000))]);
    if (ok === false) throw new Error('偵錯配接器沒有回應（逾時）');

    const verified = [];
    for (const f of breakpoints || []) {
      try {
        const r = await adapter.request('setBreakpoints', { source: { path: f.path, name: path.basename(f.path) }, breakpoints: f.breakpoints, lines: f.breakpoints.map((b) => b.line) });
        verified.push({ path: f.path, breakpoints: r.breakpoints || [] });
      } catch (e) {
        verified.push({ path: f.path, error: e.message });
      }
    }
    const filters = (this.caps.exceptionBreakpointFilters || []).map((x) => x.filter);
    if (filters.length) await adapter.request('setExceptionBreakpoints', { filters: (exceptionFilters || []).filter((x) => filters.includes(x)) }).catch(() => {});
    if (this.caps.supportsConfigurationDoneRequest) await adapter.request('configurationDone', {});
    await launchP;
    return { session, verified, capabilities: this.caps };
  }

  async request(command, args) {
    if (!this.adapter) throw new Error('沒有進行中的偵錯');
    return this.adapter.request(command, args);
  }

  cleanup(session) {
    if (session !== this.session || !this.adapter) return;
    const a = this.adapter;
    this.adapter = null;
    setTimeout(() => a.kill(), 1000);
  }

  stop() {
    if (!this.adapter) return;
    const a = this.adapter;
    const session = this.session;
    a.request('disconnect', { terminateDebuggee: true, restart: false })
      .catch(() => {})
      .finally(() => setTimeout(() => a.kill(), 500));
    this.adapter = null;
    this.send('debug:event', { session, type: 'terminated', body: {} });
  }
}

module.exports = { DebugManager, DapClient, NodeAdapter, urlRegexFor, formatValue, findNetcoredbg, dotnetTargetPath };
