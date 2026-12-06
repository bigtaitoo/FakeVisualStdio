'use strict';
/**
 * macOS：從 Dock / Finder 啟動的程式拿不到終端機裡的 PATH（例如 nvm、Homebrew），
 * 語言伺服器會找不到指令。這裡向登入 shell 要 PATH 合併進來。
 */
const { execFile } = require('child_process');

function fixPath() {
  return new Promise((resolve) => {
    if (process.platform !== 'darwin') return resolve(false);
    const shell = process.env.SHELL || '/bin/zsh';
    const marker = '__FVS_PATH__';
    execFile(shell, ['-ilc', `printf "${marker}%s${marker}" "$PATH"`], { timeout: 4000 }, (err, stdout) => {
      if (err || !stdout) return resolve(false);
      const m = stdout.match(new RegExp(`${marker}(.*)${marker}`));
      if (!m) return resolve(false);
      const merged = new Set([...m[1].split(':'), ...(process.env.PATH || '').split(':')].filter(Boolean));
      process.env.PATH = [...merged].join(':');
      resolve(true);
    });
  });
}

module.exports = { fixPath };
