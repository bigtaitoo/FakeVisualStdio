'use strict';
/**
 * 編碼與換行處理
 *
 * 原則：開檔時偵測「編碼、BOM、換行」，存檔時照原樣寫回，
 * 這樣舊的 Big5 原始檔、帶 BOM 的 UTF-8 檔、CRLF 換行都不會被改掉。
 */
const iconv = require('iconv-lite');
const jschardet = require('jschardet');

/** 下拉選單可選的編碼（id 為 iconv-lite 名稱） */
const ENCODINGS = [
  { id: 'utf8', label: 'UTF-8' },
  { id: 'cp950', label: 'Big5 (CP950 繁體中文)' },
  { id: 'gbk', label: 'GBK (簡體中文)' },
  { id: 'shift_jis', label: 'Shift-JIS (日文)' },
  { id: 'utf16le', label: 'UTF-16 LE' },
  { id: 'utf16be', label: 'UTF-16 BE' },
  { id: 'latin1', label: 'ISO-8859-1 (西歐)' },
];

const BOMS = {
  utf8: Buffer.from([0xef, 0xbb, 0xbf]),
  utf16le: Buffer.from([0xff, 0xfe]),
  utf16be: Buffer.from([0xfe, 0xff]),
};

/** 無法判斷時的預設編碼（台灣舊系統多半是 Big5） */
let fallbackEncoding = 'cp950';
function setFallbackEncoding(enc) {
  if (iconv.encodingExists(enc)) fallbackEncoding = enc;
}

function labelOf(id) {
  const e = ENCODINGS.find((x) => x.id === id);
  return e ? e.label : id.toUpperCase();
}

/** 檢查是否看起來是二進位檔（前 8KB 內有 NUL 字元，且不是 UTF-16） */
function looksBinary(buf) {
  const bomEnc = detectBom(buf);
  if (bomEnc === 'utf16le' || bomEnc === 'utf16be') return false;
  const n = Math.min(buf.length, 8192);
  for (let i = 0; i < n; i++) if (buf[i] === 0) return true;
  return false;
}

function detectBom(buf) {
  for (const [enc, bom] of Object.entries(BOMS)) {
    if (buf.length >= bom.length && buf.subarray(0, bom.length).equals(bom)) return enc;
  }
  return null;
}

function isValidUtf8(buf) {
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(buf);
    return true;
  } catch {
    return false;
  }
}

function isAscii(buf) {
  for (let i = 0; i < buf.length; i++) if (buf[i] > 0x7f) return false;
  return true;
}

/** 把 jschardet 回傳的名稱對應到 iconv-lite 名稱 */
function mapChardet(name) {
  if (!name) return null;
  const n = name.toLowerCase();
  if (n === 'big5') return 'cp950';
  if (n === 'gb2312' || n === 'gb18030' || n === 'gbk') return 'gbk';
  if (n === 'shift_jis') return 'shift_jis';
  if (n === 'euc-jp') return 'euc-jp';
  if (n === 'euc-kr') return 'euc-kr';
  if (n === 'windows-1252' || n === 'iso-8859-1') return 'latin1';
  if (iconv.encodingExists(n)) return n;
  return null;
}

/**
 * 偵測編碼
 * @returns {{encoding:string, bom:boolean, guessed:boolean}}
 *   guessed=true 表示是猜的（非 BOM、非合法 UTF-8），狀態列會標示「?」
 */
function detectEncoding(buf) {
  const bomEnc = detectBom(buf);
  if (bomEnc) return { encoding: bomEnc, bom: true, guessed: false };
  if (isAscii(buf) || isValidUtf8(buf)) return { encoding: 'utf8', bom: false, guessed: false };

  // 不是合法 UTF-8：先問 jschardet，只採信東亞編碼與西歐編碼
  let enc = null;
  try {
    const r = jschardet.detect(buf, {
      detectEncodings: ['Big5', 'GB2312', 'SHIFT_JIS', 'EUC-JP', 'EUC-KR', 'windows-1252'],
    });
    if (r && r.confidence >= 0.5) enc = mapChardet(r.encoding);
  } catch {
    /* 偵測失敗就用預設 */
  }
  if (!enc) enc = fallbackEncoding;
  return { encoding: enc, bom: false, guessed: true };
}

/**
 * 偵測換行
 * @returns {{eol:'\r\n'|'\n', mixed:boolean}}
 */
function detectEol(text) {
  let crlf = 0;
  let lf = 0;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) {
      if (i > 0 && text.charCodeAt(i - 1) === 13) crlf++;
      else lf++;
    }
  }
  if (crlf === 0 && lf === 0) {
    // 沒有換行：Windows 上預設 CRLF，其他預設 LF
    return { eol: process.platform === 'win32' ? '\r\n' : '\n', mixed: false };
  }
  return { eol: crlf >= lf ? '\r\n' : '\n', mixed: crlf > 0 && lf > 0 };
}

/** 把 Buffer 解碼成文字（去掉 BOM） */
function decode(buf, encoding, hasBom) {
  let body = buf;
  if (hasBom && BOMS[encoding]) body = buf.subarray(BOMS[encoding].length);
  return iconv.decode(body, encoding, { stripBOM: false });
}

/**
 * 讀檔內容 → 文字與中繼資料
 * @param {Buffer} buf
 * @param {string} [forceEncoding] 使用者指定「以某編碼重新開啟」
 */
function decodeFile(buf, forceEncoding) {
  let info;
  if (forceEncoding) {
    const bomEnc = detectBom(buf);
    info = { encoding: forceEncoding, bom: bomEnc === forceEncoding, guessed: false };
  } else {
    info = detectEncoding(buf);
  }
  const text = decode(buf, info.encoding, info.bom);
  const eolInfo = detectEol(text);
  return { text, ...info, ...eolInfo };
}

/**
 * 文字 → Buffer
 * 若字元無法以目標編碼表示（例如 Big5 存 emoji），回傳 lossy=true 讓前端警告。
 */
function encodeFile(text, encoding, withBom) {
  const body = iconv.encode(text, encoding, { addBOM: false });
  const roundTrip = iconv.decode(body, encoding);
  const lossy = roundTrip !== text;
  const bom = withBom && BOMS[encoding] ? BOMS[encoding] : null;
  return { buffer: bom ? Buffer.concat([bom, body]) : body, lossy };
}

/** 找出第一個無法以目標編碼表示的字元，用於提示 */
function findUnencodable(text, encoding) {
  for (const ch of text) {
    if (iconv.decode(iconv.encode(ch, encoding), encoding) !== ch) return ch;
  }
  return null;
}

module.exports = {
  ENCODINGS,
  labelOf,
  looksBinary,
  detectEncoding,
  detectEol,
  decodeFile,
  encodeFile,
  findUnencodable,
  setFallbackEncoding,
  isEncodingSupported: (e) => iconv.encodingExists(e),
};
