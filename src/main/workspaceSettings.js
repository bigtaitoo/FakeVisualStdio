'use strict';
/**
 * 專案級設定（<工作區>/.fvs/settings.json）讀取與建立
 * 僅允許安全且合理的專案覆寫欄位，避免污染全域 state.json
 */
const fs = require('fs');
const path = require('path');

const ALLOWED_KEYS = new Set([
  'fallbackEncoding',
  'fontSize',
  'wordWrap',
  'tabSize',
  'minimap',
  'renderWhitespace',
  'fileExtensions',
  'extensionlessLanguage',
  'codeCleanup',
  'autoSave',
  'autoSaveDelay',
  'buildConfig',
]);

const DEFAULT_TEMPLATE = {
  tabSize: 4,
  wordWrap: 'off',
  fallbackEncoding: 'cp950',
  fileExtensions: {},
  extensionlessLanguage: '',
  codeCleanup: {
    trimTrailingWhitespace: true,
    insertFinalNewline: true,
    trimFinalNewlines: true,
    formatOnCleanup: false,
    cleanupOnSave: false,
  },
  autoSave: 'off',
  autoSaveDelay: 1500,
};

function workspaceSettingsPath(rootDir) {
  return path.join(path.resolve(rootDir), '.fvs', 'settings.json');
}

function readWorkspaceSettings(rootDir) {
  if (!rootDir) return {};
  const file = workspaceSettingsPath(rootDir);
  try {
    if (!fs.existsSync(file)) return {};
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const out = {};
    for (const [k, v] of Object.entries(raw)) {
      if (ALLOWED_KEYS.has(k)) out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}

function ensureWorkspaceSettingsFile(rootDir) {
  const file = workspaceSettingsPath(rootDir);
  if (!fs.existsSync(file)) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(DEFAULT_TEMPLATE, null, 2) + '\n', 'utf8');
  }
  return file;
}

/** 合併全域設定與專案級設定（物件欄位如 fileExtensions、codeCleanup 採淺層合併） */
function mergeWorkspaceSettings(globalSettings, wsSettings) {
  if (!wsSettings || !Object.keys(wsSettings).length) return { ...globalSettings };
  return {
    ...globalSettings,
    ...wsSettings,
    fileExtensions: {
      ...(globalSettings.fileExtensions || {}),
      ...(wsSettings.fileExtensions || {}),
    },
    codeCleanup: {
      ...(globalSettings.codeCleanup || {}),
      ...(wsSettings.codeCleanup || {}),
    },
  };
}

module.exports = {
  workspaceSettingsPath,
  readWorkspaceSettings,
  ensureWorkspaceSettingsFile,
  mergeWorkspaceSettings,
};
