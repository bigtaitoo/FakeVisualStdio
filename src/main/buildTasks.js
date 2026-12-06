'use strict';
/**
 * 依方案、專案或檔案產生可執行的工作（建置、重建、清除、執行、測試、npm 指令碼…）
 *
 * 工作格式：{ id, label, cmd, cwd, group:'build'|'run'|'test'|'clean'|'other', terminal:boolean, note? }
 *   terminal=true：在終端機分頁執行（可互動，例如主控台程式、網站伺服器）
 *   terminal=false：在「輸出」執行並解析錯誤清單
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const isWin = process.platform === 'win32';
const q = (p) => (isWin ? `"${p}"` : `'${String(p).replace(/'/g, `'\\''`)}'`);

let msbuildCache;
/** Windows：用 vswhere 找 Visual Studio 的 MSBuild（建置 .NET Framework 專案需要） */
function findMsbuild() {
  if (msbuildCache !== undefined) return msbuildCache;
  msbuildCache = null;
  if (!isWin) return null;
  try {
    const vswhere = path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Microsoft Visual Studio', 'Installer', 'vswhere.exe');
    if (fs.existsSync(vswhere)) {
      const out = execFileSync(vswhere, ['-latest', '-prerelease', '-products', '*', '-requires', 'Microsoft.Component.MSBuild', '-find', 'MSBuild\\**\\Bin\\MSBuild.exe'], { encoding: 'utf8' });
      const p = out.split(/\r?\n/).find((l) => l.trim());
      if (p) msbuildCache = p.trim();
    }
  } catch {
    /* 沒有安裝 Visual Studio */
  }
  return msbuildCache;
}

function readJson(p) {
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return null;
  }
}

/** 舊式 .NET Framework 專案的輸出檔：bin\Debug\組件名稱.exe */
function oldStyleExe(projPath, config) {
  let txt = '';
  try {
    txt = fs.readFileSync(projPath, 'utf8');
  } catch {
    return null;
  }
  const name = (txt.match(/<AssemblyName>([^<]+)<\/AssemblyName>/) || [])[1] || path.basename(projPath, path.extname(projPath));
  return path.join(path.dirname(projPath), 'bin', config, `${name}.exe`);
}

/**
 * .NET 方案或專案
 * @param {{path:string, isSolution?:boolean, hasOldStyle?:boolean, sdk?:boolean, outputType?:string, config?:string, startup?:{path:string, sdk:boolean, outputType:string, name:string}}} t
 */
function dotnetTasks(t) {
  const config = t.config || 'Debug';
  const cwd = path.dirname(t.path);
  const target = q(t.path);
  const msbuild = t.hasOldStyle || t.sdk === false ? findMsbuild() : null;
  const tasks = [];
  let note = null;
  if ((t.hasOldStyle || t.sdk === false) && !isWin) {
    note = '提示：.NET Framework（舊式）專案通常要在 Windows 上用 Visual Studio 的 MSBuild 建置；這裡改用 dotnet build 嘗試，可能出現缺少參考組件的錯誤。';
  }
  if (msbuild) {
    const mb = `${q(msbuild)} ${target} -nologo -v:minimal -p:Configuration=${config}`;
    tasks.push(
      { id: 'build', label: '建置', cmd: `${mb} -t:Build -restore`, cwd, group: 'build' },
      { id: 'rebuild', label: '重建', cmd: `${mb} -t:Rebuild -restore`, cwd, group: 'build' },
      { id: 'clean', label: '清除', cmd: `${mb} -t:Clean`, cwd, group: 'clean' }
    );
  } else {
    tasks.push(
      { id: 'build', label: '建置', cmd: `dotnet build ${target} -c ${config}`, cwd, group: 'build', note },
      { id: 'rebuild', label: '重建', cmd: `dotnet build ${target} -c ${config} --no-incremental`, cwd, group: 'build', note },
      { id: 'clean', label: '清除', cmd: `dotnet clean ${target} -c ${config}`, cwd, group: 'clean' },
      { id: 'restore', label: '還原 NuGet 套件', cmd: `dotnet restore ${target}`, cwd, group: 'other' },
      { id: 'test', label: '執行測試', cmd: `dotnet test ${target} -c ${config}`, cwd, group: 'test' }
    );
  }
  // 執行：方案用啟始專案，專案用自己
  const run = t.isSolution ? t.startup : t.outputType ? { path: t.path, sdk: t.sdk, outputType: t.outputType, name: path.basename(t.path) } : null;
  if (run && /exe/i.test(run.outputType || '')) {
    if (run.sdk !== false) {
      tasks.push({ id: 'run', label: `執行 ${run.name}`, cmd: `dotnet run --project ${q(run.path)} -c ${config}`, cwd: path.dirname(run.path), group: 'run', terminal: true });
    } else if (isWin) {
      const exe = oldStyleExe(run.path, config);
      const build = msbuild ? `${q(msbuild)} ${q(run.path)} -nologo -v:minimal -p:Configuration=${config} -t:Build -restore && ` : '';
      tasks.push({ id: 'run', label: `執行 ${run.name}`, cmd: `${build}${q(exe)}`, cwd: path.dirname(run.path), group: 'run', terminal: true });
    }
  }
  return tasks;
}

function mavenTasks(dir, mainClass) {
  const mvnw = fs.existsSync(path.join(dir, isWin ? 'mvnw.cmd' : 'mvnw'));
  const mvn = mvnw ? (isWin ? 'mvnw.cmd' : './mvnw') : 'mvn';
  const tasks = [
    { id: 'build', label: '建置（compile）', cmd: `${mvn} -B compile`, cwd: dir, group: 'build' },
    { id: 'package', label: '封裝（package）', cmd: `${mvn} -B package -DskipTests`, cwd: dir, group: 'build' },
    { id: 'test', label: '執行測試（test）', cmd: `${mvn} -B test`, cwd: dir, group: 'test' },
    { id: 'clean', label: '清除（clean）', cmd: `${mvn} -B clean`, cwd: dir, group: 'clean' },
  ];
  if (mainClass) tasks.push({ id: 'run', label: `執行 ${mainClass}`, cmd: `${mvn} -B -q compile exec:java -Dexec.mainClass=${mainClass}`, cwd: dir, group: 'run', terminal: true });
  return tasks;
}

function gradleTasks(dir) {
  const wrapper = fs.existsSync(path.join(dir, isWin ? 'gradlew.bat' : 'gradlew'));
  const g = wrapper ? (isWin ? 'gradlew.bat' : './gradlew') : 'gradle';
  let hasApp = false;
  for (const f of ['build.gradle', 'build.gradle.kts']) {
    try {
      if (/\bapplication\b/.test(fs.readFileSync(path.join(dir, f), 'utf8'))) hasApp = true;
    } catch {
      /* 沒有這個檔 */
    }
  }
  const tasks = [
    { id: 'build', label: '建置（build）', cmd: `${g} build -x test --console=plain`, cwd: dir, group: 'build' },
    { id: 'test', label: '執行測試（test）', cmd: `${g} test --console=plain`, cwd: dir, group: 'test' },
    { id: 'clean', label: '清除（clean）', cmd: `${g} clean --console=plain`, cwd: dir, group: 'clean' },
  ];
  if (hasApp) tasks.push({ id: 'run', label: '執行（run）', cmd: `${g} run --console=plain`, cwd: dir, group: 'run', terminal: true });
  return tasks;
}

function npmTasks(pkgPath) {
  const dir = path.dirname(pkgPath);
  const pkg = readJson(pkgPath) || {};
  const scripts = pkg.scripts || {};
  const yarn = fs.existsSync(path.join(dir, 'yarn.lock'));
  const pnpm = fs.existsSync(path.join(dir, 'pnpm-lock.yaml'));
  const pm = pnpm ? 'pnpm' : yarn ? 'yarn' : 'npm';
  const tasks = [{ id: 'install', label: `${pm} install`, cmd: `${pm} install`, cwd: dir, group: 'other' }];
  if (scripts.build) tasks.push({ id: 'build', label: `建置（${pm} run build）`, cmd: `${pm} run build`, cwd: dir, group: 'build' });
  if (scripts.start) tasks.push({ id: 'run', label: `執行（${pm} start）`, cmd: `${pm} start`, cwd: dir, group: 'run', terminal: true });
  else if (pkg.main || fs.existsSync(path.join(dir, 'index.js')) || fs.existsSync(path.join(dir, 'app.js'))) {
    const main = pkg.main || (fs.existsSync(path.join(dir, 'app.js')) ? 'app.js' : 'index.js');
    tasks.push({ id: 'run', label: `執行（node ${main}）`, cmd: `node ${q(main)}`, cwd: dir, group: 'run', terminal: true });
  }
  if (scripts.test) tasks.push({ id: 'test', label: `執行測試（${pm} test）`, cmd: `${pm} test`, cwd: dir, group: 'test' });
  for (const name of Object.keys(scripts)) {
    if (['build', 'start', 'test'].includes(name)) continue;
    const long = /dev|serve|watch|start/i.test(name);
    tasks.push({ id: `script:${name}`, label: `${pm} run ${name}`, cmd: `${pm} run ${name}`, cwd: dir, group: 'other', terminal: long, detail: scripts[name] });
  }
  return tasks;
}

function composerTasks(file) {
  const dir = path.dirname(file);
  const c = readJson(file) || {};
  const tasks = [
    { id: 'install', label: 'composer install', cmd: 'composer install', cwd: dir, group: 'other' },
    { id: 'update', label: 'composer update', cmd: 'composer update', cwd: dir, group: 'other' },
  ];
  const pub = ['public', 'web', 'htdocs', 'www'].map((d) => path.join(dir, d)).find((d) => fs.existsSync(d)) || dir;
  tasks.push({ id: 'run', label: '啟動 PHP 內建伺服器（localhost:8000）', cmd: `php -S localhost:8000 -t ${q(pub)}`, cwd: dir, group: 'run', terminal: true });
  for (const name of Object.keys(c.scripts || {})) {
    tasks.push({ id: `script:${name}`, label: `composer run-script ${name}`, cmd: `composer run-script ${name}`, cwd: dir, group: 'other' });
  }
  return tasks;
}

/** 目前檔案 */
function fileTasks(file, extra = {}) {
  const ext = path.extname(file).toLowerCase();
  const dir = path.dirname(file);
  const f = q(file);
  switch (ext) {
    case '.js':
    case '.mjs':
    case '.cjs':
      return [
        { id: 'run', label: `執行 node ${path.basename(file)}`, cmd: `node ${f}`, cwd: extra.cwd || dir, group: 'run', terminal: true },
        { id: 'check', label: '檢查語法（node --check）', cmd: `node --check ${f}`, cwd: dir, group: 'build' },
      ];
    case '.php':
      return [
        { id: 'check', label: '檢查語法（php -l）', cmd: `php -l ${f}`, cwd: dir, group: 'build' },
        { id: 'run', label: `執行 php ${path.basename(file)}`, cmd: `php ${f}`, cwd: dir, group: 'run', terminal: true },
        { id: 'serve', label: '以此資料夾啟動 PHP 內建伺服器（localhost:8000）', cmd: `php -S localhost:8000 -t ${q(dir)}`, cwd: dir, group: 'run', terminal: true },
      ];
    case '.java':
      return [
        { id: 'check', label: '編譯檢查（javac）', cmd: `javac -d ${q(path.join(require('os').tmpdir(), 'fvs-javac'))} ${f}`, cwd: dir, group: 'build' },
        { id: 'run', label: `執行 java ${path.basename(file)}（單一檔案）`, cmd: `java ${f}`, cwd: dir, group: 'run', terminal: true },
      ];
    case '.py':
      return [{ id: 'run', label: `執行 python3 ${path.basename(file)}`, cmd: `${isWin ? 'python' : 'python3'} ${f}`, cwd: dir, group: 'run', terminal: true }];
    case '.sh':
      return isWin ? [] : [{ id: 'run', label: `執行 bash ${path.basename(file)}`, cmd: `bash ${f}`, cwd: dir, group: 'run', terminal: true }];
    case '.ps1':
      return [{ id: 'run', label: `執行 ${path.basename(file)}`, cmd: `pwsh -File ${f}`, cwd: dir, group: 'run', terminal: true }];
    case '.bat':
    case '.cmd':
      return isWin ? [{ id: 'run', label: `執行 ${path.basename(file)}`, cmd: f, cwd: dir, group: 'run', terminal: true }] : [];
    default:
      return [];
  }
}

/** 從 Java 原始碼取得主類別名稱（package + 檔名），有 main 方法才算 */
function javaMainClass(file) {
  try {
    const t = fs.readFileSync(file, 'utf8');
    if (!/static\s+void\s+main\s*\(/.test(t)) return null;
    const pkg = (t.match(/^\s*package\s+([\w.]+)\s*;/m) || [])[1];
    const name = path.basename(file, '.java');
    return pkg ? `${pkg}.${name}` : name;
  } catch {
    return null;
  }
}

/**
 * 產生工作清單
 * @param {object} t { kind:'solution'|'msbuild'|'maven'|'gradle'|'npm'|'composer'|'file', path, ... }
 */
function tasksFor(t) {
  switch (t.kind) {
    case 'solution':
      return dotnetTasks({ ...t, isSolution: true });
    case 'msbuild':
      return dotnetTasks(t);
    case 'maven':
      return mavenTasks(t.dir, t.activeFile && t.activeFile.endsWith('.java') ? javaMainClass(t.activeFile) : null);
    case 'gradle':
      return gradleTasks(t.dir);
    case 'npm':
      return npmTasks(t.path);
    case 'composer':
      return composerTasks(t.path);
    case 'file':
      return fileTasks(t.path, t);
    default:
      return [];
  }
}

module.exports = { tasksFor, fileTasks, npmTasks, dotnetTasks, javaMainClass, findMsbuild };
