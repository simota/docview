// Text decoding helpers: encoding detection (jschardet) and buffer → string.
import { isAscii, isUtf8 } from 'node:buffer';
import jschardet from 'jschardet';

const ENCODING_MAP = {
  'utf-8': 'utf-8',
  'ascii': 'utf-8',
  'utf8': 'utf-8',
  'shift_jis': 'shift_jis',
  'shiftjis': 'shift_jis',
  'shift-jis': 'shift_jis',
  'windows-31j': 'shift_jis',
  'cp932': 'shift_jis',
  'euc-jp': 'euc-jp',
  'eucjp': 'euc-jp',
  'iso-2022-jp': 'iso-2022-jp',
  'euc-kr': 'euc-kr',
  'big5': 'big5',
  'gb2312': 'gbk',
  'gb18030': 'gb18030',
  'gbk': 'gbk',
  'windows-1252': 'windows-1252',
  'iso-8859-1': 'windows-1252',
  'iso-8859-2': 'iso-8859-2',
  'ibm866': 'ibm866',
  'koi8-r': 'koi8-r',
};

export function hasUtf8Bom(buf) {
  return buf[0] === 0xEF && buf[1] === 0xBB && buf[2] === 0xBF;
}

/**
 * Detect encoding from a buffer and return a TextDecoder-compatible label.
 */
export function detectEncoding(buf) {
  // BOM detection
  if (hasUtf8Bom(buf)) return 'utf-8';
  if (buf[0] === 0xFF && buf[1] === 0xFE) return 'utf-16le';
  if (buf[0] === 0xFE && buf[1] === 0xFF) return 'utf-16be';

  if (isCertainlyUtf8ForDetector(buf)) return 'utf-8';
  const detected = jschardet.detect(buf);
  if (!detected || !detected.encoding) return 'utf-8';
  const key = detected.encoding.toLowerCase().replace(/\s/g, '-');
  return ENCODING_MAP[key] || 'utf-8';
}

// jschardet.detect() examines only the first DEFAULT_MAX_BYTES (200 000) bytes.
const DETECTOR_WINDOW = 200_000;

/**
 * Bytes to read from the start of a file before calling detectEncoding when
 * the file is streamed rather than read whole: the detector's own window, so
 * a streamed read picks the same encoding as decodeTextBuffer on the whole
 * file (a smaller sample misreads e.g. Shift_JIS after an ASCII preamble).
 */
export const ENCODING_SAMPLE_BYTES = DETECTOR_WINDOW;
// Its UTF-16/32 null-pattern stage samples only the first 4 KiB.
const DETECTOR_UTF1632_SAMPLE = 4096;

/**
 * True when jschardet (4.x, pinned in npm-shrinkwrap.json) is guaranteed to
 * answer "utf-8" for this buffer, so the expensive call can be skipped. Its
 * pipeline returns the UTF-8 structural verdict at stage 1d for any window
 * that is valid UTF-8 with at least one complete multi-byte sequence; the
 * only stages ahead of it that could answer differently are:
 *   - BOM detection: handled by the caller before this check;
 *   - UTF-16/32 null-byte patterns: need a 0x00 byte in the first 4 KiB;
 *   - ISO-2022 (needs ESC) and HZ (needs "~{"); UTF-7 needs an all-7-bit window;
 *   - magic/binary detection: yields encoding null, which maps to utf-8 anyway;
 *   - markup charset declarations: overridden by valid multi-byte UTF-8.
 * The language fill that dominates its cost never changes the encoding.
 * tests/text-decode.test.mjs compares this against jschardet directly.
 */
function isCertainlyUtf8ForDetector(buf) {
  if (!isUtf8(buf)) return false;
  // A complete multi-byte sequence inside the window: valid UTF-8 means the
  // first non-ASCII byte is a lead byte, and its sequence (<= 4 bytes) fits
  // when it starts before window - 4. Shorter buffers are the whole window.
  const head = buf.length <= DETECTOR_WINDOW ? buf : buf.subarray(0, DETECTOR_WINDOW - 4);
  if (isAscii(head)) return false;
  if (buf.subarray(0, DETECTOR_UTF1632_SAMPLE).indexOf(0x00) !== -1) return false;
  const win = buf.subarray(0, DETECTOR_WINDOW);
  if (win.indexOf(0x1B) !== -1) return false;
  if (win.indexOf('~{') !== -1) return false;
  return true;
}

/**
 * True when every decoder `detectEncoding` can select yields the same text
 * as UTF-8 for this buffer, so running the (slow) detector is pointless.
 *
 * All possible labels (every ENCODING_MAP value, the utf-8 fallback, and the
 * utf-16 labels which need a non-ASCII BOM) map bytes 0x00–0x7F to the same
 * code points — except ISO-2022-JP, which treats ESC (0x1B), SO (0x0E) and
 * SI (0x0F) as shift sequences. A pure-ASCII buffer without those three bytes
 * therefore decodes identically whatever the detector would have returned.
 */
function decodesAsPlainAscii(buf) {
  return isAscii(buf)
    && buf.indexOf(0x1B) === -1
    && buf.indexOf(0x0E) === -1
    && buf.indexOf(0x0F) === -1;
}

/**
 * Decode a file buffer to a string, auto-detecting its encoding. A UTF-8 BOM
 * is dropped like TextDecoder does for the other encodings: kept, it defeats
 * `^` anchors on line 1 in search and leaks into the first CSV header.
 */
export function decodeTextBuffer(buf) {
  if (decodesAsPlainAscii(buf)) return buf.toString('utf-8');
  const encoding = detectEncoding(buf);
  if (encoding === 'utf-8') return buf.toString('utf-8', hasUtf8Bom(buf) ? 3 : 0);
  return new TextDecoder(encoding).decode(buf);
}
