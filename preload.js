'use strict';
/**
 * 前端可呼叫的 API（透過 contextBridge，前端不能直接使用 Node.js）
 */
const { contextBridge, ipcRenderer } = require('electron');

const LISTEN_CHANNELS = new Set([
  'menu',
  'open-folder',
  'open-solution',
  'app:save-all-then-close',
  'search:batch',
  'lsp:message',
  'lsp:status',
  'lsp:configChanged',
  'term:data',
  'term:exit',
  'task:data',
  'task:exit', 'debug:event',
  'fs:changed',
  'theme:systemChanged',
]);

contextBridge.exposeInMainWorld('fvs', {
  getState: () => ipcRenderer.invoke('state:get'),
  getSystemTheme: () => ipcRenderer.invoke('theme:system'),
  setSettings: (patch) => ipcRenderer.invoke('settings:set', patch),
  getWorkspaceSettings: (dir) => ipcRenderer.invoke('settings:workspace', dir),
  openWorkspaceSettings: (dir) => ipcRenderer.invoke('settings:openWorkspaceFile', dir),
  setSidebarWidth: (w) => ipcRenderer.invoke('state:setSidebarWidth', w),
  removeRecent: (f) => ipcRenderer.invoke('recent:remove', f),

  openFolderDialog: () => ipcRenderer.invoke('dialog:openFolder'),
  openFilesDialog: () => ipcRenderer.invoke('dialog:openFiles'),
  openFolder: (p) => ipcRenderer.invoke('folder:open', p),
  openSolutionDialog: (opts) => ipcRenderer.invoke('dialog:openSolution', opts),
  openSolution: (p, opts) => ipcRenderer.invoke('solution:open', p, opts),
  setWindowTitle: (title) => ipcRenderer.send('window:setTitle', title),
  newWindow: () => ipcRenderer.invoke('window:new'),
  reloadSolution: (p, opts) => ipcRenderer.invoke('solution:reload', p, opts),
  loadWorkspace: (folder) => ipcRenderer.invoke('workspace:load', folder),

  // 第 4 階段：檔案與專案操作
  op: (name, args) => ipcRenderer.invoke('ops:run', name, args),
  templates: (lang) => ipcRenderer.invoke('ops:templates', lang),
  latestVersion: (args) => ipcRenderer.invoke('ops:latest', args),
  pickFiles: (opts) => ipcRenderer.invoke('dialog:pickFiles', opts),
  pickFolders: (opts) => ipcRenderer.invoke('dialog:pickFolders', opts),
  copyText: (t) => ipcRenderer.invoke('fs:copyPath', t),
  popupMenu: (items) => ipcRenderer.invoke('menu:popup', items),

  // 第 5 階段：終端機與建置
  termInfo: () => ipcRenderer.invoke('term:info'),
  termCreate: (opts) => ipcRenderer.invoke('term:create', opts),
  termWrite: (id, data) => ipcRenderer.send('term:write', { id, data }),
  termResize: (id, cols, rows) => ipcRenderer.send('term:resize', { id, cols, rows }),
  termKill: (id) => ipcRenderer.invoke('term:kill', id),
  listTasks: (target) => ipcRenderer.invoke('task:list', target),
  runTask: (task) => ipcRenderer.invoke('task:run', task),
  stopTask: (id) => ipcRenderer.invoke('task:stop', id),

  listDir: (p) => ipcRenderer.invoke('fs:listDir', p),
  readFile: (p, forceEncoding) => ipcRenderer.invoke('fs:readFile', p, forceEncoding),
  writeFile: (req) => ipcRenderer.invoke('fs:writeFile', req),
  stat: (p) => ipcRenderer.invoke('fs:stat', p),
  reveal: (p) => ipcRenderer.invoke('fs:reveal', p),
  getEditorConfig: (p) => ipcRenderer.invoke('fs:editorConfig', p),
  watchRoots: (roots) => ipcRenderer.send('fs:watchRoots', roots),

  ask: (opts) => ipcRenderer.invoke('dialog:ask', opts),

  // 跨檔搜尋 / 取代 / 快速開檔
  search: (req) => ipcRenderer.invoke('search:start', req),
  cancelSearch: () => ipcRenderer.invoke('search:cancel'),
  replaceInFiles: (req) => ipcRenderer.invoke('search:replace', req),
  listFiles: (root) => ipcRenderer.invoke('files:list', root),

  // 語言伺服器
  lspEnsure: (languageId) => ipcRenderer.invoke('lsp:ensure', languageId),
  lspSend: (serverId, message) => ipcRenderer.send('lsp:send', { serverId, message }),
  lspRestart: (serverId) => ipcRenderer.invoke('lsp:restart', serverId),
  lspList: () => ipcRenderer.invoke('lsp:list'),
  lspRoslynBuildTask: () => ipcRenderer.invoke('lsp:roslynBuildTask'),
  lspConfigPath: () => ipcRenderer.invoke('lsp:configPath'),
  lspLogFile: (serverId) => ipcRenderer.invoke('lsp:logFile', serverId),

  // 偵錯
  debugStart: (config, bps, filters) => ipcRenderer.invoke('debug:start', config, bps, filters),
  debugRequest: (command, args) => ipcRenderer.invoke('debug:request', command, args),
  debugStop: () => ipcRenderer.invoke('debug:stop'),
  dotnetTarget: (proj, cfg) => ipcRenderer.invoke('debug:dotnetTarget', proj, cfg),

  // Git
  git: (name, args) => ipcRenderer.invoke('git:run', name, args),

  setDirtyCount: (n) => ipcRenderer.send('app:dirtyCount', n),
  closeNow: () => ipcRenderer.send('app:closeNow'),

  on: (channel, cb) => {
    if (!LISTEN_CHANNELS.has(channel)) throw new Error('不允許的頻道：' + channel);
    const handler = (_e, data) => cb(data);
    ipcRenderer.on(channel, handler);
    return () => ipcRenderer.removeListener(channel, handler);
  },
});
