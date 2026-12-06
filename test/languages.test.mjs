import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import {
  languageOf,
  badgeOf,
  normalizeExt,
  setCustomLanguageMappings,
  getCustomLanguageMappings,
  experienceLabel,
} from '../src/renderer/languages.js';

const require = createRequire(import.meta.url);
const { Store } = require('../src/main/store.js');

test('normalizeExt 正規化副檔名並過濾無效字元', () => {
  assert.equal(normalizeExt('ejs'), 'ejs');
  assert.equal(normalizeExt('.EJS'), 'ejs');
  assert.equal(normalizeExt('  ..cshtml  '), 'cshtml');
  assert.equal(normalizeExt(''), '');
  assert.equal(normalizeExt('...'), '');
  assert.equal(normalizeExt('a/b'), '');
  assert.equal(normalizeExt('a b'), '');
});

test('自訂副檔名對應（例如 ejs → html）優先於預設值並反映在 badgeOf', () => {
  setCustomLanguageMappings({}, '');
  assert.equal(languageOf('index.ejs'), 'plaintext');
  assert.equal(badgeOf('index.ejs'), null);

  // 套用自訂對應：ejs → html、覆寫內建 inc → vb
  setCustomLanguageMappings({ '.EJS': 'html', inc: 'vb' }, '');
  assert.equal(languageOf('index.ejs'), 'html');
  assert.equal(languageOf('INDEX.EJS'), 'html');
  assert.deepEqual(badgeOf('index.ejs'), ['<>', 'b-html']);
  assert.equal(languageOf('legacy.inc'), 'vb');
  assert.equal(experienceLabel('html'), 'Web Form / HTML 編輯器');

  // 還原
  setCustomLanguageMappings({}, '');
  assert.equal(languageOf('index.ejs'), 'plaintext');
  assert.equal(languageOf('legacy.inc'), 'php');
});

test('將無副檔名的檔案對應到指定語言，且不覆蓋 Dockerfile 等精確檔名', () => {
  setCustomLanguageMappings({}, '');
  assert.equal(languageOf('README'), 'plaintext');
  assert.equal(languageOf('Dockerfile'), 'dockerfile');

  setCustomLanguageMappings({}, 'vb');
  assert.equal(languageOf('README'), 'vb');
  assert.deepEqual(badgeOf('README'), ['VB', 'b-vb']);
  // 精確檔名（Dockerfile / .gitignore）仍維持原對應
  assert.equal(languageOf('Dockerfile'), 'dockerfile');
  assert.equal(languageOf('.gitignore'), 'ini');

  // 停用後恢復為 plaintext
  setCustomLanguageMappings({}, '');
  assert.equal(languageOf('README'), 'plaintext');
  assert.deepEqual(getCustomLanguageMappings(), { fileExtensions: {}, extensionlessLanguage: '' });
});

test('Store 可正確持久化 fileExtensions 與 extensionlessLanguage', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fvs-store-'));
  try {
    const s1 = new Store(dir);
    assert.deepEqual(s1.get('settings').fileExtensions, {});
    assert.equal(s1.get('settings').extensionlessLanguage, '');

    s1.updateSettings({ fileExtensions: { ejs: 'html', tpl: 'html' }, extensionlessLanguage: 'vb' });

    const s2 = new Store(dir);
    assert.deepEqual(s2.get('settings').fileExtensions, { ejs: 'html', tpl: 'html' });
    assert.equal(s2.get('settings').extensionlessLanguage, 'vb');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
