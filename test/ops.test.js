'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const ops = require('../src/main/ops');
const { loadSolution } = require('../src/main/solution');

const BOM = '﻿';
function mk(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fvs-ops-'));
  for (const [rel, content] of Object.entries(files)) {
    const p = path.join(root, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content);
  }
  return root;
}
const VBPROJ = BOM + [
  '<?xml version="1.0" encoding="utf-8"?>',
  '<Project ToolsVersion="15.0" xmlns="http://schemas.microsoft.com/developer/msbuild/2003">',
  '  <PropertyGroup>',
  '    <RootNamespace>OrderSystem</RootNamespace>',
  '  </PropertyGroup>',
  '  <ItemGroup>',
  '    <Compile Include="Form1.vb">',
  '      <SubType>Form</SubType>',
  '    </Compile>',
  '    <Compile Include="Form1.Designer.vb">',
  '      <DependentUpon>Form1.vb</DependentUpon>',
  '    </Compile>',
  '  </ItemGroup>',
  '  <ItemGroup>',
  '    <EmbeddedResource Include="Form1.resx">',
  '      <DependentUpon>Form1.vb</DependentUpon>',
  '    </EmbeddedResource>',
  '  </ItemGroup>',
  '  <ItemGroup>',
  '    <Folder Include="Reports\\" />',
  '  </ItemGroup>',
  '  <Import Project="$(MSBuildToolsPath)\\Microsoft.VisualBasic.targets" />',
  '</Project>',
  '',
].join('\r\n');
const SLN = BOM + '\r\nMicrosoft Visual Studio Solution File, Format Version 12.00\r\nProject("{F184B08F-C81C-45F6-A57F-5ABD9991F28F}") = "OrderSystem", "OrderSystem\\OrderSystem.vbproj", "{11111111-1111-1111-1111-111111111111}"\r\nEndProject\r\nGlobal\r\n\tGlobalSection(SolutionConfigurationPlatforms) = preSolution\r\n\t\tDebug|Any CPU = Debug|Any CPU\r\n\tEndGlobalSection\r\nEndGlobal\r\n';

function setup() {
  const root = mk({
    'App.sln': SLN,
    'OrderSystem/OrderSystem.vbproj': VBPROJ,
    'OrderSystem/Form1.vb': BOM + 'Public Class Form1\r\nEnd Class\r\n',
    'OrderSystem/Form1.Designer.vb': BOM + 'Partial Class Form1\r\n    Inherits System.Windows.Forms.Form\r\nEnd Class\r\n',
    'OrderSystem/Form1.resx': '<root/>',
    'OrderSystem/Extra.vb': '',
  });
  const project = { path: path.join(root, 'OrderSystem/OrderSystem.vbproj'), dir: path.join(root, 'OrderSystem'), sdk: false, lang: 'vb', rootNamespace: 'OrderSystem' };
  return { root, project };
}
const read = (p) => fs.readFileSync(p, 'utf8');
const kids = async (root) => (await loadSolution(path.join(root, 'App.sln'))).children.find((n) => n.name === 'OrderSystem').children;

test('新增 Windows Form：三個檔案 + 專案檔項目，移除空資料夾的 Folder 項目', async () => {
  const { root, project } = setup();
  const r = await ops.newItem({ dir: path.join(project.dir, 'Reports'), template: 'vb.form', name: 'Daily', project });
  assert.equal(path.basename(r.main), 'Daily.vb');
  const txt = read(project.path);
  assert.match(txt, /<Compile Include="Reports\\Daily\.vb">\r\n      <SubType>Form<\/SubType>/);
  assert.match(txt, /<EmbeddedResource Include="Reports\\Daily\.resx">\r\n      <DependentUpon>Daily\.vb<\/DependentUpon>/);
  assert.ok(!txt.includes('Folder Include'));
  assert.ok(txt.startsWith(BOM), '保留 BOM');
  const designer = fs.readFileSync(path.join(project.dir, 'Reports/Daily.Designer.vb'));
  assert.deepStrictEqual([...designer.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
  assert.match(designer.toString(), /Partial Class Daily\r\n/);
  const tree = await kids(root);
  const reports = tree.find((n) => n.name === 'Reports');
  assert.deepStrictEqual(reports.children[0].children.map((n) => n.name), ['Daily.Designer.vb', 'Daily.resx']);
});

test('改名 Form1.vb → MainForm.vb：相依檔、類別名稱、專案檔一起改', async () => {
  const { project } = setup();
  const r = await ops.renamePath({ path: path.join(project.dir, 'Form1.vb'), newName: 'MainForm.vb', project });
  assert.equal(r.renamed.length, 3);
  assert.ok(fs.existsSync(path.join(project.dir, 'MainForm.Designer.vb')));
  assert.ok(fs.existsSync(path.join(project.dir, 'MainForm.resx')));
  assert.match(read(path.join(project.dir, 'MainForm.vb')), /Public Class MainForm/);
  assert.match(read(path.join(project.dir, 'MainForm.Designer.vb')), /Partial Class MainForm/);
  const txt = read(project.path);
  assert.ok(!txt.includes('Form1'));
  assert.equal((txt.match(/<DependentUpon>MainForm\.vb<\/DependentUpon>/g) || []).length, 2);
});

test('搬移、刪除（垃圾桶）、排除、加入至專案', async () => {
  const { project } = setup();
  fs.mkdirSync(path.join(project.dir, 'Forms'));
  await ops.movePaths({ sources: [path.join(project.dir, 'Form1.vb')], targetDir: path.join(project.dir, 'Forms'), project });
  let txt = read(project.path);
  assert.match(txt, /Include="Forms\\Form1\.vb"/);
  assert.match(txt, /Include="Forms\\Form1\.Designer\.vb"/);
  assert.match(txt, /Include="Forms\\Form1\.resx"/);
  assert.ok(fs.existsSync(path.join(project.dir, 'Forms/Form1.resx')));

  await ops.includeInProject({ paths: [path.join(project.dir, 'Extra.vb')], project });
  assert.match(read(project.path), /<Compile Include="Extra\.vb" \/>/);
  await ops.deletePaths({ paths: [path.join(project.dir, 'Extra.vb')], project, mode: 'exclude' });
  assert.ok(!read(project.path).includes('Extra.vb'));
  assert.ok(fs.existsSync(path.join(project.dir, 'Extra.vb')), '排除不刪檔');

  const trashed = [];
  await ops.deletePaths({ paths: [path.join(project.dir, 'Forms/Form1.vb')], project, mode: 'trash' }, async (p) => {
    trashed.push(path.basename(p));
    fs.rmSync(p);
  });
  assert.deepStrictEqual(trashed.sort(), ['Form1.Designer.vb', 'Form1.resx', 'Form1.vb']);
  txt = read(project.path);
  assert.ok(!txt.includes('Form1'));
});

test('方案：新增 SDK 專案、加入方案資料夾、移除專案', async () => {
  const { root } = setup();
  const sln = path.join(root, 'App.sln');
  await ops.slnAddFolder({ slnPath: sln, name: 'Libs' });
  let sol = await loadSolution(sln);
  const libs = sol.children.find((n) => n.name === 'Libs');
  const r = await ops.slnNewProject({ slnPath: sln, baseDir: root, name: 'Common', lang: 'csharp', kind: 'classlib', framework: 'net10.0', parentGuid: libs.guid });
  assert.ok(fs.existsSync(path.join(root, 'Common/Class1.cs')));
  sol = await loadSolution(sln);
  const common = sol.children.find((n) => n.name === 'Libs').children[0];
  assert.equal(common.name, 'Common');
  assert.equal(common.sdk, true);
  assert.equal(common.framework, 'net10.0');
  const text = read(sln);
  assert.match(text, /\.Debug\|Any CPU\.Build\.0 = Debug\|Any CPU/);
  await ops.slnRemoveProject({ slnPath: sln, guid: libs.guid });
  sol = await loadSolution(sln);
  assert.deepStrictEqual(sol.children.map((n) => n.name), ['OrderSystem']);
  assert.ok(fs.existsSync(r.projPath), '從方案移除不刪除專案檔');
  // VB WinForms 範本
  const w = await ops.slnNewProject({ slnPath: sln, baseDir: root, name: 'Tool', lang: 'vb', kind: 'winforms', framework: 'net10.0' });
  assert.match(read(w.projPath), /<TargetFramework>net10\.0-windows<\/TargetFramework>/);
  assert.ok(fs.existsSync(path.join(root, 'Tool/Form1.Designer.vb')));
});

test('參考與 NuGet 套件', async () => {
  const { root, project } = setup();
  const r = await ops.slnNewProject({ slnPath: null, baseDir: root, name: 'Lib', lang: 'vb', kind: 'classlib', framework: 'net10.0' });
  await ops.addProjectRef({ project, refProjPath: r.projPath });
  assert.match(read(project.path), /<ProjectReference Include="\.\.\\Lib\\Lib\.vbproj">\r\n      <Name>Lib<\/Name>/);
  await ops.addAssemblyRef({ project, name: 'System.Xml' });
  assert.match(read(project.path), /<Reference Include="System\.Xml" \/>/);
  await ops.removeRef({ project, type: 'assembly', name: 'System.Xml' });
  assert.ok(!read(project.path).includes('System.Xml'));
  const lib = { path: r.projPath, dir: r.dir, sdk: true, lang: 'vb' };
  await ops.addPackage({ project: lib, id: 'Dapper', version: '2.1.66' });
  assert.match(read(r.projPath), /<PackageReference Include="Dapper" Version="2\.1\.66" \/>/);
  await ops.removePackage({ project: lib, id: 'Dapper' });
  assert.ok(!read(r.projPath).includes('Dapper'));
});

test('Java：套件路徑推算、搬移更新 package、套件改名更新 import', async () => {
  const root = mk({
    'pom.xml': '<project/>',
    'src/main/java/com/abc/mes/Order.java': 'package com.abc.mes;\n\npublic class Order {}\n',
    'src/main/java/com/abc/mes/dao/OrderDao.java': 'package com.abc.mes.dao;\n\nimport com.abc.mes.Order;\n\npublic class OrderDao {\n    public OrderDao() {}\n}\n',
    'src/main/java/com/abc/mes/App.java': 'package com.abc.mes;\n\nimport com.abc.mes.dao.OrderDao;\n',
  });
  const src = path.join(root, 'src/main/java');
  assert.equal(ops.javaPackageFor(path.join(src, 'com', 'abc')), 'com.abc');
  const r = await ops.newItem({ dir: path.join(src, 'com/abc/mes'), template: 'java.class', name: 'Customer', project: null });
  assert.equal(read(r.main), 'package com.abc.mes;\n\npublic class Customer {\n\n}\n');
  await ops.movePaths({ sources: [r.main], targetDir: path.join(src, 'com/abc/mes/dao'), project: null });
  assert.match(read(path.join(src, 'com/abc/mes/dao/Customer.java')), /^package com\.abc\.mes\.dao;/);
  await ops.renameJavaPackage({ srcRoot: src, oldPkg: 'com.abc.mes.dao', newPkg: 'com.abc.mes.repo', projectDir: root });
  assert.match(read(path.join(src, 'com/abc/mes/repo/OrderDao.java')), /^package com\.abc\.mes\.repo;/);
  assert.match(read(path.join(src, 'com/abc/mes/App.java')), /import com\.abc\.mes\.repo\.OrderDao;/);
  // 類別改名同步建構函式
  await ops.renamePath({ path: path.join(src, 'com/abc/mes/repo/OrderDao.java'), newName: 'OrderRepository.java', project: null });
  assert.match(read(path.join(src, 'com/abc/mes/repo/OrderRepository.java')), /public class OrderRepository \{\n    public OrderRepository\(\) \{\}/);
});

test('npm 套件與名稱檢查', async () => {
  const root = mk({ 'package.json': '{\n  "name": "x"\n}\n' });
  const project = { path: path.join(root, 'package.json'), dir: root, kind: 'npm' };
  await ops.addPackage({ project, id: 'express', version: '^4.21.0' });
  assert.equal(read(project.path), '{\n  "name": "x",\n  "dependencies": {\n    "express": "^4.21.0"\n  }\n}\n');
  await assert.rejects(ops.newFolder({ dir: root, name: 'a/b', project }), /不可包含/);
});
