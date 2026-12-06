// 程式碼清除（Code Cleanup）共用邏輯：移除行尾空白、統一結尾換行

/**
 * 清除文字中的多餘空白與結尾換行
 * @param {string} text
 * @param {object} [opts]
 * @param {boolean} [opts.trimTrailingWhitespace=true] 移除每行尾端多餘空白與 Tab
 * @param {boolean} [opts.insertFinalNewline=true] 檔案結尾補上換行
 * @param {boolean} [opts.trimFinalNewlines=true] 移除檔案結尾多餘空行
 * @param {string} [opts.eol] 換行字元（預設自動保留原檔換行）
 * @returns {{ text: string, changed: boolean, stats: { trimmedLines: number, addedFinalNewline: boolean, trimmedFinalNewlines: boolean } }}
 */
export function cleanupText(text, opts = {}) {
  const {
    trimTrailingWhitespace = true,
    insertFinalNewline = true,
    trimFinalNewlines = true,
    eol,
  } = opts;

  const src = String(text ?? '');
  if (!src) {
    return {
      text: src,
      changed: false,
      stats: { trimmedLines: 0, addedFinalNewline: false, trimmedFinalNewlines: false },
    };
  }

  const lineEnding = eol || (src.includes('\r\n') ? '\r\n' : '\n');
  const lines = src.split(/\r\n|\n/);
  let trimmedLines = 0;

  if (trimTrailingWhitespace) {
    for (let i = 0; i < lines.length; i++) {
      const next = lines[i].replace(/[ \t]+$/, '');
      if (next !== lines[i]) {
        lines[i] = next;
        trimmedLines++;
      }
    }
  }

  let out = lines.join(lineEnding);
  let trimmedFinal = false;
  let addedFinal = false;

  if (trimFinalNewlines) {
    const collapsed = out.replace(/(?:\r\n|\n)+$/, (m) => (m.length > lineEnding.length ? lineEnding : m));
    if (collapsed !== out) {
      out = collapsed;
      trimmedFinal = true;
    }
  }

  if (insertFinalNewline && out.length > 0 && !out.endsWith('\n')) {
    out += lineEnding;
    addedFinal = true;
  }

  return {
    text: out,
    changed: out !== src,
    stats: { trimmedLines, addedFinalNewline: addedFinal, trimmedFinalNewlines: trimmedFinal },
  };
}
