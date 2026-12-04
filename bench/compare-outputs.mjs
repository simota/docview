#!/usr/bin/env node
// Byte-for-byte comparison of API responses between two server.mjs builds on
// the same corpus (e.g. the original commit in a git worktree vs. the working
// tree), to check optimisations do not change results.
//
//   node bench/compare-outputs.mjs <corpusDir> <baselineServer.mjs> <candidateServer.mjs>
import { spawn } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';

const [corpus, baseServer, candServer] = process.argv.slice(2);
const notes = [];
for (const d of ['projects/group-0/topic-0', 'areas/group-3/topic-2', 'journal/group-5/topic-4']) {
  try { notes.push(...readdirSync(join(corpus, d)).filter((n) => n.endsWith('.md')).sort().slice(0, 3).map((n) => `${d}/${n}`)); } catch {}
}
const qs = ['Note 1234 ', 'latency', 'zzqq-none', 'ドキュメント 設計', 'NOTE 7', '[[note-00042]]', 'x * 2', 'tags: [ut'];
const paths = ['/api/tree'];
for (const q of qs) {
  paths.push(`/api/search?q=${encodeURIComponent(q)}`, `/api/search?q=${encodeURIComponent(q)}&secretSafe=1&context=0`);
}
for (const r of ['Note 12[0-9]{2} ', '^## Section 3', 'データ$', 'buffer\\s+利用者']) paths.push(`/api/search?q=${encodeURIComponent(r)}&regex=1`);
for (const n of notes) {
  paths.push(`/api/backlinks?path=${encodeURIComponent(n)}`, `/api/links/check?path=${encodeURIComponent(n)}`, `/api/file?path=${encodeURIComponent(n)}`);
}
paths.push('/api/backlinks?path=README.md', '/api/links/check?path=projects', '/api/links/check?path=', '/api/links/check?path=journal/group-1');

async function run(server, port) {
  const child = spawn(process.execPath, [server, corpus, '--port', String(port)], { stdio: 'ignore' });
  for (;;) { try { await fetch(`http://127.0.0.1:${port}/api/info`); break; } catch { await new Promise((r) => setTimeout(r, 20)); } }
  const out = new Map();
  for (const p of paths) {
    // Twice: the second request exercises warm caches.
    for (const pass of [1, 2]) {
      const res = await fetch(`http://127.0.0.1:${port}${p}`);
      out.set(`${pass} ${p}`, `${res.status} ${await res.text()}`);
    }
  }
  child.kill();
  return out;
}
const a = await run(baseServer, 4321);
const b = await run(candServer, 4322);
let diffs = 0;
for (const [k, v] of a) {
  if (b.get(k) !== v) { diffs++; console.log('DIFF', k, v.slice(0, 200), '\n   vs', (b.get(k) || '').slice(0, 200)); }
}
console.log(`${a.size} responses compared, ${diffs} differences`);
process.exit(diffs ? 1 : 0);
