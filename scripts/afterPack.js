// electron-builder 打包後：
// - 刪掉其他平台的 node-pty 原生檔（node-pty 不在 asar 內，可以直接整理）
// - macOS：確保 spawn-helper 有執行權限
const fs = require('fs');
const path = require('path');

exports.default = async function afterPack(context) {
  const platform = context.electronPlatformName; // darwin / win32
  const arch = { 0: 'ia32', 1: 'x64', 2: 'armv7l', 3: 'arm64', 4: 'universal' }[context.arch] || 'x64';
  let resources = path.join(context.appOutDir, 'resources');
  if (platform === 'darwin') {
    const app = fs.readdirSync(context.appOutDir).find((n) => n.endsWith('.app'));
    if (!app) return;
    resources = path.join(context.appOutDir, app, 'Contents', 'Resources');
  }
  const base = path.join(resources, 'app.asar.unpacked', 'node_modules', 'node-pty', 'prebuilds');
  if (!fs.existsSync(base)) return;
  for (const d of fs.readdirSync(base)) {
    const keep = d.startsWith(platform + '-') && (arch === 'universal' || d === `${platform}-${arch}`);
    if (!keep) fs.rmSync(path.join(base, d), { recursive: true, force: true });
    else if (platform === 'darwin') {
      const helper = path.join(base, d, 'spawn-helper');
      if (fs.existsSync(helper)) fs.chmodSync(helper, 0o755);
    }
  }
};
