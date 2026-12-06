'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { parseProblems } = require('../src/shared/problems');
const bt = require('../src/main/buildTasks');

test('dotnet / MSBuild：VB、C#，相對路徑以專案資料夾為準，去除重複', () => {
  const out = [
    '  正在判斷要還原的專案...',
    '/Users/r/src/App/Form1.vb(12,9): error BC30451: \'total2\' 未宣告。 [/Users/r/src/App/App.vbproj]',
    '/Users/r/src/Lib/Repo.cs(3,1): warning CS0168: The variable \'ex\' is declared but never used [/Users/r/src/Lib/Lib.csproj]',
    'Modules\\DbHelper.vb(5,13): error BC30002: 未定義型別 \'SqlConnection\'。 [C:\\src\\App\\App.vbproj]',
    'MSBUILD : error MSB1009: 專案檔不存在。',
    '建置失敗。',
    '/Users/r/src/App/Form1.vb(12,9): error BC30451: \'total2\' 未宣告。 [/Users/r/src/App/App.vbproj]',
  ].join('\n');
  const p = parseProblems(out, '/Users/r/src');
  assert.equal(p.length, 4);
  assert.deepStrictEqual([p[0].file, p[0].line, p[0].col, p[0].severity, p[0].code], ['/Users/r/src/App/Form1.vb', 12, 9, 'error', 'BC30451']);
  assert.equal(p[1].severity, 'warning');
  assert.equal(p[2].file, 'C:\\src\\App\\Modules\\DbHelper.vb');
  assert.equal(p[3].file, null);
  assert.equal(p[3].code, 'MSB1009');
});

test('javac、Maven、Gradle Kotlin、PHP、Node.js、TypeScript', () => {
  const out = [
    '/w/src/main/java/com/abc/App.java:7: error: cannot find symbol',
    '[ERROR] /w/src/main/java/com/abc/Dao.java:[15,20] incompatible types: String cannot be converted to int',
    '[WARNING] /w/src/main/java/com/abc/Old.java:[3,8] deprecated',
    'e: file:///w/src/main/kotlin/Main.kt:4:5 Unresolved reference: foo',
    'PHP Parse error:  syntax error, unexpected token "return" in /w/web/order.php on line 7',
    '/w/web/app.js:3',
    '  const x = ;',
    '            ^',
    '',
    'SyntaxError: Unexpected token \';\'',
    'src/index.ts(4,7): error TS2322: Type \'string\' is not assignable to type \'number\'.',
    '\x1b[31m/w/src/main/java/com/abc/Color.java:2: error: \';\' expected\x1b[0m',
  ].join('\n');
  const p = parseProblems(out, '/w');
  const brief = p.map((x) => [path.basename(x.file), x.line, x.col, x.severity]);
  assert.deepStrictEqual(brief, [
    ['App.java', 7, 1, 'error'],
    ['Dao.java', 15, 20, 'error'],
    ['Old.java', 3, 8, 'warning'],
    ['Main.kt', 4, 5, 'error'],
    ['order.php', 7, 1, 'error'],
    ['app.js', 3, 13, 'error'],
    ['index.ts', 4, 7, 'error'],
    ['Color.java', 2, 1, 'error'],
  ]);
  assert.equal(p[5].message, "Unexpected token ';'");
  assert.equal(p[6].file, path.resolve('/w', 'src/index.ts'));
});

test('工作清單：npm 指令碼、PHP / Node / Java 檔案、.NET', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fvs-bt-'));
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ scripts: { start: 'node app.js', dev: 'nodemon app.js', lint: 'eslint .' } }));
  const t = bt.tasksFor({ kind: 'npm', path: path.join(dir, 'package.json') });
  assert.deepStrictEqual(t.map((x) => x.id), ['install', 'run', 'script:dev', 'script:lint']);
  assert.equal(t.find((x) => x.id === 'script:dev').terminal, true);
  assert.equal(t.find((x) => x.id === 'script:lint').terminal, false);

  assert.deepStrictEqual(bt.fileTasks('/w/a.php').map((x) => x.id), ['check', 'run', 'serve']);
  assert.ok(bt.fileTasks('/w/a.js')[0].cmd.startsWith('node '));
  const java = path.join(dir, 'App.java');
  fs.writeFileSync(java, 'package com.abc;\npublic class App { public static void main(String[] a) {} }');
  assert.equal(bt.javaMainClass(java), 'com.abc.App');

  const sln = bt.tasksFor({ kind: 'solution', path: '/w/App.sln', config: 'Release', startup: { path: '/w/App/App.vbproj', sdk: true, outputType: 'WinExe', name: 'App' } });
  assert.equal(sln.find((x) => x.id === 'build').cmd, "dotnet build '/w/App.sln' -c Release");
  assert.equal(sln.find((x) => x.id === 'run').cmd, "dotnet run --project '/w/App/App.vbproj' -c Release");
  const lib = bt.tasksFor({ kind: 'msbuild', path: '/w/Lib/Lib.csproj', sdk: true, outputType: 'Library' });
  assert.equal(lib.find((x) => x.id === 'run'), undefined);
});
