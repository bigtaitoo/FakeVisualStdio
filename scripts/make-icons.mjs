#!/usr/bin/env node
// 從單一來源圖檔（SVG / PNG / JPG）產生 FakeVisualStudio 所需的全部圖示：
//   assets/icon.png (1024x1024)、assets/logo.png (256x256)、
//   assets/icon.icns (macOS)、assets/icon.ico (Windows 多尺寸)
// 用法：node scripts/make-icons.mjs [來源圖檔，預設 image/logo_donut.svg]
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const srcArg = process.argv[2];
const src = srcArg ? path.resolve(srcArg) : null;
if (src && !fs.existsSync(src)) {
  console.error('找不到來源圖檔：', src);
  process.exit(1);
}

const assetsDir = path.join(root, 'assets');
fs.mkdirSync(assetsDir, { recursive: true });
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fvs-icons-'));

try {
  const basePng = path.join(tmpDir, 'base-1024.png');
  if (!src) {
    // 預設使用內建 Swift CoreGraphics 腳本繪製雙甜甜圈交錯圖示
    const swiftScript = path.join(root, 'scripts', 'render-donut-icon.swift');
    execFileSync('swift', [swiftScript, basePng], { stdio: 'pipe' });
  } else if (src.toLowerCase().endsWith('.svg')) {
    execFileSync('qlmanage', ['-t', '-s', '1024', '-o', tmpDir, src], { stdio: 'pipe' });
    const rendered = path.join(tmpDir, `${path.basename(src)}.png`);
    if (!fs.existsSync(rendered)) throw new Error('SVG 轉 PNG 失敗');
    fs.copyFileSync(rendered, basePng);
  } else {
    execFileSync('sips', ['-s', 'format', 'png', '-z', '1024', '1024', src, '--out', basePng], { stdio: 'pipe' });
  }

  // 1) assets/icon.png (1024x1024)
  const iconPng = path.join(assetsDir, 'icon.png');
  execFileSync('sips', ['-s', 'format', 'png', '-z', '1024', '1024', basePng, '--out', iconPng], { stdio: 'pipe' });

  // 2) assets/logo.png (256x256)
  const logoPng = path.join(assetsDir, 'logo.png');
  execFileSync('sips', ['-s', 'format', 'png', '-z', '256', '256', basePng, '--out', logoPng], { stdio: 'pipe' });

  // 3) assets/icon.icns (macOS 多尺寸 PNG-in-ICNS：16, 32, 64, 128, 256, 512, 1024)
  const icnsSpecs = [
    ['icp4', 16],
    ['icp5', 32],
    ['icp6', 64],
    ['ic07', 128],
    ['ic08', 256],
    ['ic09', 512],
    ['ic10', 1024],
  ];
  const icnsChunks = icnsSpecs.map(([osType, size]) => {
    const out = path.join(tmpDir, `icns-${size}.png`);
    execFileSync('sips', ['-s', 'format', 'png', '-z', String(size), String(size), basePng, '--out', out], { stdio: 'pipe' });
    const png = fs.readFileSync(out);
    const hdr = Buffer.alloc(8);
    hdr.write(osType, 0, 4, 'ascii');
    hdr.writeUInt32BE(8 + png.length, 4);
    return Buffer.concat([hdr, png]);
  });
  const icnsTotal = 8 + icnsChunks.reduce((sum, b) => sum + b.length, 0);
  const icnsHeader = Buffer.alloc(8);
  icnsHeader.write('icns', 0, 4, 'ascii');
  icnsHeader.writeUInt32BE(icnsTotal, 4);
  const iconIcns = path.join(assetsDir, 'icon.icns');
  fs.writeFileSync(iconIcns, Buffer.concat([icnsHeader, ...icnsChunks]));

  // 4) assets/icon.ico (Windows 多尺寸 PNG-in-ICO：16, 32, 48, 64, 128, 256)
  const icoSizes = [16, 32, 48, 64, 128, 256];
  const pngBuffers = icoSizes.map((size) => {
    const out = path.join(tmpDir, `ico-${size}.png`);
    execFileSync('sips', ['-s', 'format', 'png', '-z', String(size), String(size), basePng, '--out', out], { stdio: 'pipe' });
    return { size, buf: fs.readFileSync(out) };
  });
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type: ICO
  header.writeUInt16LE(pngBuffers.length, 4);

  const dirEntries = [];
  let offset = 6 + 16 * pngBuffers.length;
  for (const { size, buf } of pngBuffers) {
    const entry = Buffer.alloc(16);
    entry.writeUInt8(size === 256 ? 0 : size, 0);
    entry.writeUInt8(size === 256 ? 0 : size, 1);
    entry.writeUInt8(0, 2); // color palette
    entry.writeUInt8(0, 3); // reserved
    entry.writeUInt16LE(1, 4); // color planes
    entry.writeUInt16LE(32, 6); // bits per pixel
    entry.writeUInt32LE(buf.length, 8);
    entry.writeUInt32LE(offset, 12);
    dirEntries.push(entry);
    offset += buf.length;
  }
  const iconIco = path.join(assetsDir, 'icon.ico');
  fs.writeFileSync(iconIco, Buffer.concat([header, ...dirEntries, ...pngBuffers.map((x) => x.buf)]));

  console.log('已成功產生圖示：');
  for (const f of [iconPng, logoPng, iconIcns, iconIco]) {
    console.log(`  - ${path.relative(root, f)} (${fs.statSync(f).size} bytes)`);
  }
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
