'use strict';
/**
 * 簡單的設定檔存取：最近開啟的資料夾、視窗大小、使用者設定
 * 存在 Electron userData 目錄下的 state.json
 */
const fs = require('fs');
const path = require('path');

const DEFAULTS = {
  recentFolders: [],
  lastFolder: null,
  windowBounds: { width: 1400, height: 900 },
  sidebarWidth: 280,
  settings: {
    fallbackEncoding: 'cp950', // 無法判斷編碼時的預設值（Big5）
    fontSize: 14,
    theme: 'dark', // dark | light
    wordWrap: 'off',
    tabSize: 4,
    minimap: true,
    renderWhitespace: 'selection', // none | boundary | selection | all
    showToolbar: true, // Visual Studio 上方標準工具列
    showNavbar: true, // 編輯器頂部導覽列（專案 / 類別 / 成員）
    autoSave: 'off', // off | afterDelay | onFocusChange
    autoSaveDelay: 1500, // 自動儲存延遲（毫秒）
    fileExtensions: {}, // 自訂副檔名對應，例如 { ejs: 'html' }
    extensionlessLanguage: '', // 無副檔名檔案對應的語言 id（空字串表示停用）
    bookmarks: {}, // 檔案路徑 → [line, ...]
    sessions: {}, // 工作區路徑 → { tabs: [{ path, pinned, line, col, scrollTop }], activePath }
    codeCleanup: {
      trimTrailingWhitespace: true,
      insertFinalNewline: true,
      trimFinalNewlines: true,
      formatOnCleanup: false,
      cleanupOnSave: false,
    },
    buildConfig: 'Debug',
    netcoredbgPath: '', // .NET 偵錯工具（netcoredbg）的路徑；空白則自動尋找
    breakpoints: {}, // 檔案路徑 → [{ line, condition, enabled }]
    debugExceptions: ['uncaught', 'user-unhandled'], // 在哪些例外狀況停下來
    diffInline: false,
  },
};

const MAX_RECENT = 12;

class Store {
  constructor(dir) {
    this.file = path.join(dir, 'state.json');
    this.data = structuredClone(DEFAULTS);
    try {
      const saved = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      this.data = { ...this.data, ...saved, settings: { ...DEFAULTS.settings, ...(saved.settings || {}) } };
    } catch {
      /* 第一次執行沒有設定檔 */
    }
  }

  get(key) {
    return this.data[key];
  }

  set(key, value) {
    this.data[key] = value;
    this.save();
  }

  updateSettings(patch) {
    this.data.settings = { ...this.data.settings, ...patch };
    this.save();
    return this.data.settings;
  }

  addRecentFolder(folder) {
    const list = this.data.recentFolders.filter((f) => f !== folder);
    list.unshift(folder);
    this.data.recentFolders = list.slice(0, MAX_RECENT);
    this.data.lastFolder = folder;
    this.save();
  }

  removeRecentFolder(folder) {
    this.data.recentFolders = this.data.recentFolders.filter((f) => f !== folder);
    if (this.data.lastFolder === folder) this.data.lastFolder = null;
    this.save();
  }

  clearRecent() {
    this.data.recentFolders = [];
    this.save();
  }

  save() {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify(this.data, null, 2), 'utf8');
    } catch (e) {
      console.error('無法儲存設定：', e.message);
    }
  }
}

module.exports = { Store };
