// 打包前端（Monaco ESM 版 + 前端程式）到 dist/renderer
// 用法：node build.mjs        一次打包
//       node build.mjs --watch 監看修改自動打包
import * as esbuild from 'esbuild';
import { rmSync } from 'node:fs';

const watch = process.argv.includes('--watch');
const outdir = 'dist/renderer';
rmSync(outdir, { recursive: true, force: true });

const M = 'node_modules/monaco-editor/esm/vs';

/** 主程式：bundle 成 app.js + app.css（Monaco 的 CSS、字型會一起輸出） */
const appOptions = {
  entryPoints: { app: 'src/renderer/app.js' },
  bundle: true,
  format: 'esm',
  target: 'chrome140',
  outdir,
  sourcemap: true,
  minify: !watch,
  loader: { '.ttf': 'file' },
  logLevel: 'info',
};

/**
 * Monaco 的 worker：檔名必須和 Monaco 內部 new URL('xxx.worker.js', import.meta.url) 一致，
 * 並與 app.js 放在同一個資料夾。
 */
const workerOptions = {
  entryPoints: {
    'editor.worker': `${M}/editor/editor.worker.js`,
    'ts.worker': `${M}/languages/features/typescript/ts.worker.js`,
    'json.worker': `${M}/languages/features/json/json.worker.js`,
    'css.worker': `${M}/languages/features/css/css.worker.js`,
    'html.worker': `${M}/languages/features/html/html.worker.js`,
  },
  bundle: true,
  format: 'esm',
  target: 'chrome140',
  outdir,
  minify: true,
  logLevel: 'info',
};

if (watch) {
  const ctx = await esbuild.context(appOptions);
  await esbuild.build(workerOptions);
  await ctx.watch();
  console.log('監看中… (Ctrl+C 結束)');
} else {
  await Promise.all([esbuild.build(appOptions), esbuild.build(workerOptions)]);
}
