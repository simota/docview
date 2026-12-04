// decodeTextBuffer must return exactly what the original detector-first
// algorithm returned; its pure-ASCII fast path is only an optimisation.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import jschardet from 'jschardet';
import { decodeTextBuffer, detectEncoding, hasUtf8Bom } from '../lib/text-decode.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

// Same label mapping as lib/text-decode.mjs, applied to a raw jschardet call.
const ENCODING_MAP = {
  'utf-8': 'utf-8', 'ascii': 'utf-8', 'utf8': 'utf-8', 'shift_jis': 'shift_jis', 'shiftjis': 'shift_jis',
  'shift-jis': 'shift_jis', 'windows-31j': 'shift_jis', 'cp932': 'shift_jis', 'euc-jp': 'euc-jp', 'eucjp': 'euc-jp',
  'iso-2022-jp': 'iso-2022-jp', 'euc-kr': 'euc-kr', 'big5': 'big5', 'gb2312': 'gbk', 'gb18030': 'gb18030',
  'gbk': 'gbk', 'windows-1252': 'windows-1252', 'iso-8859-1': 'windows-1252', 'iso-8859-2': 'iso-8859-2',
  'ibm866': 'ibm866', 'koi8-r': 'koi8-r',
};

/** The pre-fast-path implementation: BOM checks, then always the detector. */
function referenceEncoding(buf) {
  if (hasUtf8Bom(buf)) return 'utf-8';
  if (buf[0] === 0xFF && buf[1] === 0xFE) return 'utf-16le';
  if (buf[0] === 0xFE && buf[1] === 0xFF) return 'utf-16be';
  const detected = jschardet.detect(buf);
  if (!detected || !detected.encoding) return 'utf-8';
  const key = detected.encoding.toLowerCase().replace(/[_\s]/g, (m) => (m === '_' ? '_' : '-'));
  return ENCODING_MAP[key] || 'utf-8';
}

function referenceDecode(buf) {
  const encoding = referenceEncoding(buf);
  if (encoding === 'utf-8') return buf.toString('utf-8', hasUtf8Bom(buf) ? 3 : 0);
  return new TextDecoder(encoding).decode(buf);
}

function assertSame(buf, label) {
  assert.equal(detectEncoding(buf), referenceEncoding(buf), label);
  assert.equal(decodeTextBuffer(buf), referenceDecode(buf), label);
}

test('decodeTextBuffer matches the detector for crafted edge cases', () => {
  const cases = {
    empty: Buffer.alloc(0),
    ascii: Buffer.from('# Title\n\nplain text with tabs\tand CRLF\r\n'),
    asciiControls: Buffer.from('a\x00b\x07c\x7f\x0b\x0c'),
    nullsUtf16Pattern: Buffer.from('a\x00b\x00c\x00d\x00e\x00f\x00g\x00h\x00'.repeat(20)),
    metaShiftJis: Buffer.from('<html><head><meta charset="shift_jis"></head><body>hello \\ ~</body></html>'),
    metaIso2022jp: Buffer.from('<meta http-equiv="Content-Type" content="text/html; charset=iso-2022-jp">x'),
    metaEucKr: Buffer.from('<?xml version="1.0" encoding="euc-kr"?><a>b</a>'),
    metaUtf16: Buffer.from('<meta charset="utf-16"><p>x</p>'),
    iso2022jpEscapes: Buffer.from([0x1B, 0x24, 0x42, 0x46, 0x7C, 0x4B, 0x5C, 0x1B, 0x28, 0x42, 0x0A]),
    shiftOut: Buffer.from('a\x0eb\x0fc'),
    hz: Buffer.from('~{<:Ky2;S{#,NpJ)l6HK!#~}'),
    utf7: Buffer.from('Hi Mom -+Jjo--!'),
    utf8Bom: Buffer.from('﻿# BOM title\n'),
    utf8Japanese: Buffer.from('# 日本語ドキュメント\n本文です。\n'),
    utf16leBom: Buffer.from([0xFF, 0xFE, 0x41, 0x00, 0x42, 0x00]),
    utf16beBom: Buffer.from([0xFE, 0xFF, 0x00, 0x41, 0x00, 0x42]),
    shiftJisBytes: Buffer.from([0x82, 0xA0, 0x82, 0xA2, 0x82, 0xA4, 0x0A, 0x93, 0xFA, 0x96, 0x7B]),
    eucJpBytes: Buffer.from([0xA4, 0xA2, 0xA4, 0xA4, 0xA4, 0xA6, 0x0A, 0xC6, 0xFC, 0xCB, 0xDC]),
    latin1Bytes: Buffer.from([0x63, 0x61, 0x66, 0xE9, 0x20, 0x6E, 0x61, 0xEF, 0x76, 0x65]),
    pdfMagic: Buffer.from('%PDF-1.4\n1 0 obj\n'),
  };
  for (const [label, buf] of Object.entries(cases)) assertSame(buf, label);
});

test('decodeTextBuffer matches the detector for random ASCII and near-ASCII input', () => {
  let seed = 12345;
  const rand = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed; };
  for (let i = 0; i < 400; i++) {
    const len = rand() % 600;
    const buf = Buffer.alloc(len);
    // Mostly printable ASCII, sometimes any 7-bit byte, rarely a high byte.
    for (let j = 0; j < len; j++) {
      const r = rand() % 100;
      buf[j] = r < 85 ? 0x20 + (rand() % 95) : r < 99 ? rand() % 128 : 0x80 + (rand() % 128);
    }
    assertSame(buf, `random #${i}`);
  }
});

test('decodeTextBuffer matches the detector for every text file in the repo docs', () => {
  const dirs = ['sample-docs', 'docs', 'tests'].map((d) => join(ROOT, d));
  let checked = 0;
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) { walk(full); continue; }
      if (!entry.isFile() || statSync(full).size > 2 * 1024 * 1024) continue;
      assertSame(readFileSync(full), full);
      checked++;
    }
  };
  for (const dir of dirs) { try { walk(dir); } catch (err) { if (err.code !== 'ENOENT') throw err; } }
  assert.ok(checked > 0);
});

test('UTF-8 fast path matches the detector at its boundaries', () => {
  const jp = Buffer.from('日本語');
  const pad = (n, ch = 'a') => Buffer.alloc(n, ch);
  const cases = {
    // Multi-byte sequence near the detector's 200 000-byte window edge.
    mbEndsAtWindow: Buffer.concat([pad(200_000 - 3), jp.subarray(0, 3), pad(10)]),
    mbStraddlesWindow: Buffer.concat([pad(200_000 - 2), jp.subarray(0, 3), pad(10)]),
    mbAfterWindow: Buffer.concat([pad(200_010), jp]),
    mbAfterWindowWithLatinMeta: Buffer.concat([Buffer.from('<meta charset="iso-8859-1">'), pad(200_010), jp]),
    mbWithLatinMeta: Buffer.from('<meta charset="iso-8859-1"><p>日本語</p>'),
    mbWithSjisMeta: Buffer.from('<meta charset="shift_jis"><p>日本語</p>'),
    mbWithNul: Buffer.from('a\x00b日本語'),
    mbWithNulPast4k: Buffer.concat([Buffer.from('日本語'), pad(5000), Buffer.from([0])]),
    mbWithEsc: Buffer.from('\x1b[31m赤\x1b[0m'),
    mbWithHzOpen: Buffer.from('~{<:Ky2;S{#,NpJ)l6HK!#~} 日本語'),
    mbWithTilde: Buffer.from('~ 日本語 ~}'),
    mbWithPlus: Buffer.from('a+b 日本語 +AGEAYgBj-'),
    singleAccent: Buffer.from('café'),
    oneJpChar: Buffer.from('あ'),
    emoji: Buffer.from('😀 ok'),
    truncatedTail: Buffer.concat([Buffer.from('日本'), jp.subarray(0, 2)]),
    bmpMagic: Buffer.from('BM 日本語'),
    pdfMagicUtf8: Buffer.from('%PDF-1.4 日本語'),
  };
  for (const [label, buf] of Object.entries(cases)) assertSame(buf, label);
});

test('UTF-8 fast path matches the detector for random mixed UTF-8 input', () => {
  let seed = 987;
  const rand = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed; };
  const pieces = ['a', ' ', '\n', 'é', 'ß', 'あ', '漢', '한', 'Ж', '😀', '~', '+', '{', '<meta charset="latin1">', '\t'];
  for (let i = 0; i < 400; i++) {
    const n = rand() % 300;
    let s = '';
    for (let j = 0; j < n; j++) s += pieces[rand() % pieces.length];
    assertSame(Buffer.from(s), `utf8 random #${i}`);
  }
});
