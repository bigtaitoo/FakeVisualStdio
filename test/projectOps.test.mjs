import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ops = require('../src/main/ops');

test('網站專案可新增 Web Form、.editorconfig、資料夾、加入現有資料夾並移除', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fvs-web-ops-'));
  try {
    const siteDir = path.join(tmp, 'mes_cct_new');
    fs.mkdirSync(siteDir, { recursive: true });
    const webProj = { path: siteDir, dir: siteDir, sdk: false, lang: 'web', website: true, name: 'mes_cct_new' };

    // 1. 新增 Web Form（.aspx + .aspx.vb）
    const rForm = await ops.newItem({ dir: siteDir, template: 'web.aspx.vb', name: 'OrderPage', project: webProj });
    assert.equal(rForm.created.length, 2);
    assert.ok(fs.existsSync(path.join(siteDir, 'OrderPage.aspx')));
    assert.ok(fs.existsSync(path.join(siteDir, 'OrderPage.aspx.vb')));

    // 2. 新增 .editorconfig
    const rEc = await ops.newItem({ dir: siteDir, template: 'editorconfig', name: '.editorconfig', project: webProj });
    assert.ok(fs.existsSync(path.join(siteDir, '.editorconfig')));
    assert.equal(rEc.main, path.join(siteDir, '.editorconfig'));

    // 3. 加入現有的資料夾
    const extFolder = path.join(tmp, 'SharedControls');
    fs.mkdirSync(extFolder, { recursive: true });
    fs.writeFileSync(path.join(extFolder, 'Header.ascx'), '<%@ Control Language="VB" %>');
    const rAddDir = await ops.addExistingFolders({ folders: [extFolder], targetDir: siteDir, project: webProj });
    assert.equal(rAddDir.created.length, 1);
    assert.ok(fs.existsSync(path.join(siteDir, 'SharedControls', 'Header.ascx')));

    // 4. 移除檔案與資料夾
    const trashed = [];
    await ops.deletePaths(
      { paths: [path.join(siteDir, 'OrderPage.aspx'), path.join(siteDir, 'SharedControls')], project: webProj, mode: 'trash' },
      async (p) => {
        trashed.push(p);
        fs.rmSync(p, { recursive: true, force: true });
      }
    );
    assert.equal(trashed.length, 2);
    assert.ok(!fs.existsSync(path.join(siteDir, 'OrderPage.aspx')));
    assert.ok(!fs.existsSync(path.join(siteDir, 'SharedControls')));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('syncProjectFolder 可將 .njsproj 未關聯的資料夾與檔案自動補進專案並略過排除目錄', async () => {
  const solution = require('../src/main/solution');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fvs-sync-njs-'));
  try {
    const projDir = path.join(tmp, 'MES_API');
    fs.mkdirSync(path.join(projDir, 'routes'), { recursive: true });
    fs.mkdirSync(path.join(projDir, 'handlers'), { recursive: true });
    fs.mkdirSync(path.join(projDir, 'uploads'), { recursive: true });
    fs.mkdirSync(path.join(projDir, 'node_modules', 'express'), { recursive: true });
    fs.mkdirSync(path.join(projDir, 'bin'), { recursive: true });
    fs.mkdirSync(path.join(projDir, 'obj'), { recursive: true });
    fs.mkdirSync(path.join(projDir, '.git'), { recursive: true });
    fs.mkdirSync(path.join(projDir, '.vs'), { recursive: true });

    const projPath = path.join(projDir, 'MES_API.njsproj');
    fs.writeFileSync(
      projPath,
      [
        '<?xml version="1.0" encoding="utf-8"?>',
        '<Project DefaultTargets="Build" xmlns="http://schemas.microsoft.com/developer/msbuild/2003">',
        '  <ItemGroup>',
        '    <Content Include="app.js" />',
        '    <Content Include="package.json" />',
        '    <Content Include="routes\\index.js" />',
        '  </ItemGroup>',
        '</Project>',
        '',
      ].join('\r\n')
    );

    fs.writeFileSync(path.join(projDir, 'app.js'), 'console.log("hi");');
    fs.writeFileSync(path.join(projDir, 'package.json'), '{}');
    fs.writeFileSync(path.join(projDir, 'routes', 'index.js'), '');
    fs.writeFileSync(path.join(projDir, 'handlers', 'job.js'), '');
    fs.writeFileSync(path.join(projDir, 'handlers', 'machine.js'), '');
    fs.writeFileSync(path.join(projDir, 'node_modules', 'express', 'index.js'), '');
    fs.writeFileSync(path.join(projDir, 'bin', 'out.js'), '');
    fs.writeFileSync(path.join(projDir, 'obj', 'tmp.js'), '');
    fs.writeFileSync(path.join(projDir, '.git', 'HEAD'), '');
    fs.writeFileSync(path.join(projDir, '.vs', 'state.json'), '');
    fs.writeFileSync(path.join(projDir, 'MES_API.njsproj.user'), '');
    fs.writeFileSync(path.join(projDir, 'MES_API.sln'), '');
    fs.writeFileSync(path.join(projDir, '.DS_Store'), '');

    const proj = { path: projPath, dir: projDir, sdk: false, lang: 'node', name: 'MES_API' };
    const r1 = await ops.syncProjectFolder({ project: proj });
    assert.equal(r1.synced, true);
    assert.equal(r1.autoManaged, false);
    assert.equal(r1.addedFiles.length, 2);
    assert.equal(r1.addedFolders.length, 1);

    const xml = fs.readFileSync(projPath, 'utf8');
    // 沿用原本 .js 的 Content 項目類型，且不重複加入既有檔案
    assert.equal((xml.match(/Include="app\.js"/g) || []).length, 1);
    assert.ok(xml.includes('<Content Include="handlers\\job.js" />'));
    assert.ok(xml.includes('<Content Include="handlers\\machine.js" />'));
    assert.ok(xml.includes('<Folder Include="uploads\\" />'));
    // 排除目錄與系統檔不得被加入
    assert.ok(!xml.includes('node_modules'));
    assert.ok(!xml.includes('bin\\'));
    assert.ok(!xml.includes('obj\\'));
    assert.ok(!xml.includes('.git'));
    assert.ok(!xml.includes('.vs'));
    assert.ok(!xml.includes('MES_API.njsproj'));
    assert.ok(!xml.includes('MES_API.sln'));
    assert.ok(!xml.includes('.DS_Store'));

    // 方案總管載入後應能看到 handlers 與 uploads
    const tree = await solution.loadProject(projPath);
    const folderNames = tree.children.filter((c) => c.t === 'folder').map((c) => c.name);
    assert.ok(folderNames.includes('handlers'));
    assert.ok(folderNames.includes('uploads'));

    // 再次同步應為冪等（不再重複加入）
    const r2 = await ops.syncProjectFolder({ project: proj });
    assert.equal(r2.addedFiles.length, 0);
    assert.equal(r2.addedFolders.length, 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('syncProjectFolder 針對 VB.NET 專案自動設定 DependentUpon，且網站/SDK 專案回傳 autoManaged', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fvs-sync-vb-'));
  try {
    const projDir = path.join(tmp, 'WinApp');
    fs.mkdirSync(projDir, { recursive: true });
    const projPath = path.join(projDir, 'WinApp.vbproj');
    fs.writeFileSync(
      projPath,
      [
        '<?xml version="1.0" encoding="utf-8"?>',
        '<Project ToolsVersion="15.0" xmlns="http://schemas.microsoft.com/developer/msbuild/2003">',
        '  <ItemGroup>',
        '    <Compile Include="Form1.vb" />',
        '  </ItemGroup>',
        '</Project>',
        '',
      ].join('\r\n')
    );
    fs.writeFileSync(path.join(projDir, 'Form1.vb'), '');
    fs.writeFileSync(path.join(projDir, 'Form1.Designer.vb'), '');
    fs.writeFileSync(path.join(projDir, 'Form1.resx'), '');

    const proj = { path: projPath, dir: projDir, sdk: false, lang: 'vb', name: 'WinApp' };
    const r = await ops.syncProjectFolder({ project: proj });
    assert.equal(r.addedFiles.length, 2);
    const xml = fs.readFileSync(projPath, 'utf8');
    assert.ok(xml.includes('<Compile Include="Form1.Designer.vb">'));
    assert.ok(xml.includes('<DependentUpon>Form1.vb</DependentUpon>'));
    assert.ok(xml.includes('<EmbeddedResource Include="Form1.resx">'));

    const sdkRes = await ops.syncProjectFolder({ project: { ...proj, sdk: true } });
    assert.equal(sdkRes.autoManaged, true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

