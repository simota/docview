// Rules shared between the server, the CLI and the viewer (lib/*.mjs and the
// src modules built on them). Expected values are written out by hand so they
// check the contract, not the implementation.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { detectFileType, isTextPath, mediaKind } from '../src/file-types.ts';
import { parseLineSpec } from '../src/locator.ts';
import { wikiLinkHref } from '../lib/wiki-link.mjs';
import { maskSecrets, isLikelySecretKey } from '../lib/secret-mask.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

test('detectFileType picks the viewer by extension, case-insensitively', () => {
  const cases = {
    'docs/a.md': 'markdown', 'notes.TXT': 'markdown', 'page.htm': 'html', 'flow.mmd': 'mermaid',
    'c.yml': 'data', 'd.tsv': 'csv', 'e.ndjson': 'jsonl', '.env': 'config', 'app.log': 'log',
    'jobs.cron': 'cron', 'crontab': 'cron', 'etc/cron.d/backup': 'cron',
    'p.JPG': 'image', 'v.mov': 'video', 'deck.key': 'office', 'r.pdf': 'pdf',
    'Makefile': 'unknown', 'clip.mkv': 'unknown',
  };
  for (const [path, type] of Object.entries(cases)) assert.equal(detectFileType(path), type, path);
});

test('the extension wins over the cron.d/ location', () => {
  // Before the shared table, any file under cron.d/ rendered as a crontab.
  assert.equal(detectFileType('cron.d/diagram.png'), 'image');
  assert.equal(detectFileType('cron.d/readme.md'), 'markdown');
});

test('isTextPath and mediaKind follow the binary types', () => {
  assert.equal(isTextPath('a.md'), true);
  assert.equal(isTextPath('Makefile'), true);
  for (const p of ['a.png', 'b.webm', 'c.pdf', 'd.xlsx']) assert.equal(isTextPath(p), false, p);
  assert.equal(mediaKind('x/y.SVG'), 'image');
  assert.equal(mediaKind('y.m4v'), 'video');
  assert.equal(mediaKind('z.pdf'), null);
});

test('CLI --help lists every supported extension', () => {
  const help = execFileSync(process.execPath, [join(ROOT, 'bin/mdv.mjs'), '--help'], { encoding: 'utf8' });
  const listed = new Set(help.slice(help.indexOf('Supported formats:'), help.indexOf('Examples:')).split(/\s+/));
  for (const ext of ['.md', '.txt', '.htm', '.mermaid', '.ndjson', '.properties', '.log', '.crontab', 'crontab',
    '.ico', '.ogv', '.pdf', '.numbers', '.key']) {
    assert.ok(listed.has(ext), ext);
  }
});

test('parseLineSpec accepts N and N-M and rejects everything else', () => {
  assert.deepEqual(parseLineSpec('42'), { line: 42, lineEnd: null });
  assert.deepEqual(parseLineSpec('10-12'), { line: 10, lineEnd: 12 });
  assert.deepEqual(parseLineSpec('12-10'), { line: 10, lineEnd: 12 });
  for (const bad of [null, '', '0', '3-0', '-3', '1.5', 'x', '1-999999999999999999']) {
    assert.deepEqual(parseLineSpec(bad), { line: null, lineEnd: null }, String(bad));
  }
});

test('wikiLinkHref adds .md only to extension-less local targets', () => {
  assert.equal(wikiLinkHref('Note'), 'Note.md');
  assert.equal(wikiLinkHref('sub/Note#Heading'), 'sub/Note.md#Heading');
  assert.equal(wikiLinkHref('Note?x=1'), 'Note.md?x=1');
  assert.equal(wikiLinkHref('data.csv'), 'data.csv');
  assert.equal(wikiLinkHref('v1.2/Note'), 'v1.2/Note.md');
  assert.equal(wikiLinkHref('https://example.com/page'), 'https://example.com/page');
  assert.equal(wikiLinkHref('#local'), '#local');
});

test('maskSecrets redacts secret assignments and token-like values', () => {
  assert.equal(maskSecrets('password=hunter2 user=bob'), 'password=[REDACTED] user=bob');
  assert.equal(maskSecrets('"apiKey": "a b c"'), '"apiKey": "[REDACTED]"');
  assert.equal(maskSecrets('Authorization: Bearer abcdefgh123'), 'Authorization: [REDACTED]');
  assert.equal(maskSecrets('plain words only'), 'plain words only');
  assert.equal(isLikelySecretKey('clientSecret'), true);
  assert.equal(isLikelySecretKey('description'), false);
});
