'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { loadSolution, parseSln } = require('../src/main/solution');

const BOM = '﻿';

function makeSolution() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fvs-sln-'));
  const w = (rel, content) => {
    const p = path.join(root, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content);
  };
  w(
    'OrderSystem.sln',
    BOM +
      [
        '',
        'Microsoft Visual Studio Solution File, Format Version 12.00',
        '# Visual Studio Version 17',
        'VisualStudioVersion = 17.8.34330.188',
        'Project("{F184B08F-C81C-45F6-A57F-5ABD9991F28F}") = "OrderSystem", "OrderSystem\\OrderSystem.vbproj", "{11111111-1111-1111-1111-111111111111}"',
        'EndProject',
        'Project("{9A19103F-16F7-4668-BE54-9A1E7A4F7556}") = "Common", "Common\\Common.csproj", "{22222222-2222-2222-2222-222222222222}"',
        'EndProject',
        'Project("{2150E333-8FDC-42A3-9474-1A3956D46DE8}") = "Libs", "Libs", "{33333333-3333-3333-3333-333333333333}"',
        'EndProject',
        'Project("{2150E333-8FDC-42A3-9474-1A3956D46DE8}") = "Solution Items", "Solution Items", "{44444444-4444-4444-4444-444444444444}"',
        '\tProjectSection(SolutionItems) = preProject',
        '\t\tREADME.md = README.md',
        '\tEndProjectSection',
        'EndProject',
        'Project("{F184B08F-C81C-45F6-A57F-5ABD9991F28F}") = "Gone", "Gone\\Gone.vbproj", "{55555555-5555-5555-5555-555555555555}"',
        'EndProject',
        'Global',
        '\tGlobalSection(SolutionConfigurationPlatforms) = preSolution',
        '\t\tDebug|Any CPU = Debug|Any CPU',
        '\t\tRelease|Any CPU = Release|Any CPU',
        '\tEndGlobalSection',
        '\tGlobalSection(NestedProjects) = preSolution',
        '\t\t{22222222-2222-2222-2222-222222222222} = {33333333-3333-3333-3333-333333333333}',
        '\tEndGlobalSection',
        'EndGlobal',
        '',
      ].join('\r\n')
  );
  w('README.md', '# 說明\n');
  w(
    'OrderSystem/OrderSystem.vbproj',
    BOM +
      `<?xml version="1.0" encoding="utf-8"?>
<Project ToolsVersion="15.0" xmlns="http://schemas.microsoft.com/developer/msbuild/2003">
  <PropertyGroup>
    <OutputType>WinExe</OutputType>
    <RootNamespace>OrderSystem</RootNamespace>
    <TargetFrameworkVersion>v4.8</TargetFrameworkVersion>
  </PropertyGroup>
  <ItemGroup>
    <Reference Include="System" />
    <Reference Include="System.Data" />
    <Reference Include="Newtonsoft.Json, Version=13.0.0.0, Culture=neutral">
      <HintPath>..\\packages\\Newtonsoft.Json.13.0.3\\lib\\net45\\Newtonsoft.Json.dll</HintPath>
    </Reference>
  </ItemGroup>
  <ItemGroup>
    <Import Include="System.Data" />
  </ItemGroup>
  <ItemGroup>
    <Compile Include="Form1.vb">
      <SubType>Form</SubType>
    </Compile>
    <Compile Include="Form1.Designer.vb">
      <DependentUpon>Form1.vb</DependentUpon>
    </Compile>
    <Compile Include="Modules\\DbHelper.vb" />
    <Compile Include="My Project\\AssemblyInfo.vb" />
    <Compile Include="Missing.vb" />
    <Compile Include="..\\Shared\\Version.vb">
      <Link>Version.vb</Link>
    </Compile>
  </ItemGroup>
  <ItemGroup>
    <EmbeddedResource Include="Form1.resx">
      <DependentUpon>Form1.vb</DependentUpon>
    </EmbeddedResource>
    <None Include="App.config" />
    <None Include="packages.config" />
    <Folder Include="Reports\\" />
  </ItemGroup>
  <ItemGroup>
    <ProjectReference Include="..\\Common\\Common.csproj">
      <Name>Common</Name>
    </ProjectReference>
  </ItemGroup>
  <Import Project="$(MSBuildToolsPath)\\Microsoft.VisualBasic.targets" />
</Project>
`
  );
  w('OrderSystem/Form1.vb', 'Public Class Form1\r\nEnd Class\r\n');
  w('OrderSystem/Form1.Designer.vb', '');
  w('OrderSystem/Form1.resx', '<root/>');
  w('OrderSystem/Modules/DbHelper.vb', '');
  w('OrderSystem/My Project/AssemblyInfo.vb', '');
  w('OrderSystem/App.config', '<configuration/>');
  w('OrderSystem/packages.config', '<?xml version="1.0"?><packages><package id="Newtonsoft.Json" version="13.0.3" targetFramework="net48" /></packages>');
  w('OrderSystem/NotIncluded.vb', '');
  w('OrderSystem/bin/Debug/OrderSystem.exe', 'x');
  fs.mkdirSync(path.join(root, 'OrderSystem/Reports'), { recursive: true });
  w('Shared/Version.vb', '');

  w(
    'Common/Common.csproj',
    `<Project Sdk="Microsoft.NET.Sdk">
  <PropertyGroup>
    <TargetFramework>net8.0</TargetFramework>
  </PropertyGroup>
  <ItemGroup>
    <PackageReference Include="Dapper" Version="2.1.35" />
    <Compile Remove="Old\\**" />
  </ItemGroup>
</Project>
`
  );
  w('Common/Helper.cs', '');
  w('Common/Data/Repo.cs', '');
  w('Common/Old/Legacy.cs', '');
  w('Common/appsettings.json', '{}');
  w('Common/appsettings.Development.json', '{}');
  w('Common/Settings.Designer.cs', '');
  w('Common/Settings.cs', '');
  w('Common/obj/project.assets.json', '{}');
  return root;
}

const find = (nodes, name) => nodes.find((n) => n.name === name);
const names = (nodes) => nodes.map((n) => n.name);

test('解析 .sln 文字', () => {
  const s = parseSln('Project("{2150E333-8FDC-42A3-9474-1A3956D46DE8}") = "A", "A", "{AAAAAAAA-0000-0000-0000-000000000000}"\nEndProject\n');
  assert.equal(s.projects.length, 1);
  assert.equal(s.projects[0].name, 'A');
});

test('方案：方案資料夾、巢狀專案、方案項目、找不到的專案', async () => {
  const root = makeSolution();
  const sol = await loadSolution(path.join(root, 'OrderSystem.sln'));
  assert.equal(sol.name, 'OrderSystem');
  assert.equal(sol.projectCount, 3);
  assert.deepStrictEqual(sol.configurations, ['Debug|Any CPU', 'Release|Any CPU']);
  assert.deepStrictEqual(names(sol.children), ['Libs', 'Solution Items', 'Gone', 'OrderSystem']);
  assert.deepStrictEqual(names(find(sol.children, 'Libs').children), ['Common']);
  assert.deepStrictEqual(names(find(sol.children, 'Solution Items').children), ['README.md']);
  const gone = find(sol.children, 'Gone');
  assert.equal(gone.missing, true);
});

test('舊式 VB 專案：DependentUpon、My Project、Link、遺失檔案、參考、空資料夾', async () => {
  const root = makeSolution();
  const sol = await loadSolution(path.join(root, 'OrderSystem.sln'));
  const vb = find(sol.children, 'OrderSystem');
  assert.equal(vb.lang, 'vb');
  assert.equal(vb.sdk, false);
  assert.equal(vb.outputType, 'WinExe');
  assert.deepStrictEqual(names(vb.children), ['參考', 'My Project', 'Modules', 'Reports', 'App.config', 'Form1.vb', 'Missing.vb', 'packages.config', 'Version.vb']);
  const form = find(vb.children, 'Form1.vb');
  assert.deepStrictEqual(names(form.children), ['Form1.Designer.vb', 'Form1.resx']);
  assert.equal(find(vb.children, 'Missing.vb').missing, true);
  const ver = find(vb.children, 'Version.vb');
  assert.equal(ver.linked, true);
  assert.equal(ver.path, path.join(root, 'Shared', 'Version.vb'));
  assert.equal(find(vb.children, 'My Project').special, true);
  const refs = find(vb.children, '參考');
  assert.deepStrictEqual(names(refs.children), ['Common', 'Newtonsoft.Json', 'System', 'System.Data']);
  assert.equal(find(refs.children, 'Common').kind, 'project');
  // 不在專案中的檔案預設不列出
  assert.equal(find(vb.children, 'NotIncluded.vb'), undefined);
});

test('顯示所有檔案：列出不在專案中的檔案與 bin', async () => {
  const root = makeSolution();
  const sol = await loadSolution(path.join(root, 'OrderSystem.sln'), { showAll: true });
  const vb = find(sol.children, 'OrderSystem');
  assert.equal(find(vb.children, 'NotIncluded.vb').notInProject, true);
  assert.equal(find(vb.children, 'bin').notInProject, true);
  assert.equal(find(vb.children, 'Form1.vb').notInProject, false);
  assert.equal(find(vb.children, 'My Project').notInProject, false);
  assert.equal(find(vb.children, 'Modules').notInProject, false);
});

test('SDK 型 C# 專案：自動包含、Remove、命名慣例巢狀、相依性', async () => {
  const root = makeSolution();
  const sol = await loadSolution(path.join(root, 'OrderSystem.sln'));
  const cs = find(find(sol.children, 'Libs').children, 'Common');
  assert.equal(cs.sdk, true);
  assert.equal(cs.framework, 'net8.0');
  assert.deepStrictEqual(names(cs.children), ['相依性', 'Data', 'Old', 'appsettings.json', 'Helper.cs', 'Settings.cs']);
  assert.deepStrictEqual(names(find(cs.children, 'Old').children), ['Legacy.cs']); // Compile Remove 後仍列為 None
  assert.deepStrictEqual(names(find(cs.children, 'appsettings.json').children), ['appsettings.Development.json']);
  assert.deepStrictEqual(names(find(cs.children, 'Settings.cs').children), ['Settings.Designer.cs']);
  const deps = find(cs.children, '相依性');
  assert.deepStrictEqual(names(deps.children), ['架構', '套件']);
  assert.equal(find(deps.children, '套件').children[0].detail, '2.1.35');
});

test('直接開啟專案檔', async () => {
  const root = makeSolution();
  const sol = await loadSolution(path.join(root, 'OrderSystem', 'OrderSystem.vbproj'));
  assert.equal(sol.projectOnly, true);
  assert.equal(sol.children[0].name, 'OrderSystem');
});
