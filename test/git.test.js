'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { diffLines, gutterMarks } = require('../src/shared/lineDiff');
const git = require('../src/main/git');
const iconv = require('iconv-lite');

test('逐行比較：新增、刪除、修改', () => {
  const a = ['a', 'b', 'c', 'd', 'e'];
  assert.deepStrictEqual(diffLines(a, a), []);
  assert.deepStrictEqual(diffLines(a, ['a', 'b', 'X', 'c', 'd', 'e']), [{ origStart: 3, origCount: 0, modStart: 3, modCount: 1 }]);
  assert.deepStrictEqual(diffLines(a, ['a', 'c', 'd', 'e']), [{ origStart: 2, origCount: 1, modStart: 2, modCount: 0 }]);
  assert.deepStrictEqual(diffLines(a, ['a', 'B', 'c', 'd', 'E']), [
    { origStart: 2, origCount: 1, modStart: 2, modCount: 1 },
    { origStart: 5, origCount: 1, modStart: 5, modCount: 1 },
  ]);
  const marks = gutterMarks(diffLines(a, ['Z', 'a', 'b', 'C', 'e']));
  assert.deepStrictEqual(marks.map((m) => [m.type, m.start, m.end]), [['added', 1, 1], ['modified', 4, 4]]);
  assert.deepStrictEqual(gutterMarks(diffLines(['a', 'b', 'c'], ['a', 'c'])).map((m) => [m.type, m.start]), [['deleted', 1]]);
  // 大量隨機變更仍正確：依區塊套用後應等於新內容
  const rnd = (n) => Array.from({ length: n }, (_, i) => `line ${i % 37} ${Math.floor(i / 7)}`);
  const A = rnd(500);
  const B = A.filter((_, i) => i % 11 !== 3).map((l, i) => (i % 17 === 5 ? l + '!' : l));
  B.splice(100, 0, 'new1', 'new2');
  const hunks = diffLines(A, B);
  const out = [];
  let ai = 0;
  for (const h of hunks) {
    while (ai < h.origStart - 1) out.push(A[ai++]);
    ai += h.origCount;
    out.push(...B.slice(h.modStart - 1, h.modStart - 1 + h.modCount));
  }
  while (ai < A.length) out.push(A[ai++]);
  assert.deepStrictEqual(out, B);
});

test('解析 git status porcelain v2', () => {
  const out = ['# branch.oid abc', '# branch.head main', '# branch.upstream origin/main', '# branch.ab +2 -1',
    '1 .M N... 100644 100644 100644 h1 h2 src/a b.vb', '1 A. N... 000000 100644 100644 0 h3 新.cs',
    '2 R. N... 100644 100644 100644 h4 h5 R100 new.js', 'old.js', 'u UU N... 1 1 1 1 h h h conflict.php', '? 未追蹤.txt', ''].join('\0');
  const st = git.parseStatus(out, '/repo');
  assert.strictEqual(st.branch, 'main');
  assert.strictEqual(st.ahead, 2);
  assert.strictEqual(st.behind, 1);
  assert.deepStrictEqual(st.files.map((f) => [f.rel, f.x, f.y]), [['src/a b.vb', '.', 'M'], ['新.cs', 'A', '.'], ['new.js', 'R', '.'], ['conflict.php', 'U', 'U'], ['未追蹤.txt', '?', '?']]);
  assert.strictEqual(st.files[2].orig, 'old.js');
  assert.ok(st.files[3].conflict);
  assert.ok(st.files[4].untracked);
});

test('Git 操作：暫存、提交、取得 HEAD 內容（Big5）、捨棄、分支', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fvs-git-'));
  const sh = (...a) => execFileSync('git', a, { cwd: dir, stdio: 'pipe' });
  sh('init', '-q', '-b', 'main');
  sh('config', 'user.email', 't@t');
  sh('config', 'user.name', 't');
  const big5 = path.join(dir, 'm.vb');
  fs.writeFileSync(big5, iconv.encode('Module M\r\n  \' 中文註解\r\nEnd Module\r\n', 'cp950'));
  fs.writeFileSync(path.join(dir, 'a.txt'), 'one\n');

  let st = await git.status(dir);
  assert.strictEqual(fs.realpathSync(st.root), fs.realpathSync(dir));
  assert.strictEqual(st.files.length, 2);
  assert.ok(st.files.every((f) => f.untracked));

  await git.stage(st.root, [big5, path.join(dir, 'a.txt')]);
  st = await git.status(dir);
  assert.ok(st.files.every((f) => f.x === 'A'));
  await git.unstage(st.root, [path.join(dir, 'a.txt')]); // 尚無 HEAD → rm --cached
  st = await git.status(dir);
  assert.strictEqual(st.files.find((f) => f.rel === 'a.txt').untracked, true);
  await git.commit(st.root, '第一次提交', { all: false });
  await git.stage(st.root, [path.join(dir, 'a.txt')]);
  await git.commit(st.root, '加入 a.txt');
  assert.strictEqual(await git.lastCommitMessage(st.root), '加入 a.txt');

  const head = await git.show(st.root, big5, 'HEAD', 'cp950');
  assert.ok(head.text.includes('中文註解'));
  assert.strictEqual(head.eol, '\r\n');
  assert.strictEqual((await git.show(st.root, path.join(dir, 'nope.txt'), 'HEAD')).exists, false);

  fs.writeFileSync(path.join(dir, 'a.txt'), 'two\n');
  fs.writeFileSync(path.join(dir, 'b.txt'), 'new\n');
  st = await git.status(dir);
  const trashed = [];
  await git.discard(st.root, st.files, async (p) => {
    trashed.push(path.basename(p));
    fs.unlinkSync(p);
  });
  assert.strictEqual(fs.readFileSync(path.join(dir, 'a.txt'), 'utf8'), 'one\n');
  assert.deepStrictEqual(trashed, ['b.txt']);
  assert.strictEqual((await git.status(dir)).files.length, 0);

  await git.checkout(st.root, 'feature/x', { create: true });
  const br = await git.branches(st.root);
  assert.deepStrictEqual(br.filter((b) => !b.remote).map((b) => [b.name, b.current]).sort(), [['feature/x', true], ['main', false]]);
  assert.strictEqual((await git.status(dir)).branch, 'feature/x');
  assert.strictEqual((await git.log(st.root)).length, 2);
  assert.strictEqual(await git.remoteCommand(st.root, 'push'), null); // 沒有遠端
  fs.rmSync(dir, { recursive: true, force: true });
});
