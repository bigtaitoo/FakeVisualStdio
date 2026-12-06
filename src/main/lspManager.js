'use strict';
/**
 * 語言伺服器（LSP）管理
 * - 設定檔：userData/languageServers.json（在編輯器內開啟編輯，存檔後自動重新載入）
 * - 每種伺服器、每個資料夾啟動一個行程，透過 stdio 以 LSP 訊息框架（Content-Length）溝通
 * - 訊息原樣轉給前端（Monaco LSP 用戶端），前端的訊息原樣寫給伺服器
 */
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

const DEFAULT_CONFIG = {
  _說明: [
    '每個語言伺服器一個項目。enabled 改成 true 並填好 command 後存檔即生效。',
    'command 可以是 PATH 裡的指令，或完整路徑；args 為參數陣列。',
    'languages 為 Monaco 語言 id：vb、csharp、java、php、javascript、typescript。',
    'settings 會回應伺服器的 workspace/configuration 要求；initializationOptions 會放進 initialize。',
    'roslyn 是內建的 VB.NET／C# 語言服務（需要 .NET SDK 6 以上）：第一次使用時 FakeVisualStudio 會自動建置。',
  ],
  servers: {
    roslyn: {
      enabled: true,
      builtin: 'roslyn',
      languages: ['vb', 'csharp'],
      _說明: '內建的 VB.NET／C# 語言服務（Roslyn）。不想用可以改成 false；要改用 OmniSharp 時請停用這一項並啟用 csharp。',
      initializationOptions: {},
      settings: {},
    },
    php: {
      enabled: false,
      languages: ['php'],
      command: 'intelephense',
      args: ['--stdio'],
      _安裝: 'npm install -g intelephense',
      initializationOptions: {},
      settings: { intelephense: { files: { maxSize: 5000000 } } },
    },
    java: {
      enabled: false,
      languages: ['java'],
      command: 'jdtls',
      args: [],
      _安裝: 'brew install jdtls（需要 JDK 21 以上）',
      initializationOptions: {},
      settings: {},
    },
    csharp: {
      enabled: false,
      languages: ['csharp'],
      command: 'OmniSharp',
      args: ['-lsp'],
      _安裝: '下載 OmniSharp（https://github.com/OmniSharp/omnisharp-roslyn/releases），command 填完整路徑',
      initializationOptions: {},
      settings: {},
    },
  },
};

/** 內建 Roslyn 語言服務：原始碼在 tools/roslyn，建置到 userData/roslyn */
class RoslynBuiltin {
  constructor(appDir, userData) {
    // 打包後原始碼在 resources/roslyn；建置時複製到使用者資料夾（程式資料夾可能沒有寫入權限）
    this.src = /app\.asar$/.test(appDir) ? path.join(path.dirname(appDir), 'roslyn') : path.join(appDir, 'tools', 'roslyn');
    this.work = path.join(userData, 'roslyn-src');
    this.out = path.join(userData, 'roslyn');
    this.dll = path.join(this.out, 'FvsRoslyn.dll');
  }

  /** 原始碼複製到可寫入的資料夾（obj 也會建在那裡） */
  prepareSource() {
    const copy = (from, to) => {
      fs.mkdirSync(to, { recursive: true });
      for (const e of fs.readdirSync(from, { withFileTypes: true })) {
        if (e.name === 'obj' || e.name === 'bin') continue;
        const a = path.join(from, e.name);
        const b = path.join(to, e.name);
        if (e.isDirectory()) copy(a, b);
        else fs.copyFileSync(a, b);
      }
    };
    copy(this.src, this.work);
    return this.work;
  }

  /** 原始碼比建置結果新（或還沒建置）→ 需要建置 */
  needsBuild() {
    let built;
    try {
      built = fs.statSync(this.dll).mtimeMs;
    } catch {
      return true;
    }
    try {
      for (const f of fs.readdirSync(this.src)) {
        if (!/\.(cs|csproj)$/.test(f)) continue;
        if (fs.statSync(path.join(this.src, f)).mtimeMs > built + 1000) return true;
      }
    } catch {
      /* 找不到原始碼：用現有的 */
    }
    return false;
  }

  buildTask() {
    const q = (s) => (process.platform === 'win32' ? `"${s}"` : `'${s.replace(/'/g, "'\\''")}'`);
    const dir = this.prepareSource();
    return {
      id: 'roslyn:build',
      label: '建置 Roslyn 語言服務',
      cmd: `dotnet build ${q(path.join(dir, 'FvsRoslyn.csproj'))} -c Release -o ${q(this.out)} -nologo -v q`,
      cwd: dir,
      group: 'build',
    };
  }

  command() {
    return { command: 'dotnet', args: [this.dll] };
  }
}

const MAX_LOG_LINES = 2000;

class LspServer {
  constructor({ id, key, config, root, logFile, onMessage, onStatus }) {
    this.id = id;
    this.key = key;
    this.config = config;
    this.root = root;
    this.logFile = logFile;
    this.onMessage = onMessage;
    this.onStatus = onStatus;
    this.proc = null;
    this.buffer = Buffer.alloc(0);
    this.state = 'stopped';
    this.error = null;
    this.logLines = [];
  }

  log(text) {
    const line = `[${new Date().toLocaleTimeString('zh-TW', { hour12: false })}] ${text}`;
    this.logLines.push(line);
    if (this.logLines.length > MAX_LOG_LINES) this.logLines.splice(0, this.logLines.length - MAX_LOG_LINES);
    try {
      fs.appendFileSync(this.logFile, line + '\n');
    } catch {
      /* 記錄失敗不影響執行 */
    }
  }

  setState(state, error = null) {
    this.state = state;
    this.error = error;
    this.onStatus(this.info());
  }

  info() {
    return {
      serverId: this.id,
      key: this.key,
      languages: this.config.languages,
      state: this.state,
      error: this.error,
      root: this.root,
      command: this.config.command,
      rootUri: pathToFileURL(this.root).toString(),
      settings: this.config.settings || {},
      initializationOptions: this.config.initializationOptions || {},
      logFile: this.logFile,
      builtin: this.config.builtin || null,
      needsBuild: !!this.needsBuild,
    };
  }

  start() {
    let { command, args = [], env = {} } = this.config;
    if (this.config.builtin === 'roslyn' && this.builtin) {
      if (this.builtin.needsBuild()) {
        this.needsBuild = true;
        this.log('Roslyn 語言服務尚未建置');
        this.setState('error', '需要先建置 VB／C# 語言服務（Roslyn），需要安裝 .NET SDK');
        return;
      }
      ({ command, args } = this.builtin.command());
    }
    if (!command) {
      this.setState('error', '尚未設定 command');
      return;
    }
    this.log(`啟動：${command} ${args.join(' ')}（資料夾：${this.root}）`);
    this.setState('starting');
    try {
      this.proc = spawn(command, args, {
        cwd: this.root,
        env: { ...process.env, DOTNET_NOLOGO: '1', DOTNET_CLI_TELEMETRY_OPTOUT: '1', ...env },
        shell: process.platform === 'win32' && !this.config.builtin, // Windows 上 npm 安裝的指令是 .cmd
        windowsHide: true,
      });
    } catch (e) {
      this.log(`無法啟動：${e.message}`);
      this.setState('error', e.message);
      return;
    }
    this.proc.on('error', (e) => {
      const msg = e.code === 'ENOENT' ? (command === 'dotnet' ? '找不到 dotnet 指令，請先安裝 .NET SDK（https://dotnet.microsoft.com/download）' : `找不到指令「${command}」，請確認已安裝或改填完整路徑`) : e.message;
      this.log(`錯誤：${msg}`);
      this.setState('error', msg);
    });
    this.proc.on('exit', (code, signal) => {
      this.log(`結束（代碼 ${code}${signal ? '，訊號 ' + signal : ''}）`);
      this.proc = null;
      if (this.state !== 'error') this.setState(this.stopping ? 'stopped' : 'error', this.stopping ? null : `伺服器意外結束（代碼 ${code}）`);
    });
    this.proc.stdout.on('data', (chunk) => this.onData(chunk));
    this.proc.stderr.on('data', (chunk) => {
      for (const l of chunk.toString('utf8').split(/\r?\n/)) if (l.trim()) this.log(`stderr: ${l}`);
    });
    this.proc.stdin.on('error', () => {});
    this.setState('running');
  }

  onData(chunk) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    for (;;) {
      const headerEnd = this.buffer.indexOf('\r\n\r\n');
      if (headerEnd < 0) return;
      const header = this.buffer.subarray(0, headerEnd).toString('ascii');
      const m = header.match(/Content-Length:\s*(\d+)/i);
      if (!m) {
        // 不是 LSP 訊息（有些伺服器會把記錄印到 stdout）：丟掉這段
        this.log(`略過無法辨識的輸出：${header.slice(0, 200)}`);
        this.buffer = this.buffer.subarray(headerEnd + 4);
        continue;
      }
      const len = parseInt(m[1], 10);
      const start = headerEnd + 4;
      if (this.buffer.length < start + len) return;
      const body = this.buffer.subarray(start, start + len).toString('utf8');
      this.buffer = this.buffer.subarray(start + len);
      try {
        this.onMessage(this.id, JSON.parse(body));
      } catch (e) {
        this.log(`無法解析訊息：${e.message}`);
      }
    }
  }

  send(message) {
    if (!this.proc || !this.proc.stdin.writable) return;
    if (message && message.method === 'initialize' && message.params) message.params.processId = process.pid;
    const body = Buffer.from(JSON.stringify(message), 'utf8');
    this.proc.stdin.write(`Content-Length: ${body.length}\r\n\r\n`);
    this.proc.stdin.write(body);
  }

  stop() {
    if (!this.proc) {
      this.setState('stopped');
      return;
    }
    this.stopping = true;
    this.log('停止');
    const p = this.proc;
    try {
      this.send({ jsonrpc: '2.0', id: 'fvs-shutdown', method: 'shutdown', params: null });
      this.send({ jsonrpc: '2.0', method: 'exit', params: null });
    } catch {
      /* 忽略 */
    }
    setTimeout(() => {
      try {
        p.kill();
      } catch {
        /* 已結束 */
      }
    }, 1500);
  }
}

class LspManager {
  /**
   * @param {{userData:string, send:(channel:string, data:any)=>void}} opts
   */
  constructor({ userData, send, appDir, initOptions }) {
    this.roslyn = appDir ? new RoslynBuiltin(appDir, userData) : null;
    this.initOptions = initOptions || (() => ({}));
    this.configFile = path.join(userData, 'languageServers.json');
    this.logDir = path.join(userData, 'logs');
    this.send = send;
    this.servers = new Map(); // id -> LspServer
    this.seq = 0;
    this.config = this.loadConfig();
  }

  ensureConfigFile() {
    if (!fs.existsSync(this.configFile)) {
      fs.mkdirSync(path.dirname(this.configFile), { recursive: true });
      fs.writeFileSync(this.configFile, JSON.stringify(DEFAULT_CONFIG, null, 2) + '\n', 'utf8');
    }
    return this.configFile;
  }

  loadConfig() {
    try {
      this.ensureConfigFile();
      const raw = fs.readFileSync(this.configFile, 'utf8').replace(/^﻿/, '');
      const cfg = JSON.parse(raw);
      this.configError = null;
      if (cfg && cfg.servers && !cfg.servers.roslyn && !cfg._roslynAdded) {
        // 舊版設定檔：加入內建的 Roslyn（放在最前面，優先於其他 VB／C# 設定）
        cfg.servers = { roslyn: DEFAULT_CONFIG.servers.roslyn, ...cfg.servers };
        if (cfg.servers.vb && !cfg.servers.vb.command) delete cfg.servers.vb;
        cfg._roslynAdded = true;
        try {
          fs.writeFileSync(this.configFile, JSON.stringify(cfg, null, 2) + '\n', 'utf8');
        } catch {
          /* 寫不進去就只在記憶體中使用 */
        }
      }
      return cfg && cfg.servers ? cfg : { servers: {} };
    } catch (e) {
      this.configError = `語言伺服器設定檔格式錯誤：${e.message}`;
      return { servers: {} };
    }
  }

  /** 設定檔存檔後：重新載入並停止所有伺服器（前端會依開啟的檔案重新啟動） */
  reload() {
    this.config = this.loadConfig();
    this.stopAll();
    this.send('lsp:configChanged', { error: this.configError });
  }

  findConfig(languageId) {
    for (const [key, cfg] of Object.entries(this.config.servers || {})) {
      if (cfg && cfg.enabled && Array.isArray(cfg.languages) && cfg.languages.includes(languageId)) return [key, cfg];
    }
    return null;
  }

  /** 取得（必要時啟動）負責此語言的伺服器 */
  ensure(languageId, root) {
    if (!root) return null;
    const found = this.findConfig(languageId);
    if (!found) return this.configError ? { state: 'error', error: this.configError } : null;
    const [key, cfg] = found;
    for (const s of this.servers.values()) {
      if (s.key === key && s.root === root && s.state !== 'stopped') return s.info();
    }
    fs.mkdirSync(this.logDir, { recursive: true });
    const id = `${key}-${++this.seq}`;
    const config = cfg.builtin ? { ...cfg, initializationOptions: { ...this.initOptions(), ...(cfg.initializationOptions || {}) } } : cfg;
    const server = new LspServer({
      id,
      key,
      config,
      root,
      logFile: path.join(this.logDir, `lsp-${key}.log`),
      onMessage: (sid, msg) => this.send('lsp:message', { serverId: sid, message: msg }),
      onStatus: (info) => this.send('lsp:status', info),
    });
    server.builtin = cfg.builtin === 'roslyn' ? this.roslyn : null;
    this.servers.set(id, server);
    server.start();
    return server.info();
  }

  sendTo(serverId, message) {
    const s = this.servers.get(serverId);
    if (s) s.send(message);
  }

  restart(serverId) {
    const s = this.servers.get(serverId);
    if (!s) return;
    s.stop();
    this.servers.delete(serverId);
    this.send('lsp:status', { ...s.info(), state: 'stopped' });
  }

  list() {
    return [...this.servers.values()].map((s) => s.info());
  }

  stopAll() {
    for (const s of this.servers.values()) s.stop();
    this.servers.clear();
  }

  /** 切換資料夾時停止舊資料夾的伺服器 */
  stopOthers(root) {
    for (const [id, s] of this.servers) {
      if (s.root !== root) {
        s.stop();
        this.servers.delete(id);
        this.send('lsp:status', { ...s.info(), state: 'stopped' });
      }
    }
  }

  roslynBuildTask() {
    return this.roslyn ? this.roslyn.buildTask() : null;
  }

  getLog(serverId) {
    const s = this.servers.get(serverId);
    return s ? s.logFile : null;
  }
}

module.exports = { LspManager, DEFAULT_CONFIG };
