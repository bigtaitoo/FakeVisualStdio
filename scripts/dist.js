// 打包執行檔：node scripts/dist.js win|mac [--all]
// - Windows：在 Windows 上產生安裝程式＋免安裝檔＋zip；在 macOS／Linux 上產生免安裝檔＋zip（安裝程式需要 Windows 或 Wine）
// - macOS：只能在 Mac 上打包；預設為目前這台 Mac 的架構，--all 同時產生 Apple Silicon 與 Intel 版
// - 為避免 Synology Drive / iCloud / OneDrive 雲端同步與 .app 打包簽章衝突，
//   會先在系統本機暫存目錄完成打包，最後只把最終成品（.dmg / .zip / .exe）複製回專案的 release/。
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const target = process.argv[2];
const all = process.argv.includes('--all');
const root = path.resolve(__dirname, '..');
const releaseDir = path.join(root, 'release');
const bin = path.join(root, 'node_modules', '.bin', process.platform === 'win32' ? 'electron-builder.cmd' : 'electron-builder');

let args;
if (target === 'win') {
  const targets = process.platform === 'win32' ? ['nsis', 'portable', 'zip'] : ['portable', 'zip'];
  if (process.platform !== 'win32') console.log('（不是在 Windows 上打包：產生免安裝檔與 zip；安裝程式 Setup.exe 請在 Windows 上執行同一個指令）');
  args = ['--win', ...targets, '--x64'];
} else if (target === 'mac') {
  if (process.platform !== 'darwin') {
    console.error('macOS 版只能在 Mac 上打包。');
    process.exit(1);
  }
  args = ['--mac', ...(all ? ['--arm64', '--x64'] : [])];
} else {
  console.error('用法：node scripts/dist.js win|mac [--all]');
  process.exit(1);
}

const tmpOut = fs.mkdtempSync(path.join(os.tmpdir(), 'fvs-release-'));
console.log(`本機暫存打包目錄：${tmpOut}`);

const ARTIFACT_RE = /\.(dmg|zip|exe|msi|pkg)$/i;

try {
  const r = spawnSync(bin, [...args, `-c.directories.output=${tmpOut}`], {
    cwd: root,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
  if (r.status !== 0) process.exit(r.status ?? 1);

  fs.mkdirSync(releaseDir, { recursive: true });
  const copied = [];
  for (const entry of fs.readdirSync(tmpOut, { withFileTypes: true })) {
    if (!entry.isFile() || !ARTIFACT_RE.test(entry.name)) continue;
    const src = path.join(tmpOut, entry.name);
    const dst = path.join(releaseDir, entry.name);
    fs.copyFileSync(src, dst);
    copied.push(entry.name);
  }

  console.log('\n完成：最終成品已複製到 release 資料夾：');
  for (const name of copied) console.log(`  - release/${name}`);
} finally {
  fs.rmSync(tmpOut, { recursive: true, force: true });
}
