import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { parseEditorConfig, resolveEditorConfigProps } from '../src/shared/editorConfig.mjs';

const require = createRequire(import.meta.url);
const { shouldIgnore } = require('../src/main/fileWatcher.js');
const {
  readWorkspaceSettings,
  ensureWorkspaceSettingsFile,
  mergeWorkspaceSettings,
} = require('../src/main/workspaceSettings.js');
const { Store } = require('../src/main/store.js');

test('.editorconfig 解析與階層覆寫規則', () => {
  const rootCfg = parseEditorConfig(`
    root = true

    [*]
    indent_style = space
    indent_size = 4
    end_of_line = crlf
    charset = utf-8-bom
    trim_trailing_whitespace = true
    insert_final_newline = true

    [*.{js,ts}]
    indent_size = 2
    end_of_line = lf
  `);
  assert.equal(rootCfg.root, true);

  const subCfg = parseEditorConfig(`
    [*.js]
    indent_style = tab
    tab_width = 4
  `);

  const csProps = resolveEditorConfigProps([{ relPath: 'src/Order.cs', parsed: rootCfg }]);
  assert.deepEqual(csProps, {
    insertSpaces: true,
    tabSize: 4,
    eol: '\r\n',
    encoding: 'utf8',
    bom: true,
    trimTrailingWhitespace: true,
    insertFinalNewline: true,
  });

  const jsProps = resolveEditorConfigProps([
    { relPath: 'web/app.js', parsed: rootCfg },
    { relPath: 'app.js', parsed: subCfg },
  ]);
  assert.equal(jsProps.insertSpaces, false);
  assert.equal(jsProps.tabSize, 4);
  assert.equal(jsProps.eol, '\n');
});

test('FileWatcher shouldIgnore 正確過濾建置與依賴目錄', () => {
  assert.equal(shouldIgnore('node_modules/pkg/index.js'), true);
  assert.equal(shouldIgnore('.git/HEAD'), true);
  assert.equal(shouldIgnore('App/bin/Debug/App.dll'), true);
  assert.equal(shouldIgnore('App/obj/project.assets.json'), true);
  assert.equal(shouldIgnore('src/OrderService.cs'), false);
  assert.equal(shouldIgnore('.fvs/settings.json'), false);
});

test('workspaceSettings 僅允許安全欄位並與全域設定正確合併', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fvs-ws-settings-'));
  try {
    const file = ensureWorkspaceSettingsFile(dir);
    assert.equal(fs.existsSync(file), true);
    fs.writeFileSync(
      file,
      JSON.stringify({
        tabSize: 2,
        fileExtensions: { ejs: 'html' },
        codeCleanup: { cleanupOnSave: true },
        unsafeKey: 'should-be-ignored',
      }),
      'utf8'
    );
    const ws = readWorkspaceSettings(dir);
    assert.equal(ws.tabSize, 2);
    assert.equal(ws.unsafeKey, undefined);

    const merged = mergeWorkspaceSettings(
      { tabSize: 4, fileExtensions: { tpl: 'html' }, codeCleanup: { trimTrailingWhitespace: true, cleanupOnSave: false } },
      ws
    );
    assert.equal(merged.tabSize, 2);
    assert.deepEqual(merged.fileExtensions, { tpl: 'html', ejs: 'html' });
    assert.equal(merged.codeCleanup.trimTrailingWhitespace, true);
    assert.equal(merged.codeCleanup.cleanupOnSave, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Store 支援自動儲存設定持久化', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fvs-autosave-'));
  try {
    const s1 = new Store(dir);
    assert.equal(s1.get('settings').autoSave, 'off');
    assert.equal(s1.get('settings').autoSaveDelay, 1500);
    s1.updateSettings({ autoSave: 'afterDelay', autoSaveDelay: 800 });

    const s2 = new Store(dir);
    assert.equal(s2.get('settings').autoSave, 'afterDelay');
    assert.equal(s2.get('settings').autoSaveDelay, 800);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
