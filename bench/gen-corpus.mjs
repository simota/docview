#!/usr/bin/env node
// Deterministic corpus generator for DocView benchmarks.
// Simulates a Markdown knowledge base / docs repo: nested folders, notes with
// headings, prose, code blocks, tables, wiki links and relative links, plus
// some JSON/YAML/CSV/log files and small images.
//
//   node bench/gen-corpus.mjs <outDir> [notes=10000] [seed=1]
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join, relative, dirname } from 'node:path';

const out = process.argv[2];
const N = Number(process.argv[3] || 10000);
let seed = Number(process.argv[4] || 1) >>> 0;
if (!out) { console.error('usage: gen-corpus.mjs <outDir> [notes] [seed]'); process.exit(1); }

function rnd() { // mulberry32
  seed = (seed + 0x6D2B79F5) >>> 0;
  let t = seed;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const pick = (a) => a[Math.floor(rnd() * a.length)];
const WORDS = ('lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod tempor incididunt ut labore et dolore magna aliqua '
  + 'server client request response cache index query latency throughput deploy config module render parse token stream buffer '
  + 'ドキュメント 設計 実装 検証 性能 データ 処理 画面 利用者 仕様 変更 確認').split(' ');
const sentence = (n) => Array.from({ length: n }, () => pick(WORDS)).join(' ');

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

// Folder layout: ~sqrt-ish fan-out, 3 levels.
const top = ['projects', 'areas', 'resources', 'archive', 'journal', 'specs', 'meetings', 'guides'];
const dirs = [];
for (const t of top) {
  for (let i = 0; i < 6; i++) {
    for (let j = 0; j < 5; j++) dirs.push(`${t}/group-${i}/topic-${j}`);
  }
}
const notes = [];
for (let i = 0; i < N; i++) notes.push(`${pick(dirs)}/note-${String(i).padStart(5, '0')}.md`);

for (const d of dirs) mkdirSync(join(out, d), { recursive: true });

for (let i = 0; i < N; i++) {
  const p = notes[i];
  const parts = [`---\ntitle: Note ${i}\ntags: [${pick(WORDS)}, ${pick(WORDS)}]\n---\n`, `# Note ${i} ${sentence(3)}\n`];
  const sections = 2 + Math.floor(rnd() * 5);
  for (let s = 0; s < sections; s++) {
    parts.push(`\n## Section ${s} ${sentence(2)}\n`);
    const paras = 1 + Math.floor(rnd() * 3);
    for (let k = 0; k < paras; k++) {
      let para = sentence(20 + Math.floor(rnd() * 60));
      if (rnd() < 0.5) para += ` [[note-${String(Math.floor(rnd() * N)).padStart(5, '0')}]]`;
      if (rnd() < 0.4) {
        const t = notes[Math.floor(rnd() * N)];
        para += ` [see](${relative(dirname(p), t).replace(/\\/g, '/')})`;
      }
      if (rnd() < 0.05) para += ` [missing](./does-not-exist-${i}.md)`;
      parts.push(`\n${para}\n`);
    }
    if (rnd() < 0.3) parts.push('\n```js\nfunction f(x) {\n  return x * 2; // ' + sentence(4) + '\n}\n```\n');
    if (rnd() < 0.15) parts.push('\n| a | b | c |\n|---|---|---|\n| 1 | 2 | 3 |\n| ' + sentence(1) + ' | x | y |\n');
    if (rnd() < 0.1) parts.push('\n- [ ] task ' + sentence(3) + '\n- [x] done ' + sentence(3) + '\n');
  }
  writeFileSync(join(out, p), parts.join(''));
}

// Some data / config / log files and tiny images.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
for (let i = 0; i < Math.ceil(N / 20); i++) {
  const d = pick(dirs);
  writeFileSync(join(out, d, `data-${i}.json`), JSON.stringify({ id: i, name: sentence(2), items: Array.from({ length: 10 }, (_, k) => ({ k, v: sentence(3) })) }, null, 2));
  writeFileSync(join(out, d, `conf-${i}.yaml`), `name: ${sentence(2)}\nport: ${3000 + i}\nlist:\n  - a\n  - b\n`);
  writeFileSync(join(out, d, `img-${i}.png`), PNG);
}
for (let i = 0; i < Math.ceil(N / 200); i++) {
  const d = pick(dirs);
  writeFileSync(join(out, d, `table-${i}.csv`), 'a,b,c\n' + Array.from({ length: 200 }, (_, k) => `${k},${sentence(1)},${sentence(2)}`).join('\n'));
}
// Ignored noise that a real repo has (should be pruned everywhere).
mkdirSync(join(out, 'node_modules/pkg'), { recursive: true });
for (let i = 0; i < 200; i++) writeFileSync(join(out, 'node_modules/pkg', `f${i}.md`), sentence(50));
writeFileSync(join(out, 'README.md'), '# Corpus\n\n' + sentence(40) + '\n\n[[note-00001]]\n');
console.log(`generated ${N} notes in ${out}`);
