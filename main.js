'use strict';
/**
 * FakeVisualStudio — Electron 主程序
 */
const { app, BrowserWindow, Menu, dialog, ipcMain, protocol, net, shell, nativeTheme } = require('electron');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');
const files = require('./src/main/fileService');
const encoding = require('./src/main/encoding');
const { Store } = require('./src/main/store');
const searchService = require('./src/main/searchService');
const solution = require('./src/main/solution');
const workspace = require('./src/main/workspace');
const ops = require('./src/main/ops');
const buildTasks = require('./src/main/buildTasks');
const gitSvc = require('./src/main/git');
const { DebugManager, dotnetTargetPath } = require('./src/main/debug');
const { TerminalManager } = require('./src/main/terminal');
const { LspManager } = require('./src/main/lspManager');
const { fixPath } = require('./src/main/shellEnv');
const { FileWatcher } = require('./src/main/fileWatcher');
const workspaceSettings = require('./src/main/workspaceSettings');

const APP_NAME = 'FakeVisualStudio';
/** 顯示用的版本號碼（package.json 的 3.1.0 → 3.1） */
const APP_VERSION = app.getVersion().replace(/\.0$/, '');
const APP_ROOT = __dirname;
const isMac = process.platform === 'darwin';
const isWin = process.platform === 'win32';

/** 程式圖示（雙甜甜圈設計，放在 assets/，支援 macOS icon.icns / Windows icon.ico） */
const ICON_PNG = path.join(APP_ROOT, 'assets', 'icon.png');
const ICON_WIN = path.join(APP_ROOT, 'assets', 'icon.ico');

app.setName(APP_NAME);
if (isWin) app.setAppUserModelId('tw.fakevisualstudio.editor');

// 舊名稱 FakeVisualStdio 的設定（最近開啟、語言伺服器、Roslyn 建置結果等）搬到新的資料夾
try {
  const oldDir = path.join(app.getPath('appData'), 'FakeVisualStdio');
  const newDir = path.join(app.getPath('appData'), APP_NAME);
  if (fs.existsSync(oldDir) && !fs.existsSync(path.join(newDir, 'state.json'))) {
    fs.cpSync(oldDir, newDir, { recursive: true, force: false, errorOnExist: false });
  }
} catch {
  /* 搬不過去就用新的設定 */
}

// 自訂 app:// 協定：讓 Monaco 的 module worker 能以同源方式載入
protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
]);

let store;
let win = null; // 最後作用中或主視窗（向下相容）
const windows = new Set();
const windowMeta = new Map(); // webContents.id -> { dirtyCount, forceClose, empty, watcher }
let currentFolder = null;
let lsp = null;
let term = null;
let dbg = null;
/** 每個視窗目前進行中的搜尋（新的搜尋會取消舊的） */
const searchTokens = new Map();
let editorConfigModPromise = null;
const getEditorConfigMod = () => (editorConfigModPromise ||= import('./src/shared/editorConfig.mjs'));

function targetWin(e) {
  const w = e && e.sender ? BrowserWindow.fromWebContents(e.sender) : null;
  return (w && !w.isDestroyed() ? w : null) || BrowserWindow.getFocusedWindow() || (win && !win.isDestroyed() ? win : null);
}

// ---------------------------------------------------------------- 視窗（支援多視窗）

function effectiveTheme(pref) {
  if (pref === 'light') return 'light';
  if (pref === 'system') return nativeTheme.shouldUseDarkColors ? 'dark' : 'light';
  return 'dark';
}

function applyNativeTheme(pref) {
  const src = pref === 'light' || pref === 'system' ? pref : 'dark';
  nativeTheme.themeSource = src;
  const bg = effectiveTheme(src) === 'light' ? '#f3f3f3' : '#1e1e1e';
  for (const w of windows) {
    if (!w.isDestroyed()) w.setBackgroundColor(bg);
  }
}

function createWindow({ empty = false } = {}) {
  const bounds = store.get('windowBounds') || {};
  const offset = windows.size ? 28 * (windows.size % 5) : 0;
  const bw = new BrowserWindow({
    width: bounds.width || 1400,
    height: bounds.height || 900,
    x: typeof bounds.x === 'number' ? bounds.x + offset : undefined,
    y: typeof bounds.y === 'number' ? bounds.y + offset : undefined,
    minWidth: 800,
    minHeight: 500,
    title: APP_NAME,
    icon: isWin ? ICON_WIN : ICON_PNG,
    backgroundColor: effectiveTheme(store.get('settings').theme) === 'light' ? '#f3f3f3' : '#1e1e1e',
    show: false,
    webPreferences: {
      preload: path.join(APP_ROOT, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  windows.add(bw);
  if (!win || win.isDestroyed()) win = bw;
  const wcId = bw.webContents.id;
  const watcher = new FileWatcher((payload) => {
    if (!bw.isDestroyed()) bw.webContents.send('fs:changed', payload);
  });
  windowMeta.set(wcId, { dirtyCount: 0, forceClose: false, empty: !!empty, watcher });

  if (bounds.maximized && windows.size === 1) bw.maximize();

  bw.once('ready-to-show', () => bw.show());
  bw.on('focus', () => {
    win = bw;
  });
  bw.on('page-title-updated', (e) => e.preventDefault()); // 標題由程式控制（顯示方案 / 資料夾名稱）
  // 重新載入視窗時，前端的 LSP 用戶端會重建，舊的語言伺服器一併停止
  bw.webContents.on('did-start-loading', () => {
    if (bw === win) rendererReady = false;
  });
  bw.webContents.on('dom-ready', () => {
    if (windows.size <= 1) {
      if (lsp) lsp.stopAll();
      if (term) term.killAll();
      if (dbg) dbg.stop();
    }
  });
  bw.loadURL('app://fvs/src/renderer/index.html');

  // 外部連結用系統瀏覽器開啟
  bw.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  bw.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith('app://')) e.preventDefault();
  });

  bw.on('close', (e) => {
    saveBounds(bw);
    const meta = windowMeta.get(wcId);
    if (!meta || meta.forceClose || meta.dirtyCount === 0) return;
    e.preventDefault();
    const choice = dialog.showMessageBoxSync(bw, {
      type: 'warning',
      buttons: ['全部儲存', '不要儲存', '取消'],
      defaultId: 0,
      cancelId: 2,
      message: `有 ${meta.dirtyCount} 個檔案尚未儲存。`,
      detail: '要在關閉前儲存變更嗎？',
    });
    if (choice === 0) bw.webContents.send('app:save-all-then-close');
    else if (choice === 1) {
      meta.forceClose = true;
      bw.close();
    }
  });
  bw.on('closed', () => {
    const meta = windowMeta.get(wcId);
    if (meta && meta.watcher) meta.watcher.closeAll();
    windowMeta.delete(wcId);
    windows.delete(bw);
    if (win === bw) win = [...windows][0] || null;
  });
  return bw;
}

function saveBounds(bw = win) {
  if (!bw || bw.isDestroyed()) return;
  const b = bw.getNormalBounds();
  store.set('windowBounds', { ...b, maximized: bw.isMaximized() });
}

// ---------------------------------------------------------------- 開啟資料夾

async function openFolder(folder) {
  const resolved = path.resolve(folder);
  const st = fs.statSync(resolved, { throwIfNoEntry: false });
  if (!st || !st.isDirectory()) {
    store.removeRecentFolder(resolved);
    buildMenu();
    if (win) dialog.showMessageBox(win, { type: 'error', message: '找不到資料夾', detail: resolved });
    return null;
  }
  files.allowRoot(resolved);
  currentFolder = resolved;
  if (lsp) lsp.stopOthers(resolved);
  store.addRecentFolder(resolved);
  buildMenu();
  if (win) win.setTitle(`${path.basename(resolved)} — ${APP_NAME}`);
  return { path: resolved, name: path.basename(resolved) };
}

/** 開啟方案（.sln / .slnx）或專案檔；以方案所在資料夾為工作資料夾 */
async function openSolution(file, opts = {}) {
  const resolved = path.resolve(file);
  if (!fs.existsSync(resolved) || !solution.isSolutionFile(resolved)) {
    store.removeRecentFolder(resolved);
    buildMenu();
    if (win) dialog.showMessageBox(win, { type: 'error', message: '找不到方案或專案檔', detail: resolved });
    return null;
  }
  let sol;
  try {
    sol = await solution.loadSolution(resolved, opts);
  } catch (e) {
    if (win) dialog.showMessageBox(win, { type: 'error', message: '無法讀取方案', detail: e.message });
    return null;
  }
  files.allowRoot(sol.dir);
  files.allowFile(resolved);
  for (const d of sol.projectDirs) files.allowRoot(d); // 方案資料夾外的專案
  if (!opts.append) {
    currentFolder = sol.dir;
    if (lsp) lsp.stopOthers(sol.dir);
    if (win) win.setTitle(`${path.basename(resolved)} — ${APP_NAME}`);
  } else if (!currentFolder) {
    currentFolder = sol.dir;
  }
  store.addRecentFolder(resolved);
  buildMenu();
  return { folder: { path: sol.dir, name: path.basename(sol.dir) }, solution: sol };
}

async function pickSolution(opts = {}) {
  const r = await dialog.showOpenDialog(win, {
    title: opts.append ? '多開方案（加入方案或專案）' : '開啟方案或專案',
    defaultPath: currentFolder || undefined,
    properties: ['openFile'],
    filters: [
      { name: '方案與專案', extensions: ['sln', 'slnx', 'vbproj', 'csproj', 'fsproj', 'njsproj', 'phpproj'] },
      { name: '所有檔案', extensions: ['*'] },
    ],
  });
  if (r.canceled || !r.filePaths[0]) return null;
  return openSolution(r.filePaths[0], opts);
}

/** 最近開啟清單裡可能是資料夾，也可能是方案檔 */
async function openRecent(p) {
  if (solution.isSolutionFile(p)) {
    const r = await openSolution(p);
    if (r && win) win.webContents.send('open-solution', r);
  } else {
    const r = await openFolder(p);
    if (r && win) win.webContents.send('open-folder', r);
  }
}

async function pickFolder() {
  const r = await dialog.showOpenDialog(win, { title: '開啟資料夾', properties: ['openDirectory'] });
  if (r.canceled || !r.filePaths[0]) return null;
  return openFolder(r.filePaths[0]);
}

async function pickFiles() {
  const r = await dialog.showOpenDialog(win, {
    title: '開啟檔案',
    defaultPath: currentFolder || undefined,
    properties: ['openFile', 'multiSelections'],
  });
  if (r.canceled) return [];
  r.filePaths.forEach((f) => files.allowFile(f));
  return r.filePaths;
}

function sendMenu(cmd, arg) {
  const w = targetWin();
  if (w) w.webContents.send('menu', { cmd, arg });
}

// ---------------------------------------------------------------- 選單

function buildMenu() {
  const recent = store.get('recentFolders') || [];
  const recentItems = recent.length
    ? [
        ...recent.map((f) => ({
          label: f,
          click: () => openRecent(f),
        })),
        { type: 'separator' },
        { label: '清除最近開啟清單', click: () => (store.clearRecent(), buildMenu()) },
      ]
    : [{ label: '（沒有項目）', enabled: false }];

  const template = [
    ...(isMac
      ? [
          {
            label: APP_NAME,
            submenu: [
              { role: 'about', label: `關於 ${APP_NAME}` },
              { type: 'separator' },
              { role: 'hide', label: `隱藏 ${APP_NAME}` },
              { role: 'hideOthers', label: '隱藏其他' },
              { role: 'unhide', label: '全部顯示' },
              { type: 'separator' },
              { role: 'quit', label: `結束 ${APP_NAME}` },
            ],
          },
        ]
      : []),
    {
      label: '檔案',
      submenu: [
        {
          label: '新增視窗',
          accelerator: 'CmdOrCtrl+Shift+N',
          click: () => createWindow({ empty: true }),
        },
        { type: 'separator' },
        {
          label: '開啟方案或專案…',
          accelerator: 'CmdOrCtrl+Shift+O',
          click: async () => {
            const r = await pickSolution();
            const w = targetWin();
            if (r && w) w.webContents.send('open-solution', r);
          },
        },
        {
          label: '多開方案（加入其他方案）…',
          click: () => sendMenu('addSolution'),
        },
        {
          label: '關閉方案',
          click: () => sendMenu('closeSolution'),
        },
        {
          label: '開啟資料夾…',
          accelerator: 'CmdOrCtrl+Alt+Shift+O',
          click: async () => {
            const r = await pickFolder();
            const w = targetWin();
            if (r && w) w.webContents.send('open-folder', r);
          },
        },
        {
          label: '開啟檔案…',
          accelerator: 'CmdOrCtrl+O',
          click: async () => {
            const list = await pickFiles();
            list.forEach((f) => sendMenu('openFile', f));
          },
        },
        { label: '最近開啟', submenu: recentItems },
        { type: 'separator' },
        { label: '新增項目…', accelerator: 'CmdOrCtrl+Shift+A', click: () => sendMenu('newItem') },
        { type: 'separator' },
        { label: '前往檔案…', accelerator: 'CmdOrCtrl+P', click: () => sendMenu('quickOpen') },
        { label: '移至檔案中的符號…', accelerator: 'CmdOrCtrl+T', click: () => sendMenu('quickOpen', '@') },
        { type: 'separator' },
        {
          label: '偏好設定',
          submenu: [
            { label: '選項…', accelerator: 'CmdOrCtrl+,', click: () => sendMenu('openOptions') },
            { label: '文字編輯器副檔名對應…', click: () => sendMenu('openOptions', 'textEditor.fileExtension') },
            { label: '專案設定 (.fvs/settings.json)…', click: () => sendMenu('openWorkspaceSettings') },
            { type: 'separator' },
            { label: '語言伺服器設定…', click: () => sendMenu('openLspConfig') },
          ],
        },
        { type: 'separator' },
        { label: '儲存', accelerator: 'CmdOrCtrl+S', click: () => sendMenu('save') },
        { label: '全部儲存', accelerator: 'CmdOrCtrl+Alt+S', click: () => sendMenu('saveAll') },
        { type: 'separator' },
        { label: '關閉分頁', accelerator: 'CmdOrCtrl+W', click: () => sendMenu('closeTab') },
        { label: '關閉全部分頁', accelerator: 'CmdOrCtrl+Shift+W', click: () => sendMenu('closeAllTabs') },
        ...(isMac ? [] : [{ type: 'separator' }, { role: 'quit', label: '結束' }]),
      ],
    },
    {
      label: '編輯',
      submenu: [
        { label: '復原', accelerator: 'CmdOrCtrl+Z', click: () => sendMenu('editor', 'undo') },
        { label: '取消復原', accelerator: isMac ? 'Cmd+Shift+Z' : 'Ctrl+Y', click: () => sendMenu('editor', 'redo') },
        { type: 'separator' },
        { role: 'cut', label: '剪下' },
        { role: 'copy', label: '複製' },
        { role: 'paste', label: '貼上' },
        { role: 'selectAll', label: '全選' },
        { type: 'separator' },
        { label: '尋找', accelerator: 'CmdOrCtrl+F', click: () => sendMenu('editor', 'actions.find') },
        {
          label: '取代',
          accelerator: isMac ? 'Cmd+Alt+F' : 'Ctrl+H',
          click: () => sendMenu('editor', 'editor.action.startFindReplaceAction'),
        },
        { label: '移至行…', accelerator: 'Ctrl+G', click: () => sendMenu('quickOpen', ':') },
        { type: 'separator' },
        { label: '在檔案中尋找', accelerator: 'CmdOrCtrl+Shift+F', click: () => sendMenu('searchView', 'find') },
        { label: '在檔案中取代', accelerator: 'CmdOrCtrl+Shift+H', click: () => sendMenu('searchView', 'replace') },
        { type: 'separator' },
        { label: '移至定義', accelerator: 'F12', click: () => sendMenu('editor', 'editor.action.revealDefinition') },
        { label: '尋找所有參考', accelerator: 'Shift+F12', click: () => sendMenu('editor', 'editor.action.goToReferences') },
        { label: '重新命名符號', accelerator: 'F2', click: () => sendMenu('editor', 'editor.action.rename') },
        { label: '觸發建議', accelerator: 'Ctrl+Space', click: () => sendMenu('editor', 'editor.action.triggerSuggest') },
        { type: 'separator' },
        {
          label: '切換行註解',
          accelerator: 'CmdOrCtrl+/',
          click: () => sendMenu('editor', 'editor.action.commentLine'),
        },
        {
          label: '格式化文件',
          accelerator: 'Shift+Alt+F',
          click: () => sendMenu('editor', 'editor.action.formatDocument'),
        },
        {
          label: '執行程式碼清除',
          accelerator: 'CmdOrCtrl+Shift+L',
          click: () => sendMenu('codeCleanup'),
        },
        { type: 'separator' },
        {
          label: '書籤',
          submenu: [
            { label: '切換書籤', accelerator: 'CmdOrCtrl+Alt+K', click: () => sendMenu('bookmark', 'toggle') },
            { label: '下一個書籤', accelerator: 'Alt+PageDown', click: () => sendMenu('bookmark', 'next') },
            { label: '上一個書籤', accelerator: 'Alt+PageUp', click: () => sendMenu('bookmark', 'prev') },
            { label: '檢視所有書籤…', click: () => sendMenu('bookmark', 'list') },
            { type: 'separator' },
            { label: '清除所有書籤', click: () => sendMenu('bookmark', 'clear') },
          ],
        },
      ],
    },
    {
      label: '檢視',
      submenu: [
        { label: '方案總管', accelerator: 'CmdOrCtrl+Shift+E', click: () => sendMenu('showView', 'explorer') },
        { label: '搜尋', click: () => sendMenu('searchView', 'find') },
        { label: '原始檔控制', accelerator: 'Ctrl+Shift+G', click: () => sendMenu('git', 'view') },
        { label: '切換側邊欄', accelerator: 'CmdOrCtrl+B', click: () => sendMenu('toggleSidebar') },
        { type: 'separator' },
        { label: '終端機', accelerator: 'Ctrl+`', click: () => sendMenu('panel', 'terminal') },
        { label: '新增終端機', accelerator: 'Ctrl+Shift+`', click: () => sendMenu('newTerminal') },
        { label: '問題', accelerator: 'CmdOrCtrl+Shift+M', click: () => sendMenu('panel', 'problems') },
        { label: '輸出', accelerator: 'CmdOrCtrl+Shift+U', click: () => sendMenu('panel', 'output') },
        { label: '切換下方面板', accelerator: 'CmdOrCtrl+J', click: () => sendMenu('togglePanel') },
        { label: '標準工具列', click: () => sendMenu('toggleToolbar') },
        { label: '編輯器導覽列', click: () => sendMenu('toggleNavbar') },
        { label: '向右分割編輯器', accelerator: 'CmdOrCtrl+\\', click: () => sendMenu('toggleSplit') },
        {
          label: 'WebUI 設計器檢視',
          submenu: [
            { label: '設計', click: () => sendMenu('webDesigner', 'design') },
            { label: '分割（原始碼＋設計）', click: () => sendMenu('webDesigner', 'split') },
            { label: '原始碼', click: () => sendMenu('webDesigner', 'source') },
          ],
        },
        { label: '自動換行', accelerator: 'Alt+Z', click: () => sendMenu('toggleWordWrap') },
        { type: 'separator' },
        { label: '放大字型', accelerator: 'CmdOrCtrl+=', click: () => sendMenu('fontSize', 1) },
        { label: '縮小字型', accelerator: 'CmdOrCtrl+-', click: () => sendMenu('fontSize', -1) },
        { label: '重設字型大小', accelerator: 'CmdOrCtrl+0', click: () => sendMenu('fontSize', 0) },
        { type: 'separator' },
        {
          label: '佈景主題',
          submenu: [
            { label: '深色模式', type: 'radio', checked: !store || (store.get('settings').theme || 'dark') === 'dark', click: () => sendMenu('theme', 'dark') },
            { label: '亮色模式', type: 'radio', checked: !!(store && store.get('settings').theme === 'light'), click: () => sendMenu('theme', 'light') },
            { label: '跟隨系統', type: 'radio', checked: !!(store && store.get('settings').theme === 'system'), click: () => sendMenu('theme', 'system') },
          ],
        },
        { type: 'separator' },
        { label: '下一個分頁', accelerator: 'Ctrl+Tab', click: () => sendMenu('nextTab', 1) },
        { label: '上一個分頁', accelerator: 'Ctrl+Shift+Tab', click: () => sendMenu('nextTab', -1) },
        { type: 'separator' },
        { role: 'reload', label: '重新載入視窗', accelerator: 'CmdOrCtrl+Shift+R' },
        { role: 'toggleDevTools', label: '開發人員工具' },
        { role: 'togglefullscreen', label: '全螢幕' },
      ],
    },
    {
      label: '建置',
      submenu: [
        { label: '建置', accelerator: 'CmdOrCtrl+Shift+B', click: () => sendMenu('task', 'build') },
        { label: '重建', click: () => sendMenu('task', 'rebuild') },
        { label: '清除', click: () => sendMenu('task', 'clean') },
        { type: 'separator' },
        { label: '執行（不偵錯）', click: () => sendMenu('task', 'run') },
        { label: '停止執行中的工作', click: () => sendMenu('stopTasks') },
        { type: 'separator' },
        { label: '執行目前檔案', accelerator: 'CmdOrCtrl+Alt+N', click: () => sendMenu('runFile') },
        { label: '檢查目前檔案語法', click: () => sendMenu('checkFile') },
        { label: '執行工作…', accelerator: 'CmdOrCtrl+Alt+T', click: () => sendMenu('pickTask') },
        { type: 'separator' },
        {
          label: '組態',
          submenu: [
            { label: 'Debug', type: 'radio', checked: (store && store.get('settings').buildConfig) !== 'Release', click: () => sendMenu('config', 'Debug') },
            { label: 'Release', type: 'radio', checked: (store && store.get('settings').buildConfig) === 'Release', click: () => sendMenu('config', 'Release') },
          ],
        },
      ],
    },
    {
      label: '偵錯',
      submenu: [
        { label: '開始偵錯 / 繼續', accelerator: 'F5', click: () => sendMenu('debug', 'start') },
        { label: '啟動但不偵錯', accelerator: 'Ctrl+F5', click: () => sendMenu('task', 'run') },
        { label: '停止偵錯', accelerator: 'Shift+F5', click: () => sendMenu('debug', 'stop') },
        { label: '重新啟動', accelerator: 'CmdOrCtrl+Shift+F5', click: () => sendMenu('debug', 'restart') },
        { label: '偵錯目前的檔案', click: () => sendMenu('debug', 'startFile') },
        { type: 'separator' },
        { label: '全部中斷', accelerator: 'F6', click: () => sendMenu('debug', 'pause') },
        { label: '不進入函式', accelerator: 'F10', click: () => sendMenu('debug', 'next') },
        { label: '逐步執行', accelerator: 'F11', click: () => sendMenu('debug', 'stepIn') },
        { label: '跳離函式', accelerator: 'Shift+F11', click: () => sendMenu('debug', 'stepOut') },
        { type: 'separator' },
        { label: '切換中斷點', accelerator: 'F9', click: () => sendMenu('debug', 'toggleBreakpoint') },
        { label: '刪除所有中斷點', accelerator: 'CmdOrCtrl+Shift+F9', click: () => sendMenu('debug', 'clearBreakpoints') },
        { type: 'separator' },
        { label: '偵錯主控台', accelerator: 'CmdOrCtrl+Shift+Y', click: () => sendMenu('panel', 'debug') },
        { label: '執行與偵錯檢視', click: () => sendMenu('showView', 'debug') },
        { label: '.NET 偵錯工具（netcoredbg）設定…', click: () => sendMenu('debug', 'netcoredbg') },
      ],
    },
    {
      label: 'Git',
      submenu: [
        { label: '原始檔控制', accelerator: 'Ctrl+Shift+G', click: () => sendMenu('git', 'view') },
        { label: '提交…', click: () => sendMenu('git', 'commit') },
        { type: 'separator' },
        { label: '拉取', click: () => sendMenu('git', 'pull') },
        { label: '推送', click: () => sendMenu('git', 'push') },
        { label: '擷取', click: () => sendMenu('git', 'fetch') },
        { label: '同步（拉取後推送）', click: () => sendMenu('git', 'sync') },
        { type: 'separator' },
        { label: '切換分支…', click: () => sendMenu('git', 'branch') },
        { label: '建立分支…', click: () => sendMenu('git', 'createBranch') },
        { type: 'separator' },
        { label: '比較目前檔案的變更', click: () => sendMenu('git', 'diffFile') },
        { label: '暫存目前檔案', click: () => sendMenu('git', 'stageFile') },
        { label: '目前檔案的歷程記錄', click: () => sendMenu('git', 'history') },
        { label: '提交歷程記錄', click: () => sendMenu('git', 'logAll') },
      ],
    },
    {
      label: '工具',
      submenu: [
        { label: '選項…', click: () => sendMenu('openOptions') },
        { label: '文字編輯器副檔名對應…', click: () => sendMenu('openOptions', 'textEditor.fileExtension') },
        { type: 'separator' },
        { label: '語言伺服器設定…', click: () => sendMenu('openLspConfig') },
      ],
    },
    {
      label: '視窗',
      submenu: [{ role: 'minimize', label: '最小化' }, { role: 'zoom', label: '縮放' }],
    },
    ...(isMac
      ? []
      : [
          {
            label: '說明',
            submenu: [
              {
                label: `關於 ${APP_NAME}`,
                click: () =>
                  dialog.showMessageBox(win, {
                    type: 'info',
                    title: `關於 ${APP_NAME}`,
                    message: `${APP_NAME} ${APP_VERSION}`,
                    detail: `VB.NET · C# · Java · Node.js · JavaScript · PHP\nElectron ${process.versions.electron} · Node.js ${process.versions.node}`,
                    buttons: ['確定'],
                  }),
              },
            ],
          },
        ]),
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ---------------------------------------------------------------- IPC

function registerIpc() {
  ipcMain.handle('dialog:openFolder', () => pickFolder());
  ipcMain.handle('dialog:openFiles', () => pickFiles());
  ipcMain.handle('folder:open', (_e, folder) => openFolder(folder));
  ipcMain.handle('dialog:openSolution', (_e, opts) => pickSolution(opts || {}));
  ipcMain.handle('solution:open', (_e, file, opts) => openSolution(file, opts));
  ipcMain.on('window:setTitle', (e, title) => {
    const w = targetWin(e);
    if (w) w.setTitle(title ? `${title} — ${APP_NAME}` : APP_NAME);
  });
  ipcMain.handle('window:new', () => {
    createWindow({ empty: true });
    return true;
  });
  ipcMain.handle('solution:reload', async (_e, file, opts) => {
    if (!files.isAllowed(file)) throw new Error('不允許存取此方案');
    const sol = await solution.loadSolution(file, opts);
    for (const d of sol.projectDirs) files.allowRoot(d);
    return sol;
  });
  ipcMain.handle('path:isSolution', (_e, p) => solution.isSolutionFile(p));
  // ---- 第 4 階段：檔案與專案操作
  const OPS = new Set([
    'newItem', 'newFolder', 'renamePath', 'movePaths', 'renameJavaPackage', 'deletePaths', 'includeInProject', 'addExisting', 'addExistingFolders', 'syncProjectFolder',
    'slnAddExistingProject', 'slnRemoveProject', 'slnAddFolder', 'slnNewProject', 'addAssemblyRef', 'addProjectRef', 'removeRef',
    'addPackage', 'removePackage',
  ]);
  const PATH_KEYS = new Set(['path', 'dir', 'targetDir', 'slnPath', 'baseDir', 'refProjPath', 'srcRoot', 'projPath', 'projectDir']);
  /** 檢查參數裡所有路徑都在允許的範圍內 */
  const checkPaths = (v, key) => {
    if (typeof v === 'string' && PATH_KEYS.has(key) && path.isAbsolute(v) && !files.isAllowed(v)) throw new Error(`不允許存取：${v}`);
    if (Array.isArray(v)) for (const x of v) if (typeof x === 'string' && (key === 'paths' || key === 'sources') && !files.isAllowed(x)) throw new Error(`不允許存取：${x}`);
    if (v && typeof v === 'object' && !Array.isArray(v)) for (const [k, x] of Object.entries(v)) checkPaths(x, k);
  };
  ipcMain.handle('ops:run', async (_e, name, args) => {
    if (!OPS.has(name)) throw new Error(`不支援的操作：${name}`);
    checkPaths(args, '');
    const r = await ops[name](args, (p) => shell.trashItem(p));
    // 新建立的專案資料夾（可能在方案資料夾外）也要能存取
    if (r && r.dir) files.allowRoot(r.dir);
    return r || {};
  });
  ipcMain.handle('ops:templates', (_e, lang) => ({ items: ops.templatesFor(lang), projects: ops.PROJECT_TEMPLATES }));
  ipcMain.handle('ops:latest', (_e, args) => ops.latestVersion(args, (url) => net.fetch(url, { headers: { 'User-Agent': 'FakeVisualStudio' } })));
  ipcMain.handle('dialog:pickFiles', async (e, opts = {}) => {
    const w = targetWin(e);
    const r = await dialog.showOpenDialog(w, {
      title: opts.title || '選擇檔案',
      defaultPath: opts.defaultPath || currentFolder || undefined,
      properties: ['openFile', ...(opts.multi ? ['multiSelections'] : [])],
      filters: opts.filters,
    });
    if (r.canceled) return [];
    r.filePaths.forEach((f) => files.allowFile(f));
    return r.filePaths;
  });
  ipcMain.handle('dialog:pickFolders', async (e, opts = {}) => {
    const w = targetWin(e);
    const r = await dialog.showOpenDialog(w, {
      title: opts.title || '選擇資料夾',
      defaultPath: opts.defaultPath || currentFolder || undefined,
      properties: ['openDirectory', ...(opts.multi ? ['multiSelections'] : [])],
    });
    if (r.canceled) return [];
    r.filePaths.forEach((d) => files.allowRoot(d));
    return r.filePaths;
  });
  ipcMain.handle('fs:copyPath', (_e, text) => {
    require('electron').clipboard.writeText(String(text));
  });
  // 右鍵選單（原生）：回傳選到的 id，取消則為 null
  ipcMain.handle('menu:popup', (_e, items) =>
    new Promise((resolve) => {
      let chosen = null;
      const build = (list) =>
        list.map((it) =>
          it.type === 'separator'
            ? { type: 'separator' }
            : {
                label: it.label,
                enabled: it.enabled !== false,
                accelerator: it.accelerator,
                registerAccelerator: false,
                submenu: it.submenu ? build(it.submenu) : undefined,
                click: it.submenu ? undefined : () => (chosen = it.id),
              }
        );
      Menu.buildFromTemplate(build(items)).popup({ window: win, callback: () => setTimeout(() => resolve(chosen), 50) });
    })
  );

  // ---- 第 5 階段：終端機與建置
  ipcMain.handle('term:info', () => term.info());
  ipcMain.handle('term:create', (_e, opts) => term.create(opts || {}));
  ipcMain.on('term:write', (_e, { id, data }) => term.write(id, data));
  ipcMain.on('term:resize', (_e, { id, cols, rows }) => term.resize(id, cols, rows));
  ipcMain.handle('term:kill', (_e, id) => term.kill(id));
  // Git：只允許在已開啟的資料夾裡操作
  const GIT_OPS = {
    status: (a) => gitSvc.status(a.dir),
    show: (a) => gitSvc.show(a.root, a.file, a.ref, a.encoding),
    stage: (a) => gitSvc.stage(a.root, a.files),
    unstage: (a) => gitSvc.unstage(a.root, a.files),
    discard: (a) => gitSvc.discard(a.root, a.items, (p) => shell.trashItem(p)),
    commit: (a) => gitSvc.commit(a.root, a.message, a.opts || {}),
    lastMessage: (a) => gitSvc.lastCommitMessage(a.root),
    branches: (a) => gitSvc.branches(a.root),
    checkout: (a) => gitSvc.checkout(a.root, a.name, a.opts || {}),
    init: (a) => gitSvc.init(a.dir),
    log: (a) => gitSvc.log(a.root, a.opts || {}),
    remoteCommand: (a) => gitSvc.remoteCommand(a.root, a.op),
  };
  ipcMain.handle('git:run', async (_e, name, args = {}) => {
    const op = GIT_OPS[name];
    if (!op) throw new Error('不支援的 Git 操作：' + name);
    const where = args.root || args.dir;
    if (!where || !files.isRelated(where)) throw new Error('資料夾不在目前開啟的範圍內');
    return op(args);
  });

  // 偵錯
  ipcMain.handle('debug:start', async (_e, config, bps, filters) => {
    try {
      return await dbg.start(config, bps, filters);
    } catch (e) {
      return { error: e.message, code: e.code || null };
    }
  });
  ipcMain.handle('debug:request', async (_e, command, args) => {
    try {
      return { body: await dbg.request(command, args) };
    } catch (e) {
      return { error: e.message };
    }
  });
  ipcMain.handle('debug:stop', () => dbg.stop());
  ipcMain.handle('debug:dotnetTarget', (_e, proj, cfg) => dotnetTargetPath(proj, cfg));

  ipcMain.handle('task:list', (_e, target) => buildTasks.tasksFor(target));
  ipcMain.handle('task:run', (_e, task) => term.runTask(task));
  ipcMain.handle('task:stop', (_e, id) => term.stopTask(id));

  ipcMain.handle('workspace:load', (_e, folder) => {
    if (!files.isAllowed(folder)) throw new Error('不允許存取此資料夾');
    return workspace.loadWorkspace(folder);
  });
  ipcMain.handle('fs:listDir', (_e, dir) => files.listDir(dir));
  ipcMain.handle('fs:readFile', (_e, file, forceEncoding) => files.readFile(file, forceEncoding));
  ipcMain.handle('fs:writeFile', async (_e, req) => {
    const r = await files.writeFile(req);
    // 語言伺服器設定檔存檔後立即套用
    if (r.ok && lsp && path.resolve(req.path) === path.resolve(lsp.configFile)) lsp.reload();
    return r;
  });

  // ---- 跨檔搜尋 / 取代 / 檔案清單
  ipcMain.handle('search:start', async (e, req) => {
    const roots = searchService.normalizeRoots(req);
    if (!roots.length) throw new Error('沒有可搜尋的資料夾');
    if (roots.some((r) => !files.isAllowed(r))) throw new Error('不允許搜尋此資料夾');
    const prev = searchTokens.get(e.sender.id);
    if (prev) prev.cancelled = true;
    const token = { cancelled: false };
    searchTokens.set(e.sender.id, token);
    const summary = await searchService.search({ ...req, roots }, (batch) => {
      if (!token.cancelled && !e.sender.isDestroyed()) e.sender.send('search:batch', { id: req.id, files: batch });
    }, token);
    return { id: req.id, ...summary };
  });
  ipcMain.handle('search:cancel', (e) => {
    const t = searchTokens.get(e.sender.id);
    if (t) t.cancelled = true;
  });
  ipcMain.handle('search:replace', (_e, req) => searchService.replaceInFiles(req, files.isAllowed));
  ipcMain.handle('files:list', (_e, root) => {
    if (!files.isAllowed(root)) throw new Error('不允許存取此資料夾');
    return searchService.listFiles(root);
  });

  // ---- 語言伺服器
  ipcMain.handle('lsp:ensure', (_e, languageId) => lsp.ensure(languageId, currentFolder));
  ipcMain.on('lsp:send', (_e, { serverId, message }) => lsp.sendTo(serverId, message));
  ipcMain.handle('lsp:restart', (_e, serverId) => lsp.restart(serverId));
  ipcMain.handle('lsp:roslynBuildTask', () => lsp.roslynBuildTask());
  ipcMain.handle('lsp:list', () => lsp.list());
  ipcMain.handle('lsp:configPath', () => {
    const p = lsp.ensureConfigFile();
    files.allowFile(p);
    return p;
  });
  ipcMain.handle('lsp:logFile', (_e, serverId) => {
    const p = lsp.getLog(serverId);
    if (p) files.allowFile(p);
    return p;
  });
  ipcMain.handle('fs:stat', (_e, p) => files.stat(p));
  ipcMain.handle('fs:reveal', (_e, p) => {
    if (files.isAllowed(p)) shell.showItemInFolder(p);
  });
  ipcMain.on('fs:watchRoots', (e, roots) => {
    const meta = windowMeta.get(e.sender.id);
    if (!meta || !meta.watcher) return;
    const allowed = (roots || []).filter((r) => typeof r === 'string' && files.isAllowed(r));
    meta.watcher.setRoots(allowed);
  });
  ipcMain.handle('fs:editorConfig', async (_e, filePath) => {
    if (!filePath || !files.isAllowed(filePath)) return {};
    try {
      const { parseEditorConfig, resolveEditorConfigProps } = await getEditorConfigMod();
      const target = path.resolve(filePath);
      const chain = [];
      let dir = path.dirname(target);
      for (let i = 0; i < 20; i++) {
        const cfg = path.join(dir, '.editorconfig');
        if (fs.existsSync(cfg)) {
          const parsed = parseEditorConfig(fs.readFileSync(cfg, 'utf8'));
          chain.unshift({ relPath: path.relative(dir, target), parsed });
          if (parsed.root) break;
        }
        const parent = path.dirname(dir);
        if (parent === dir) break;
        dir = parent;
      }
      return chain.length ? resolveEditorConfigProps(chain) : {};
    } catch {
      return {};
    }
  });

  ipcMain.handle('dialog:ask', async (e, opts) => {
    const w = targetWin(e);
    const r = await dialog.showMessageBox(w, {
      type: opts.type || 'question',
      buttons: opts.buttons || ['確定', '取消'],
      defaultId: opts.defaultId ?? 0,
      cancelId: opts.cancelId ?? (opts.buttons ? opts.buttons.length - 1 : 1),
      message: opts.message || '',
      detail: opts.detail || '',
    });
    return r.response;
  });

  ipcMain.handle('state:get', (e) => {
    rendererReady = true;
    const meta = windowMeta.get(e.sender.id);
    const isEmpty = !!(meta && meta.empty);
    return {
      platform: process.platform,
      version: APP_VERSION,
      recentFolders: store.get('recentFolders'),
      lastFolder: isEmpty ? null : store.get('lastFolder'),
      sidebarWidth: store.get('sidebarWidth'),
      settings: store.get('settings'),
      encodings: encoding.ENCODINGS,
      startupFolder: isEmpty ? null : getStartupFolder(),
    };
  });
  ipcMain.handle('theme:system', () => (nativeTheme.shouldUseDarkColors ? 'dark' : 'light'));
  ipcMain.handle('settings:set', (_e, patch) => {
    const s = store.updateSettings(patch);
    if (patch.fallbackEncoding) encoding.setFallbackEncoding(patch.fallbackEncoding);
    if (patch.theme) {
      applyNativeTheme(patch.theme);
      buildMenu();
    }
    return s;
  });
  ipcMain.handle('settings:workspace', (_e, dir) => {
    if (!dir || !files.isAllowed(dir)) return {};
    return workspaceSettings.readWorkspaceSettings(dir);
  });
  ipcMain.handle('settings:openWorkspaceFile', (_e, dir) => {
    if (!dir || !files.isAllowed(dir)) throw new Error('請先開啟資料夾或方案');
    const p = workspaceSettings.ensureWorkspaceSettingsFile(dir);
    files.allowFile(p);
    return p;
  });
  ipcMain.handle('state:setSidebarWidth', (_e, w) => store.set('sidebarWidth', w));
  ipcMain.handle('recent:remove', (_e, f) => {
    store.removeRecentFolder(f);
    buildMenu();
    return store.get('recentFolders');
  });

  ipcMain.on('app:dirtyCount', (e, n) => {
    const meta = windowMeta.get(e.sender.id);
    if (meta) meta.dirtyCount = n;
    const w = targetWin(e);
    if (w && isMac) w.setDocumentEdited(n > 0);
  });
  ipcMain.on('app:closeNow', (e) => {
    const meta = windowMeta.get(e.sender.id);
    if (meta) meta.forceClose = true;
    const w = targetWin(e);
    if (w) w.close();
  });
}

/** 從參數中找出要開啟的資料夾或方案／專案檔 */
function pathFromArgs(args) {
  for (const a of args) {
    if (!a || a.startsWith('-')) continue;
    const p = path.resolve(a);
    if (!fs.existsSync(p) || p === APP_ROOT) continue;
    if (fs.statSync(p).isDirectory() || solution.isSolutionFile(p)) return p;
  }
  return null;
}

/** 啟動時要開啟的資料夾或方案：Finder／檔案總管雙擊的檔案，或命令列 npm start -- /path/to/folder */
function getStartupFolder() {
  if (pendingOpenPath) {
    const p = pendingOpenPath;
    pendingOpenPath = null;
    return p;
  }
  return pathFromArgs(process.argv.slice(app.isPackaged ? 1 : 2));
}

// ---------------------------------------------------------------- 從作業系統開啟（雙擊 .sln 等）

let pendingOpenPath = null;
let rendererReady = false; // 前端已讀取啟動狀態，之後的開啟要求直接送過去

function openFromOS(p) {
  if (!p) return;
  if (!win || win.isDestroyed() || !rendererReady) {
    pendingOpenPath = p; // 視窗還沒準備好：當成啟動時要開的
    return;
  }
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
  openRecent(p);
}

// macOS：Finder 雙擊或拖到 Dock 圖示（程式未啟動時會在 ready 之前觸發）
app.on('open-file', (e, p) => {
  e.preventDefault();
  if (fs.existsSync(p) && (fs.statSync(p).isDirectory() || solution.isSolutionFile(p))) openFromOS(p);
});

// Windows：已經開著時再雙擊檔案，交給原本的視窗開啟，不再開第二個程式
if (app.isPackaged && process.platform === 'win32') {
  if (!app.requestSingleInstanceLock()) app.quit();
  else
    app.on('second-instance', (_e, argv) => {
      const p = pathFromArgs(argv.slice(1));
      if (p) openFromOS(p);
      else if (win) {
        if (win.isMinimized()) win.restore();
        win.focus();
      }
    });
}

// ---------------------------------------------------------------- 啟動

app.whenReady().then(() => {
  store = new Store(app.getPath('userData'));
  encoding.setFallbackEncoding(store.get('settings').fallbackEncoding);
  applyNativeTheme(store.get('settings').theme);
  nativeTheme.on('updated', () => {
    const sys = nativeTheme.shouldUseDarkColors ? 'dark' : 'light';
    if (store && store.get('settings').theme === 'system') applyNativeTheme('system');
    for (const w of windows) {
      if (!w.isDestroyed()) w.webContents.send('theme:systemChanged', sys);
    }
  });

  // 開發模式下 Dock 會顯示 Electron 預設圖示，這裡換成自己的
  if (isMac && app.dock && fs.existsSync(ICON_PNG)) app.dock.setIcon(ICON_PNG);
  app.setAboutPanelOptions({
    applicationName: APP_NAME,
    applicationVersion: APP_VERSION,
    version: '',
    copyright: 'VB.NET · C# · Java · Node.js · JavaScript · PHP',
    iconPath: ICON_PNG,
  });

  // app://fvs/<相對路徑> → 程式目錄下的檔案；app://fvs/__ws__/<工作區絕對路徑> → 專案資源（供 WebUI 設計預覽載入 CSS/圖片）
  protocol.handle('app', (req) => {
    const url = new URL(req.url);
    if (url.pathname.startsWith('/__ws__/')) {
      const raw = url.pathname.slice('/__ws__/'.length);
      const decoded = raw.split('/').map((seg) => decodeURIComponent(seg)).join('/');
      const fsPath = /^[A-Za-z]:\//.test(decoded) ? path.normalize(decoded) : path.normalize('/' + decoded);
      if (!files.isAllowed(fsPath)) {
        return new Response('Forbidden', { status: 403 });
      }
      if (!fs.existsSync(fsPath) || fs.statSync(fsPath).isDirectory()) {
        return new Response('Not Found', { status: 404 });
      }
      return net.fetch(pathToFileURL(fsPath).toString());
    }
    const rel = decodeURIComponent(url.pathname);
    const file = path.normalize(path.join(APP_ROOT, rel));
    if (!file.startsWith(APP_ROOT + path.sep)) {
      return new Response('Forbidden', { status: 403 });
    }
    return net.fetch(pathToFileURL(file).toString());
  });

  fixPath();
  lsp = new LspManager({
    userData: app.getPath('userData'),
    appDir: __dirname,
    initOptions: () => ({ fallbackEncoding: (store && store.get('settings').fallbackEncoding) || 'cp950' }),
    send: (channel, data) => {
      if (win && !win.isDestroyed()) win.webContents.send(channel, data);
    },
  });
  dbg = new DebugManager({
    send: (channel, data) => {
      if (win && !win.isDestroyed()) win.webContents.send(channel, data);
    },
    userData: app.getPath('userData'),
    getSettings: () => (store ? store.get('settings') : {}),
  });
  term = new TerminalManager((channel, data) => {
    if (win && !win.isDestroyed()) win.webContents.send(channel, data);
  });
  registerIpc();
  buildMenu();
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on('before-quit', () => {
  for (const meta of windowMeta.values()) if (meta.watcher) meta.watcher.closeAll();
  if (lsp) lsp.stopAll();
  if (term) term.killAll();
  if (dbg) dbg.stop();
});

app.on('window-all-closed', () => {
  app.quit();
});
