'use strict';
const test = require('node:test');
const assert = require('node:assert');
const pe = require('../src/main/projectEdit');

const VBPROJ = [
  '<?xml version="1.0" encoding="utf-8"?>',
  '<Project ToolsVersion="15.0" xmlns="http://schemas.microsoft.com/developer/msbuild/2003">',
  '  <PropertyGroup>',
  '    <ProjectGuid>{11111111-AAAA-BBBB-CCCC-111111111111}</ProjectGuid>',
  '  </PropertyGroup>',
  '  <ItemGroup>',
  '    <Reference Include="System" />',
  '    <Reference Include="System.Data" />',
  '  </ItemGroup>',
  '  <ItemGroup>',
  '    <Compile Include="Form1.vb">',
  '      <SubType>Form</SubType>',
  '    </Compile>',
  '    <Compile Include="Form1.Designer.vb">',
  '      <DependentUpon>Form1.vb</DependentUpon>',
  '    </Compile>',
  '    <Compile Include="Modules\\DbHelper.vb" />',
  '  </ItemGroup>',
  '  <ItemGroup>',
  '    <EmbeddedResource Include="Form1.resx">',
  '      <DependentUpon>Form1.vb</DependentUpon>',
  '    </EmbeddedResource>',
  '  </ItemGroup>',
  '  <ItemGroup>',
  '    <Folder Include="Reports\\" />',
  '  </ItemGroup>',
  '  <!-- 自訂註解 -->',
  '  <Import Project="$(MSBuildToolsPath)\\Microsoft.VisualBasic.targets" />',
  '</Project>',
  '',
].join('\r\n');

/** 只比較變動的行 */
function diff(a, b) {
  const A = a.split('\r\n');
  const B = b.split('\r\n');
  const added = B.filter((l) => !A.includes(l));
  const removed = A.filter((l) => !B.includes(l));
  return { added, removed };
}

test('加入項目：依字母順序插入同類型群組，保留 CRLF 與縮排', () => {
  const out = pe.addItems(VBPROJ, [
    { type: 'Compile', include: 'Customer.vb' },
    { type: 'Compile', include: 'Modules\\Zeta.vb' },
  ]);
  const d = diff(VBPROJ, out);
  assert.deepStrictEqual(d.removed, []);
  assert.deepStrictEqual(d.added, ['    <Compile Include="Customer.vb" />', '    <Compile Include="Modules\\Zeta.vb" />']);
  assert.ok(out.indexOf('Customer.vb') < out.indexOf('Form1.vb'));
  assert.ok(!/[^\r]\n/.test(out), '只能有 CRLF');
  // 重複加入不變
  assert.equal(pe.addItems(out, [{ type: 'Compile', include: 'Customer.vb' }]), out);
});

test('加入 Form 三個檔（含 DependentUpon 與 SubType）', () => {
  const out = pe.addItems(VBPROJ, [
    { type: 'Compile', include: 'Form2.vb', meta: { SubType: 'Form' } },
    { type: 'Compile', include: 'Form2.Designer.vb', meta: { DependentUpon: 'Form2.vb' } },
    { type: 'EmbeddedResource', include: 'Form2.resx', meta: { DependentUpon: 'Form2.vb' } },
  ]);
  assert.match(out, /    <Compile Include="Form2\.vb">\r\n      <SubType>Form<\/SubType>\r\n    <\/Compile>\r\n/);
  assert.match(out, /<EmbeddedResource Include="Form2\.resx">\r\n      <DependentUpon>Form2\.vb<\/DependentUpon>/);
  const items = pe.scanItems(out).flatMap((g) => g.items);
  assert.equal(items.filter((i) => i.type === 'Compile').length, 5);
});

test('沒有同類型項目時新增 ItemGroup', () => {
  const out = pe.addItems(VBPROJ, [{ type: 'None', include: 'App.config' }]);
  assert.match(out, /  <ItemGroup>\r\n    <None Include="App\.config" \/>\r\n  <\/ItemGroup>\r\n/);
  assert.ok(out.indexOf('App.config') < out.indexOf('<!-- 自訂註解 -->'));
});

test('移除項目：群組變空就整個移除', () => {
  let out = pe.removeItems(VBPROJ, (it) => it.include === 'Form1.resx');
  assert.ok(!out.includes('Form1.resx'));
  assert.equal(pe.scanItems(out).length, 3);
  out = pe.removeItems(VBPROJ, (it) => it.include === 'Modules\\DbHelper.vb');
  assert.deepStrictEqual(diff(VBPROJ, out), { added: [], removed: ['    <Compile Include="Modules\\DbHelper.vb" />'] });
});

test('改名：Include 與 DependentUpon 一起改；資料夾改名連同底下項目', () => {
  let out = pe.renameItems(VBPROJ, 'Form1.vb', 'MainForm.vb');
  out = pe.renameItems(out, 'Form1.Designer.vb', 'MainForm.Designer.vb');
  out = pe.renameItems(out, 'Form1.resx', 'MainForm.resx');
  assert.ok(!/Form1/.test(out));
  assert.equal((out.match(/<DependentUpon>MainForm\.vb<\/DependentUpon>/g) || []).length, 2);
  const out2 = pe.renameItems(VBPROJ, 'Modules', 'Common');
  assert.match(out2, /<Compile Include="Common\\DbHelper\.vb" \/>/);
});

test('檔案加入空資料夾後移除 <Folder Include>', () => {
  const out = pe.removeFolderItemsFor(VBPROJ, 'Reports\\Daily.vb');
  assert.ok(!out.includes('Folder Include'));
});

test('參考與套件', () => {
  let out = pe.addReference(VBPROJ, 'System.Xml');
  assert.ok(out.indexOf('System.Xml') > out.indexOf('"System.Data"'));
  out = pe.removeReference(out, 'Reference', 'System.Data');
  assert.ok(!out.includes('"System.Data"'));
  out = pe.addProjectReference(out, '..\\Common\\Common.csproj', 'Common', 'ABCDEF00-0000-0000-0000-000000000000');
  assert.match(out, /<ProjectReference Include="\.\.\\Common\\Common\.csproj">\r\n      <Project>\{abcdef00-0000-0000-0000-000000000000\}<\/Project>\r\n      <Name>Common<\/Name>/);
  const sdk = '<Project Sdk="Microsoft.NET.Sdk">\n  <PropertyGroup>\n    <TargetFramework>net8.0</TargetFramework>\n  </PropertyGroup>\n</Project>\n';
  let s = pe.addPackageReference(sdk, 'Dapper', '2.1.35');
  assert.match(s, /  <ItemGroup>\n    <PackageReference Include="Dapper" Version="2\.1\.35" \/>\n  <\/ItemGroup>\n<\/Project>/);
  s = pe.addPackageReference(s, 'Dapper', '2.1.66');
  assert.match(s, /Version="2\.1\.66"/);
  assert.equal((s.match(/Dapper/g) || []).length, 1);
  s = pe.removeReference(s, 'PackageReference', 'Dapper');
  assert.ok(!s.includes('ItemGroup'));
  assert.ok(pe.isSdkProject(sdk));
  assert.ok(!pe.isSdkProject(VBPROJ));
  assert.equal(pe.projectGuidOf(VBPROJ), '11111111-AAAA-BBBB-CCCC-111111111111');
});

const SLN = [
  '',
  'Microsoft Visual Studio Solution File, Format Version 12.00',
  '# Visual Studio Version 17',
  'Project("{F184B08F-C81C-45F6-A57F-5ABD9991F28F}") = "OrderSystem", "OrderSystem\\OrderSystem.vbproj", "{11111111-1111-1111-1111-111111111111}"',
  'EndProject',
  'Global',
  '\tGlobalSection(SolutionConfigurationPlatforms) = preSolution',
  '\t\tDebug|Any CPU = Debug|Any CPU',
  '\t\tRelease|Any CPU = Release|Any CPU',
  '\tEndGlobalSection',
  '\tGlobalSection(ProjectConfigurationPlatforms) = postSolution',
  '\t\t{11111111-1111-1111-1111-111111111111}.Debug|Any CPU.ActiveCfg = Debug|Any CPU',
  '\t\t{11111111-1111-1111-1111-111111111111}.Debug|Any CPU.Build.0 = Debug|Any CPU',
  '\tEndGlobalSection',
  '\tGlobalSection(SolutionProperties) = preSolution',
  '\t\tHideSolutionNode = FALSE',
  '\tEndGlobalSection',
  'EndGlobal',
  '',
].join('\r\n');

test('.sln 加入專案、方案資料夾與巢狀，再移除', () => {
  let { text, guid: fg } = pe.slnAddProject(SLN, { name: 'Libs', relPath: 'Libs', typeGuid: pe.SLN_TYPE.folder });
  const r = pe.slnAddProject(text, { name: 'Common', relPath: 'Common\\Common.csproj', typeGuid: pe.SLN_TYPE.csSdk, guid: '22222222-2222-2222-2222-222222222222', parentGuid: fg });
  text = r.text;
  assert.match(text, /Project\("\{9A19103F-16F7-4668-BE54-9A1E7A4F7556\}"\) = "Common", "Common\\Common\.csproj", "\{22222222-2222-2222-2222-222222222222\}"\r\nEndProject\r\nGlobal/);
  assert.match(text, /\t\t\{22222222-2222-2222-2222-222222222222\}\.Release\|Any CPU\.Build\.0 = Release\|Any CPU\r\n\tEndGlobalSection/);
  assert.match(text, new RegExp(`GlobalSection\\(NestedProjects\\) = preSolution\\r\\n\\t\\t\\{22222222-2222-2222-2222-222222222222\\} = \\{${fg}\\}\\r\\n\\tEndGlobalSection\\r\\n\\tGlobalSection\\(SolutionProperties\\)`));
  assert.deepStrictEqual(pe.slnChildren(text, fg), ['22222222-2222-2222-2222-222222222222']);
  // 移除
  let back = pe.slnRemoveProject(text, '22222222-2222-2222-2222-222222222222');
  back = pe.slnRemoveProject(back, fg);
  assert.ok(!back.includes('22222222'));
  assert.ok(!back.includes(fg));
  assert.ok(!/[^\r]\n/.test(back));
  assert.equal(back, SLN); // 完全回到原樣
});

test('.slnx 加入與移除', () => {
  const x = '<Solution>\n  <Folder Name="/Libs/">\n  </Folder>\n  <Project Path="App/App.csproj" />\n</Solution>\n';
  let t = pe.slnxAddProject(x, 'Common\\Common.csproj', 'Libs');
  assert.match(t, /<Folder Name="\/Libs\/">\n    <Project Path="Common\/Common\.csproj" \/>/);
  t = pe.slnxRemoveProject(t, 'App/App.csproj');
  assert.ok(!t.includes('App/App.csproj'));
});

test('package.json / composer.json / pom.xml / build.gradle', () => {
  const pkg = '{\n  "name": "balance",\n  "dependencies": {\n    "mssql": "^11.0.0"\n  }\n}\n';
  let t = pe.editJsonDeps(pkg, 'dependencies', 'express', '^4.21.0');
  assert.equal(t, '{\n  "name": "balance",\n  "dependencies": {\n    "express": "^4.21.0",\n    "mssql": "^11.0.0"\n  }\n}\n');
  t = pe.editJsonDeps(t, 'dependencies', 'mssql', null, true);
  assert.ok(!t.includes('mssql'));

  const pom = '<project>\n    <modelVersion>4.0.0</modelVersion>\n    <dependencies>\n        <dependency>\n            <groupId>junit</groupId>\n            <artifactId>junit</artifactId>\n        </dependency>\n    </dependencies>\n</project>\n';
  let p = pe.pomAddDependency(pom, 'com.microsoft.sqlserver', 'mssql-jdbc', '12.8.1.jre11');
  assert.match(p, /        <dependency>\n            <groupId>com\.microsoft\.sqlserver<\/groupId>\n            <artifactId>mssql-jdbc<\/artifactId>\n            <version>12\.8\.1\.jre11<\/version>\n        <\/dependency>\n    <\/dependencies>/);
  p = pe.pomRemoveDependency(p, 'junit', 'junit');
  assert.ok(!p.includes('junit'));

  const g = "plugins { id 'java' }\n\ndependencies {\n    implementation 'a:b:1'\n}\n";
  let gg = pe.gradleAddDependency(g, 'implementation', 'com.google.guava:guava:33.0.0-jre', false);
  assert.equal(gg, "plugins { id 'java' }\n\ndependencies {\n    implementation 'a:b:1'\n    implementation 'com.google.guava:guava:33.0.0-jre'\n}\n");
  gg = pe.gradleRemoveDependency(gg, 'a:b');
  assert.ok(!gg.includes("'a:b:1'"));
});
