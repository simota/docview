#!/usr/bin/env node
// End-to-end server benchmark: spawns server.mjs on a corpus and measures the
// HTTP requests the viewer issues during real use.
//
//   node bench/server-bench.mjs <corpusDir> [--runs N] [--port P] [--server path] [--json out.json]
//
// Scenarios (latency = full response body received by the client):
//   startup      process spawn -> first /api/tree body (cold: watcher scan running)
//   tree         GET /api/tree (warm)
//   open         GET /api/file (one note) + /api/backlinks + /api/links/check  (what opening a note costs)
//   backlinks    GET /api/backlinks for a note
//   search-*     GET /api/search  rare / common / miss / regex
//   links-folder GET /api/links/check?path=<top folder>
//   file-during-scan  GET /api/file issued 30 ms into a full-scan search
// Also samples server RSS and CPU time (from /proc) after the runs.
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const corpus = args[0];
const opt = (name, def) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : def; };
const RUNS = Number(opt('--runs', 7));
const PORT = Number(opt('--port', 4311));
const SERVER = opt('--server', join(here, '..', 'server.mjs'));
const OUT = opt('--json', null);
const ONLY = opt('--only', null);
const base = `http://127.0.0.1:${PORT}`;

function procStat(pid) {
  const s = readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1].split(' ');
  const tck = 100; // CLK_TCK
  const cpu = (Number(s[11]) + Number(s[12])) / tck; // utime+stime (s)
  const status = readFileSync(`/proc/${pid}/status`, 'utf8');
  const rss = Number(/VmRSS:\s+(\d+)/.exec(status)[1]) / 1024;
  const hwm = Number(/VmHWM:\s+(\d+)/.exec(status)[1]) / 1024;
  return { cpu, rss, hwm };
}

async function get(path) {
  const t0 = performance.now();
  const res = await fetch(base + path);
  const body = await res.arrayBuffer();
  const ms = performance.now() - t0;
  if (!res.ok) throw new Error(`${path} -> ${res.status}`);
  return { ms, bytes: body.byteLength, body };
}

function stats(xs) {
  const s = [...xs].sort((a, b) => a - b);
  const q = (p) => s[Math.min(s.length - 1, Math.floor(p * (s.length - 1) + 0.5))];
  return { n: s.length, min: s[0], median: q(0.5), p90: q(0.9), max: s[s.length - 1] };
}

// Pick a deterministic "typical" note: the first note in the first topic folder.
function firstNote(dir) {
  const d = join(dir, 'projects/group-0/topic-0');
  const f = readdirSync(d).filter((n) => n.endsWith('.md')).sort()[0];
  return `projects/group-0/topic-0/${f}`;
}

const note = firstNote(corpus);
const child = spawn(process.execPath, [SERVER, corpus, '--port', String(PORT)], { stdio: ['ignore', 'ignore', 'inherit'] });
const tSpawn = performance.now();
let startupMs;
for (;;) {
  try { await get('/api/tree'); startupMs = performance.now() - tSpawn; break; } catch { await new Promise((r) => setTimeout(r, 5)); }
}

const results = { corpus, note, startupMs };
const scenarios = {
  tree: () => get('/api/tree'),
  open: async () => {
    const t0 = performance.now();
    await Promise.all([
      get(`/api/file?path=${encodeURIComponent(note)}`),
      get(`/api/backlinks?path=${encodeURIComponent(note)}`),
      get(`/api/links/check?path=${encodeURIComponent(note)}`),
    ]);
    return { ms: performance.now() - t0 };
  },
  backlinks: () => get(`/api/backlinks?path=${encodeURIComponent(note)}`),
  'search-rare': () => get(`/api/search?q=${encodeURIComponent('Note 1234 ')}`),
  'search-common': () => get(`/api/search?q=${encodeURIComponent('latency')}`),
  'search-miss': () => get(`/api/search?q=${encodeURIComponent('zzqqxx-not-present')}`),
  'search-regex': () => get(`/api/search?q=${encodeURIComponent('Note 12[0-9]{2} ')}&regex=1`),
  'links-folder': () => get(`/api/links/check?path=projects`),
  // Constraint metric: a small request issued while a full scan (search miss)
  // is running — measures how long a scan holds up other clients.
  'file-during-scan': async () => {
    const scan = get(`/api/search?q=${encodeURIComponent('zzqqxx-' + Math.random())}`);
    await new Promise((r) => setTimeout(r, 30));
    const r = await get(`/api/file?path=${encodeURIComponent(note)}`);
    await scan;
    return r;
  },
};

// Let chokidar's initial scan finish so steady-state numbers are not mixed
// with it (startupMs above captures the cold path).
await new Promise((r) => setTimeout(r, 1500));
const before = procStat(child.pid);
results.afterStartup = before;
for (const [name, fn] of Object.entries(scenarios)) {
  if (ONLY && !ONLY.split(',').includes(name)) continue;
  // The first call is reported separately: for 'open' and 'search-rare' it
  // runs with cold derived-data caches (they run first among their kind).
  const tFirst = performance.now();
  await fn();
  const firstMs = performance.now() - tFirst;
  const c0 = procStat(child.pid).cpu;
  const ms = [];
  let bytes;
  let body;
  for (let i = 0; i < RUNS; i++) { const r = await fn(); ms.push(r.ms); bytes = r.bytes; body = r.body; }
  const cpu = (procStat(child.pid).cpu - c0) / RUNS * 1000;
  results[name] = { ...stats(ms), firstMs, cpuMsPerReq: cpu, bytes };
  if (body && name !== 'tree') {
    try { const j = JSON.parse(Buffer.from(body).toString()); results[name].items = Array.isArray(j) ? j.length : (j.broken?.length ?? undefined); } catch {}
  }
}
results.end = procStat(child.pid);
child.kill();
const fmt = (x) => (typeof x === 'number' ? x.toFixed(1) : x);
console.log(`corpus=${corpus} runs=${RUNS} startup(first tree)=${fmt(startupMs)}ms rss(after startup)=${fmt(before.rss)}MB hwm=${fmt(results.end.hwm)}MB`);
for (const [k, v] of Object.entries(results)) {
  if (v && typeof v === 'object' && 'median' in v) {
    console.log(`${k.padEnd(16)} first=${fmt(v.firstMs).padStart(7)} median=${fmt(v.median)} min=${fmt(v.min)} p90=${fmt(v.p90)} max=${fmt(v.max)} ms  cpu/req=${fmt(v.cpuMsPerReq)}ms bytes=${v.bytes ?? ''} items=${v.items ?? ''}`);
  }
}
if (OUT) writeFileSync(OUT, JSON.stringify(results, null, 2));
