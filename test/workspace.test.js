'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { loadWorkspace } = require('../src/main/workspace');

function mk(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fvs-ws-'));
  for (const [rel, content] of Object.entries(files)) {
    const p = path.join(root, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    if (content !== null) fs.writeFileSync(p, content);
  }
  return root;
}
const find = (nodes, name) => nodes.find((n) => n.name === name);
const names = (nodes) => nodes.map((n) => n.name);

test('Maven 多模組：模組巢狀、相依性、套件檢視', async () => {
  const root = mk({
    'pom.xml': `<project><groupId>com.abc</groupId><artifactId>mes-parent</artifactId><version>1.0.0</version><packaging>pom</packaging>
      <modules><module>core</module><module>web</module></modules></project>`,
    'core/pom.xml': `<project><artifactId>mes-core</artifactId><version>1.0.0</version>
      <dependencies><dependency><groupId>com.microsoft.sqlserver</groupId><artifactId>mssql-jdbc</artifactId><version>12.4.2.jre11</version></dependency>
      <dependency><groupId>junit</groupId><artifactId>junit</artifactId><version>4.13.2</version><scope>test</scope></dependency></dependencies></project>`,
    'core/src/main/java/com/abc/mes/Order.java': 'package com.abc.mes;',
    'core/src/main/java/com/abc/mes/dao/OrderDao.java': 'package com.abc.mes.dao;',
    'core/src/main/resources/application.properties': 'a=1',
    'core/src/test/java/com/abc/mes/OrderTest.java': '',
    'core/target/classes/x.class': 'x',
    'web/pom.xml': '<project><artifactId>mes-web</artifactId><packaging>war</packaging></project>',
    'web/src/main/webapp/index.jsp': '',
    'README.md': '#',
  });
  const ws = await loadWorkspace(root);
  assert.equal(ws.projectCount, 3);
  assert.deepStrictEqual(names(ws.children), ['mes-parent']);
  const parent = ws.children[0];
  assert.equal(parent.lang, 'java');
  assert.deepStrictEqual(names(parent.children), ['相依性', 'mes-core', 'mes-web', 'pom.xml', 'README.md']);
  const core = find(parent.children, 'mes-core');
  assert.deepStrictEqual(names(core.children), ['相依性', 'src/main/java', 'src/main/resources', 'src/test/java', 'pom.xml']);
  assert.deepStrictEqual(names(find(core.children, 'src/main/java').children), ['com.abc.mes', 'com.abc.mes.dao']);
  const deps = find(core.children, '相依性').children[0].children;
  assert.deepStrictEqual(names(deps), ['com.microsoft.sqlserver:mssql-jdbc', 'junit:junit']);
  assert.equal(deps[1].detail, '4.13.2 · test');
});

test('Gradle：settings.gradle、相依性', async () => {
  const root = mk({
    'settings.gradle': "rootProject.name = 'tool'\ninclude 'app'\n",
    'build.gradle': "plugins { id 'java' }\nversion = '0.1'\ndependencies {\n  implementation 'com.google.guava:guava:33.0.0-jre'\n  testImplementation(\"org.junit.jupiter:junit-jupiter:5.10.0\")\n}\n",
    'app/build.gradle.kts': 'dependencies { implementation(project(":lib")) }',
    'app/src/main/java/Main.java': '',
    'build/libs/tool.jar': 'x',
  });
  const ws = await loadWorkspace(root);
  const tool = ws.children[0];
  assert.equal(tool.name, 'tool');
  assert.equal(tool.kind, 'gradle');
  const deps = find(tool.children, '相依性');
  assert.deepStrictEqual(names(deps.children), ['implementation', 'testImplementation']);
  assert.equal(deps.children[0].children[0].detail, '33.0.0-jre');
  const app = find(tool.children, 'app');
  assert.equal(app.kind, 'gradle');
  assert.deepStrictEqual(names(find(app.children, 'src/main/java').children), ['（預設套件）']);
  assert.equal(find(tool.children, 'build'), undefined);
});

test('Node.js 與 PHP：相依性、指令碼、排除 node_modules / vendor，根目錄其他檔案', async () => {
  const root = mk({
    'Web/package.json': JSON.stringify({ name: 'balance', version: '1.2.0', scripts: { start: 'node app.js' }, dependencies: { express: '^4.19.0', mssql: '^11.0.0' } }),
    'Web/app.js': '',
    'Web/bin/www': '',
    'Web/node_modules/express/index.js': '',
    'shop/composer.json': JSON.stringify({ name: 'abc/shop', require: { php: '>=8.1', 'monolog/monolog': '^3.0' } }),
    'shop/index.php': '<?php',
    'shop/vendor/autoload.php': '',
    'docs/說明.md': '',
    'notes.txt': '',
  });
  const ws = await loadWorkspace(root);
  assert.equal(ws.projectCount, 2);
  assert.deepStrictEqual(names(ws.children), ['abc/shop', 'balance', 'docs', 'notes.txt']);
  const web = find(ws.children, 'balance');
  assert.deepStrictEqual(names(web.children), ['相依性', 'npm 指令碼', 'bin', 'app.js', 'package.json']);
  assert.equal(find(web.children, 'npm 指令碼').children[0].detail, 'node app.js');
  const shop = find(ws.children, 'abc/shop');
  assert.deepStrictEqual(names(find(shop.children, '相依性').children[0].children), ['monolog/monolog']);
  assert.equal(find(shop.children, 'vendor'), undefined);
});

test('資料夾中的 .sln 與沒有方案的 .vbproj', async () => {
  const root = mk({
    'App.sln': '',
    'Tool/Tool.vbproj': '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup></Project>',
    'Tool/Program.vb': '',
  });
  const ws = await loadWorkspace(root);
  assert.deepStrictEqual(ws.solutions.map((s) => path.basename(s)), ['App.sln']);
  assert.equal(ws.children[0].lang, 'vb');
});

test('沒有專案的資料夾', async () => {
  const root = mk({ 'a.txt': '' });
  const ws = await loadWorkspace(root);
  assert.equal(ws.projectCount, 0);
});
