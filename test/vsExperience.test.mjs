import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { cleanupText } from '../src/shared/codeCleanup.mjs';
import { parseSymbols } from '../src/shared/symbols.mjs';
import { extractNavStructure, findNavAtLine } from '../src/renderer/navbar.js';

const require = createRequire(import.meta.url);
const { Store } = require('../src/main/store.js');

test('cleanupText 移除行尾空白、保留 CRLF、收斂結尾空行並補齊結尾換行', () => {
  const input = 'Dim x = 1   \r\nDim y = 2\t \r\n\r\n\r\n';
  const r = cleanupText(input);
  assert.equal(r.changed, true);
  assert.equal(r.text, 'Dim x = 1\r\nDim y = 2\r\n');
  assert.equal(r.stats.trimmedLines, 2);
  assert.equal(r.stats.trimmedFinalNewlines, true);

  const noEof = cleanupText('const a = 1;');
  assert.equal(noEof.changed, true);
  assert.equal(noEof.text, 'const a = 1;\n');
  assert.equal(noEof.stats.addedFinalNewline, true);

  const alreadyClean = cleanupText('const a = 1;\n');
  assert.equal(alreadyClean.changed, false);
  assert.equal(alreadyClean.text, 'const a = 1;\n');
});

test('cleanupText 尊重關閉的選項設定', () => {
  const src = 'abc  ';
  const r = cleanupText(src, { trimTrailingWhitespace: false, insertFinalNewline: false, trimFinalNewlines: false });
  assert.equal(r.changed, false);
  assert.equal(r.text, src);
});

test('導覽列 extractNavStructure 與 findNavAtLine 正確對應類別與方法', () => {
  const cs = [
    'namespace Demo {',
    '  public class OrderService {',
    '    public void Create() {',
    '      var a = 1;',
    '    }',
    '    public void Cancel() {',
    '      var b = 2;',
    '    }',
    '  }',
    '}',
  ].join('\n');
  const syms = parseSymbols(cs, 'csharp');
  const containers = extractNavStructure(syms);
  const orderCls = containers.find((c) => c.name.includes('OrderService'));
  assert.ok(orderCls, '應找到 OrderService 型別');
  assert.equal(orderCls.members.length, 2);

  const atLine4 = findNavAtLine(containers, 4);
  assert.equal(atLine4.container.name, orderCls.name);
  assert.equal(atLine4.member.name, 'Create');

  const atLine7 = findNavAtLine(containers, 7);
  assert.equal(atLine7.member.name, 'Cancel');
});

test('Store 預設值與持久化包含工具列、導覽列、書籤、工作階段與程式碼清除', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fvs-vs-exp-'));
  try {
    const s1 = new Store(dir);
    assert.equal(s1.get('settings').showToolbar, true);
    assert.equal(s1.get('settings').showNavbar, true);
    assert.equal(s1.get('settings').codeCleanup.trimTrailingWhitespace, true);
    assert.equal(s1.get('settings').codeCleanup.cleanupOnSave, false);

    s1.updateSettings({
      showToolbar: false,
      bookmarks: { '/tmp/a.cs': [10, 25] },
      sessions: { '/tmp/App.sln': { tabs: [{ path: '/tmp/a.cs', pinned: true, line: 10, col: 1 }], activePath: '/tmp/a.cs' } },
      codeCleanup: { trimTrailingWhitespace: true, insertFinalNewline: true, trimFinalNewlines: true, formatOnCleanup: true, cleanupOnSave: true },
    });

    const s2 = new Store(dir);
    assert.equal(s2.get('settings').showToolbar, false);
    assert.deepEqual(s2.get('settings').bookmarks, { '/tmp/a.cs': [10, 25] });
    assert.equal(s2.get('settings').sessions['/tmp/App.sln'].tabs[0].pinned, true);
    assert.equal(s2.get('settings').codeCleanup.cleanupOnSave, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
