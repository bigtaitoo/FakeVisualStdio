'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const iconv = require('iconv-lite');
const ss = require('../src/main/searchService');
const ts = require('../src/shared/textSearch');

function makeProject() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fvs-search-'));
  const w = (rel, buf) => {
    const p = path.join(root, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, buf);
  };
  w('App/Form1.vb', iconv.encode("' 訂單主畫面\r\nPublic Class Form1\r\n    MsgBox(\"訂單完成\")\r\n    Dim 訂單數 = 1\r\nEnd Class\r\n", 'cp950'));
  w('App/Customer.cs', Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('// 訂單\r\npublic class Customer { string OrderNo; }\r\n')]));
  w('web/index.php', '<?php echo "訂單"; ?>\n');
  w('node_modules/lib/index.js', '// 訂單\n');
  w('App/bin/Debug/App.exe.config', '<!-- 訂單 -->\n');
  w('logo.png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0]));
  return root;
}

const run = async (root, opts) => {
  const files = [];
  const summary = await ss.search({ root, ...opts }, (b) => files.push(...b), { cancelled: false });
  return { files, summary };
};

test('搜尋 Big5 與 UTF-8 檔案，預設排除 node_modules 與 bin', async () => {
  const root = makeProject();
  const { files, summary } = await run(root, { query: '訂單' });
  const rels = files.map((f) => f.rel).sort();
  assert.deepStrictEqual(rels, ['App/Customer.cs', 'App/Form1.vb', 'web/index.php']);
  const vb = files.find((f) => f.rel === 'App/Form1.vb');
  assert.equal(vb.encoding, 'cp950');
  assert.deepStrictEqual(vb.matches.map((m) => [m.line, m.col]), [[1, 3], [3, 13], [4, 9]]);
  assert.equal(summary.matchCount, 5);
});

test('取消預設排除後會搜尋 node_modules；包含 / 排除樣式', async () => {
  const root = makeProject();
  let r = await run(root, { query: '訂單', useDefaultExcludes: false });
  assert.equal(r.files.length, 5);
  r = await run(root, { query: '訂單', include: '*.vb, *.php' });
  assert.deepStrictEqual(r.files.map((f) => f.rel).sort(), ['App/Form1.vb', 'web/index.php']);
  r = await run(root, { query: '訂單', exclude: 'web' });
  assert.deepStrictEqual(r.files.map((f) => f.rel).sort(), ['App/Customer.cs', 'App/Form1.vb']);
});

test('全字比對（含中文）、大小寫、正規表示式', async () => {
  const root = makeProject();
  let r = await run(root, { query: '訂單', wholeWord: true });
  // 「訂單完成」「訂單數」「訂單主畫面」不是全字；Customer.cs 的「// 訂單」與 php 的 "訂單" 是
  assert.deepStrictEqual(r.files.map((f) => f.rel).sort(), ['App/Customer.cs', 'web/index.php']);
  r = await run(root, { query: 'orderno', matchCase: true });
  assert.equal(r.files.length, 0);
  r = await run(root, { query: 'orderno' });
  assert.equal(r.files.length, 1);
  r = await run(root, { query: 'Class\\s+(\\w+)', isRegex: true });
  assert.equal(r.summary.matchCount, 2);
});

test('取代後保留 Big5、BOM、CRLF；正規表示式群組', async () => {
  const root = makeProject();
  const vbPath = path.join(root, 'App/Form1.vb');
  const csPath = path.join(root, 'App/Customer.cs');
  const r = await ss.replaceInFiles({ paths: [vbPath, csPath], query: '訂單', replacement: '工單' }, () => true);
  assert.equal(r.total, 4);
  const vb = fs.readFileSync(vbPath);
  assert.equal(iconv.decode(vb, 'cp950'), "' 工單主畫面\r\nPublic Class Form1\r\n    MsgBox(\"工單完成\")\r\n    Dim 工單數 = 1\r\nEnd Class\r\n");
  const cs = fs.readFileSync(csPath);
  assert.deepStrictEqual([...cs.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
  assert.equal(cs.subarray(3).toString(), '// 工單\r\npublic class Customer { string OrderNo; }\r\n');

  const r2 = await ss.replaceInFiles({ paths: [csPath], query: 'class (\\w+)', isRegex: true, replacement: 'class $1Entity' }, () => true);
  assert.equal(r2.total, 1);
  assert.match(fs.readFileSync(csPath, 'utf8'), /class CustomerEntity/);
});

test('Big5 檔取代成 Big5 無法表示的字元時不寫入', async () => {
  const root = makeProject();
  const vbPath = path.join(root, 'App/Form1.vb');
  const before = fs.readFileSync(vbPath);
  const r = await ss.replaceInFiles({ paths: [vbPath], query: '訂單', replacement: '订单😀' }, () => true);
  assert.equal(r.results[0].error, 'lossy');
  assert.ok(fs.readFileSync(vbPath).equals(before));
});

test('快速開檔清單', async () => {
  const root = makeProject();
  const r = await ss.listFiles(root);
  assert.deepStrictEqual(r.files.sort(), ['App/Customer.cs', 'App/Form1.vb', 'logo.png', 'web/index.php']);
});

test('取代字串展開與單一取代', () => {
  const re = ts.buildRegex('(\\w+)@(?<host>\\w+)', { isRegex: true });
  assert.equal(ts.replaceInText('a@b c@d', re, '$2/$1/$<host>/$&/$$', true).text, 'b/a/b/a@b/$ d/c/d/c@d/$');
  assert.equal(ts.replaceInText('x.y', ts.buildRegex('.', {}), '$1', false).text, 'x$1y');
  assert.equal(ts.replaceNthInLine('a a a', ts.buildRegex('a', {}), 1, 'b', false), 'a b a');
  assert.throws(() => ts.buildRegex('(', { isRegex: true }));
});

test('normalizeRoots 去除重複與被父資料夾涵蓋的子專案目錄', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'fvs-roots-'));
  const slnDir = path.join(base, 'MySolution');
  const innerProj = path.join(slnDir, 'WebApp');
  const extProj = path.join(base, 'SharedLib');
  fs.mkdirSync(innerProj, { recursive: true });
  fs.mkdirSync(extProj, { recursive: true });
  const normalized = ss.normalizeRoots({ root: slnDir, roots: [innerProj, slnDir, extProj, extProj] });
  assert.deepStrictEqual(normalized.sort(), [path.resolve(slnDir), path.resolve(extProj)].sort());
});

test('多根目錄方案搜尋（含方案外專案）與單一專案範圍搜尋', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'fvs-sln-search-'));
  const slnDir = path.join(base, 'OrderSln');
  const projA = path.join(slnDir, 'OrderWeb');
  const projB = path.join(slnDir, 'OrderApi');
  const extLib = path.join(base, 'SharedCore');
  const write = (dir, rel, txt) => {
    const p = path.join(dir, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, txt, 'utf8');
  };
  write(projA, 'Default.aspx', '<asp:Label Text="InvoiceToken" />');
  write(projB, 'OrderController.cs', '// InvoiceToken in API');
  write(extLib, 'Helper.vb', "' InvoiceToken in External Lib");

  // 整個方案搜尋（包含方案根目錄、內部子專案與方案外部專案）：不應重複，且會加上根目錄名稱前綴
  const slnFiles = [];
  const slnSummary = await ss.search(
    { roots: [slnDir, projA, extLib], query: 'InvoiceToken' },
    (b) => slnFiles.push(...b),
    { cancelled: false }
  );
  assert.equal(slnSummary.fileCount, 3);
  assert.equal(slnSummary.matchCount, 3);
  assert.deepStrictEqual(
    slnFiles.map((f) => f.rel).sort(),
    ['OrderSln/OrderApi/OrderController.cs', 'OrderSln/OrderWeb/Default.aspx', 'SharedCore/Helper.vb']
  );

  // 單一專案範圍搜尋：只回傳 OrderWeb 內的結果
  const projFiles = [];
  const projSummary = await ss.search(
    { roots: [projA], query: 'InvoiceToken' },
    (b) => projFiles.push(...b),
    { cancelled: false }
  );
  assert.equal(projSummary.fileCount, 1);
  assert.deepStrictEqual(projFiles.map((f) => f.rel), ['Default.aspx']);
});
