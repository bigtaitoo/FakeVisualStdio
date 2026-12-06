'use strict';
const test = require('node:test');
const assert = require('node:assert');
const iconv = require('iconv-lite');
const enc = require('../src/main/encoding');

const VB_SAMPLE =
  "' 計算訂單金額\r\nPublic Class Form1\r\n    Private Sub Button1_Click() Handles Button1.Click\r\n        MsgBox(\"存檔完成\")\r\n    End Sub\r\nEnd Class\r\n";

test('UTF-8 無 BOM、LF', () => {
  const buf = Buffer.from('const a = "中文";\nconsole.log(a);\n', 'utf8');
  const r = enc.decodeFile(buf);
  assert.equal(r.encoding, 'utf8');
  assert.equal(r.bom, false);
  assert.equal(r.eol, '\n');
  assert.equal(r.guessed, false);
});

test('UTF-8 帶 BOM、CRLF：往返後位元組完全相同', () => {
  const buf = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(VB_SAMPLE, 'utf8')]);
  const r = enc.decodeFile(buf);
  assert.equal(r.encoding, 'utf8');
  assert.equal(r.bom, true);
  assert.equal(r.eol, '\r\n');
  assert.ok(!r.text.startsWith('﻿'), 'BOM 不應出現在文字裡');
  const out = enc.encodeFile(r.text, r.encoding, r.bom);
  assert.ok(out.buffer.equals(buf));
  assert.equal(out.lossy, false);
});

test('Big5 檔：偵測為 cp950，往返後位元組完全相同', () => {
  const buf = iconv.encode(VB_SAMPLE, 'cp950');
  const r = enc.decodeFile(buf);
  assert.equal(r.encoding, 'cp950');
  assert.equal(r.text, VB_SAMPLE);
  assert.equal(r.eol, '\r\n');
  assert.equal(r.guessed, true);
  const out = enc.encodeFile(r.text, r.encoding, r.bom);
  assert.ok(out.buffer.equals(buf));
});

test('短的 Big5 檔也能判斷', () => {
  const buf = iconv.encode("' 客戶資料\r\n", 'cp950');
  const r = enc.decodeFile(buf);
  assert.equal(r.encoding, 'cp950');
  assert.equal(r.text, "' 客戶資料\r\n");
});

test('Big5 存入無法表示的字元時回報 lossy', () => {
  const out = enc.encodeFile('訂單 😀', 'cp950', false);
  assert.equal(out.lossy, true);
  assert.equal(enc.findUnencodable('訂單 😀', 'cp950'), '😀');
});

test('指定編碼重新開啟', () => {
  const buf = iconv.encode('简体中文测试', 'gbk');
  const r = enc.decodeFile(buf, 'gbk');
  assert.equal(r.text, '简体中文测试');
  assert.equal(r.encoding, 'gbk');
});

test('UTF-16 LE 帶 BOM', () => {
  const buf = Buffer.concat([Buffer.from([0xff, 0xfe]), iconv.encode('Option Strict On\r\n', 'utf16le')]);
  const r = enc.decodeFile(buf);
  assert.equal(r.encoding, 'utf16le');
  assert.equal(r.bom, true);
  assert.equal(r.text, 'Option Strict On\r\n');
  assert.ok(enc.encodeFile(r.text, 'utf16le', true).buffer.equals(buf));
});

test('混合換行標示 mixed', () => {
  const r = enc.detectEol('a\r\nb\nc\r\n');
  assert.equal(r.eol, '\r\n');
  assert.equal(r.mixed, true);
});

test('二進位檔判斷', () => {
  assert.equal(enc.looksBinary(Buffer.from([0x4d, 0x5a, 0x00, 0x01])), true);
  assert.equal(enc.looksBinary(Buffer.from('Imports System\r\n')), false);
});
