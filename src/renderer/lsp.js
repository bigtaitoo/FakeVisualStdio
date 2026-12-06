// 語言伺服器（LSP）前端：用 Monaco 內建的 LSP 用戶端，搭配經由主程序 IPC 轉送的傳輸層
import * as monaco from 'monaco-editor';
import { SymbolKind } from '../shared/symbols.mjs';

const fvs = window.fvs;

/** Monaco 內建的 LSP 用戶端沒有 dispose；記下功能註冊，重新啟動時才能移除 */
class FvsLspClient extends monaco.lsp.MonacoLspClient {
  createFeatures() {
    const store = super.createFeatures();
    this.__fvsFeatures = store;
    return store;
  }
  dispose() {
    try {
      this.__fvsFeatures && this.__fvsFeatures.dispose();
    } catch {
      /* 忽略 */
    }
  }
}

// -------------------------------------------------------------------- URI 正規化

/** 用戶端送出的 URI（可能被轉成小寫）→ 模型的標準 URI */
function outgoingUriMap() {
  const map = new Map();
  for (const m of monaco.editor.getModels()) {
    map.set(m.uri.toString(true).toLowerCase(), m.uri.toString());
    map.set(m.uri.toString().toLowerCase(), m.uri.toString());
  }
  return map;
}

const URI_KEYS = new Set(['uri', 'targetUri', 'oldUri', 'newUri', 'scopeUri']);

function walkUris(obj, fn, depth = 0) {
  if (!obj || typeof obj !== 'object' || depth > 30) return;
  if (Array.isArray(obj)) {
    for (const x of obj) walkUris(x, fn, depth + 1);
    return;
  }
  for (const k of Object.keys(obj)) {
    const v = obj[k];
    if (URI_KEYS.has(k) && typeof v === 'string') obj[k] = fn(v);
    else if (k === 'changes' && v && typeof v === 'object' && !Array.isArray(v)) {
      // WorkspaceEdit.changes：以 URI 為鍵
      const out = {};
      for (const [u, edits] of Object.entries(v)) out[fn(u)] = edits;
      obj[k] = out;
    } else if (v && typeof v === 'object') walkUris(v, fn, depth + 1);
  }
}

function toUnencoded(u) {
  try {
    return monaco.Uri.parse(u).toString(true);
  } catch {
    return u;
  }
}

function lookup(obj, section) {
  if (!section) return obj;
  let cur = obj;
  for (const part of section.split('.')) {
    if (cur == null || typeof cur !== 'object') return null;
    cur = cur[part];
  }
  return cur === undefined ? null : cur;
}

/** 文件相關要求，若文件沒有交給這個伺服器，就直接回空結果 */
const EMPTY_RESULTS = { 'textDocument/diagnostic': { kind: 'full', items: [] } };

// -------------------------------------------------------------------- 傳輸層

class IpcTransport {
  constructor(info, hooks) {
    this.info = info;
    this.hooks = hooks;
    this.listener = null;
    this.queue = [];
    this.closed = false;
    this.opened = new Set();
    this.languages = new Set(info.languages || []);
    this.pending = new Map();
    this.methods = new Map(); // 要求 id → 方法（處理回應時用）
    this.seq = 0;
    this.initId = null;
    this.capabilities = null;
    const listeners = new Set();
    this.state = {
      value: { state: 'open' },
      onChange: (l) => {
        listeners.add(l);
        return { dispose: () => listeners.delete(l) };
      },
    };
  }

  toString() {
    return `ipc:${this.info.serverId}`;
  }

  setListener(l) {
    this.listener = l;
    if (l && this.queue.length) {
      const q = this.queue;
      this.queue = [];
      for (const m of q) l(m);
    }
  }

  deliver(msg) {
    if (this.listener) this.listener(msg);
    else this.queue.push(msg);
  }

  async send(msg) {
    if (this.closed) return;
    const map = outgoingUriMap();
    walkUris(msg, (u) => map.get(u.toLowerCase()) || u);

    const method = msg.method;
    const params = msg.params || {};
    if (method && msg.id !== undefined) this.methods.set(msg.id, method);
    if (method === 'initialize') {
      this.initId = msg.id;
      params.rootUri = this.info.rootUri;
      params.rootPath = this.info.root;
      params.workspaceFolders = [{ uri: this.info.rootUri, name: this.info.root.split(/[\\/]/).pop() }];
      params.initializationOptions = this.info.initializationOptions || {};
      params.clientInfo = { name: 'FakeVisualStudio' };
      params.locale = 'zh-tw';
      params.capabilities = params.capabilities || {};
      params.capabilities.workspace = { ...(params.capabilities.workspace || {}), workspaceFolders: true, configuration: true };
      params.capabilities.window = { ...(params.capabilities.window || {}), workDoneProgress: true, showMessage: {} };
    } else if (method === 'textDocument/didOpen') {
      const td = params.textDocument;
      if (!this.languages.has(td.languageId)) return; // 其他語言的檔案不交給這個伺服器
      this.opened.add(td.uri);
    } else if (method && method.startsWith('textDocument/') && params.textDocument && params.textDocument.uri) {
      const uri = params.textDocument.uri;
      if (!this.opened.has(uri)) {
        // 不是這個伺服器的文件：通知直接丟掉，要求直接回空結果
        if (msg.id !== undefined) this.deliver({ jsonrpc: '2.0', id: msg.id, result: EMPTY_RESULTS[method] ?? null });
        return;
      }
      if (method === 'textDocument/didClose') this.opened.delete(uri);
    }
    fvs.lspSend(this.info.serverId, msg);
  }

  receive(msg) {
    if (this.closed) return;
    walkUris(msg, toUnencoded);

    const reqMethod = msg.method === undefined && msg.id !== undefined ? this.methods.get(msg.id) : null;
    if (reqMethod) this.methods.delete(msg.id);
    // 重新命名：影響到的檔案先開成分頁，修改後才能存檔
    if (reqMethod === 'textDocument/rename' && msg.result && this.hooks.openForEdit) {
      const uris = new Set(Object.keys(msg.result.changes || {}));
      for (const dc of msg.result.documentChanges || []) if (dc.textDocument) uris.add(dc.textDocument.uri);
      this.hooks.openForEdit([...uris]).finally(() => this.receiveNow(msg));
      return;
    }
    // 回應裡提到尚未開啟的檔案（例如「移至定義」到別的檔案）：先建立模型，Monaco 才能顯示
    if (msg.method === undefined && msg.id !== undefined && msg.result && this.hooks.ensureModels) {
      const uris = new Set();
      walkUris(msg.result, (u) => {
        if (u.startsWith('file:') && !monaco.editor.getModel(monaco.Uri.parse(u))) uris.add(u);
        return u;
      });
      if (uris.size) {
        this.hooks.ensureModels([...uris].slice(0, 100)).finally(() => this.receiveNow(msg));
        return;
      }
    }
    this.receiveNow(msg);
  }

  receiveNow(msg) {
    if (this.closed) return;

    // 回應
    if (msg.method === undefined && msg.id !== undefined) {
      if (typeof msg.id === 'string' && msg.id.startsWith('fvs-')) {
        const p = this.pending.get(msg.id);
        if (p) {
          this.pending.delete(msg.id);
          clearTimeout(p.timer);
          msg.error ? p.reject(new Error(msg.error.message)) : p.resolve(msg.result);
        }
        return;
      }
      if (msg.id === this.initId) {
        if (msg.result) {
          this.capabilities = msg.result.capabilities || {};
          this.hooks.onReady && this.hooks.onReady(this);
        } else if (msg.error) {
          this.hooks.onError && this.hooks.onError(msg.error.message);
        }
      }
      this.deliver(msg);
      return;
    }

    // 伺服器發出的要求
    if (msg.method && msg.id !== undefined) {
      switch (msg.method) {
        case 'workspace/configuration': {
          const items = (msg.params && msg.params.items) || [];
          return this.reply(msg.id, items.map((it) => lookup(this.info.settings || {}, it.section)));
        }
        case 'workspace/workspaceFolders':
          return this.reply(msg.id, [{ uri: this.info.rootUri, name: this.info.root.split(/[\\/]/).pop() }]);
        case 'window/workDoneProgress/create':
          return this.reply(msg.id, null);
        case 'window/showMessageRequest':
          this.hooks.onMessage && this.hooks.onMessage(msg.params && msg.params.message);
          return this.reply(msg.id, null);
        default:
          break;
      }
      this.deliver(msg);
      return;
    }

    // 伺服器發出的通知
    switch (msg.method) {
      case 'window/showMessage':
        this.hooks.onMessage && this.hooks.onMessage(msg.params && msg.params.message, msg.params && msg.params.type);
        return;
      case 'window/logMessage':
      case 'telemetry/event':
        return;
      case '$/progress':
        this.hooks.onProgress && this.hooks.onProgress(msg.params);
        return;
      default:
        this.deliver(msg);
    }
  }

  reply(id, result) {
    fvs.lspSend(this.info.serverId, { jsonrpc: '2.0', id, result });
  }

  /** 自己發的要求（例如大綱用的 documentSymbol），回應不交給 Monaco 用戶端 */
  request(method, params, timeoutMs = 10000) {
    const id = `fvs-${++this.seq}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('逾時'));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      fvs.lspSend(this.info.serverId, { jsonrpc: '2.0', id, method, params });
    });
  }

  close() {
    this.closed = true;
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(new Error('伺服器已停止'));
    }
    this.pending.clear();
  }
}

// -------------------------------------------------------------------- 管理

export class LspClients {
  /**
   * @param {{onChange:()=>void, onMessage:(text:string)=>void}} hooks
   */
  constructor(hooks) {
    this.hooks = hooks;
    this.clients = new Map(); // serverId -> { info, transport, client, progress }
    this.byLanguage = new Map(); // languageId -> serverId | null（null = 沒有設定）
    this.ensuring = new Map();

    fvs.on('lsp:message', ({ serverId, message }) => {
      const c = this.clients.get(serverId);
      if (c) c.transport.receive(message);
    });
    fvs.on('lsp:status', (info) => this.onStatus(info));
    fvs.on('lsp:configChanged', ({ error }) => {
      this.disposeAll();
      if (error) this.hooks.onMessage(error);
      this.hooks.onConfigChanged && this.hooks.onConfigChanged();
    });
  }

  /** 開啟某語言的檔案時呼叫：有設定伺服器就啟動並連上 */
  async ensureFor(languageId) {
    if (this.byLanguage.has(languageId)) return;
    if (this.ensuring.has(languageId)) return this.ensuring.get(languageId);
    const p = (async () => {
      let info;
      try {
        info = await fvs.lspEnsure(languageId);
      } catch (e) {
        info = { state: 'error', error: e.message };
      }
      if (!info) {
        this.byLanguage.set(languageId, null);
        return;
      }
      if (!info.serverId) {
        // 設定檔有錯
        this.byLanguage.set(languageId, null);
        this.hooks.onMessage(info.error);
        return;
      }
      for (const l of info.languages || []) this.byLanguage.set(l, info.serverId);
      if (!this.clients.has(info.serverId)) this.connect(info);
      this.hooks.onChange();
    })();
    this.ensuring.set(languageId, p);
    try {
      await p;
    } finally {
      this.ensuring.delete(languageId);
    }
  }

  connect(info) {
    const entry = { info, transport: null, client: null, progress: null, ready: false };
    const transport = new IpcTransport(info, {
      onReady: () => {
        entry.ready = true;
        this.hooks.onChange();
        this.hooks.onReady && this.hooks.onReady(info);
      },
      onError: (m) => this.hooks.onMessage(`語言伺服器初始化失敗：${m}`),
      ensureModels: (uris) => this.hooks.ensureModels(uris),
      openForEdit: (uris) => (this.hooks.openForEdit ? this.hooks.openForEdit(uris) : Promise.resolve()),
      onMessage: (m) => m && this.hooks.onMessage(m),
      onProgress: (p) => {
        const v = p && p.value;
        if (!v) return;
        if (v.kind === 'end') entry.progress = null;
        else entry.progress = [v.title || entry.progress?.split(' ')[0] || '', v.message || '', v.percentage != null ? `${v.percentage}%` : ''].filter(Boolean).join(' ');
        this.hooks.onChange();
      },
    });
    entry.transport = transport;
    this.clients.set(info.serverId, entry);
    if (info.state !== 'error') {
      try {
        entry.client = new FvsLspClient(transport);
      } catch (e) {
        this.hooks.onMessage(`無法建立 LSP 用戶端：${e.message}`);
      }
    }
  }

  onStatus(info) {
    if (this.hooks.onStatus) this.hooks.onStatus(info);
    const c = this.clients.get(info.serverId);
    if (c) c.info = { ...c.info, ...info };
    if (info.state === 'stopped' || info.state === 'error') {
      if (c) this.disposeClient(info.serverId, info.state === 'error');
      if (info.state === 'error' && info.error) this.hooks.onMessage(`${info.key} 語言伺服器：${info.error}`);
    }
    this.hooks.onChange();
  }

  disposeClient(serverId, keepEntry = false) {
    const c = this.clients.get(serverId);
    if (!c) return;
    c.transport.close();
    if (c.client) c.client.dispose();
    c.client = null;
    monaco.editor.removeAllMarkers('lsp');
    if (!keepEntry) {
      this.clients.delete(serverId);
      for (const [l, id] of this.byLanguage) if (id === serverId) this.byLanguage.delete(l);
    } else {
      c.ready = false;
    }
  }

  disposeAll() {
    for (const id of [...this.clients.keys()]) this.disposeClient(id);
    this.byLanguage.clear();
  }

  /** 狀態列顯示用 */
  statusFor(languageId) {
    const id = this.byLanguage.get(languageId);
    if (id === undefined) return { configured: null };
    if (id === null) return { configured: false };
    const c = this.clients.get(id);
    if (!c) return { configured: true, state: 'stopped' };
    return { configured: true, state: c.info.state, ready: c.ready, error: c.info.error, progress: c.progress, info: c.info };
  }

  async restart(languageId) {
    const id = this.byLanguage.get(languageId);
    if (id) {
      await fvs.lspRestart(id);
      this.disposeClient(id);
    }
    this.byLanguage.delete(languageId);
    await this.ensureFor(languageId);
  }

  /** 大綱：伺服器支援 documentSymbol 時改用伺服器的結果 */
  async documentSymbols(model) {
    const id = this.byLanguage.get(model.getLanguageId());
    if (!id) return null;
    const c = this.clients.get(id);
    if (!c || !c.ready || !c.transport.capabilities || !c.transport.capabilities.documentSymbolProvider) return null;
    const uri = model.uri.toString();
    if (!c.transport.opened.has(uri)) return null;
    try {
      const r = await c.transport.request('textDocument/documentSymbol', { textDocument: { uri } }, 5000);
      return r ? convertSymbols(r) : null;
    } catch {
      return null;
    }
  }
}

function convertSymbols(list) {
  if (!Array.isArray(list)) return [];
  if (list.length && list[0].location) {
    // SymbolInformation（平面）
    return list.map((s) => ({
      name: s.name,
      detail: s.containerName || '',
      kind: (s.kind || 1) - 1,
      line: s.location.range.start.line + 1,
      endLine: s.location.range.end.line + 1,
      children: [],
    }));
  }
  const conv = (s) => ({
    name: s.name,
    detail: s.detail || '',
    kind: (s.kind || 1) - 1,
    line: (s.selectionRange || s.range).start.line + 1,
    endLine: s.range.end.line + 1,
    children: (s.children || []).map(conv),
  });
  return list.map(conv);
}

export { SymbolKind };
