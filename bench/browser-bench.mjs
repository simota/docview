#!/usr/bin/env node
// User-facing flow in a real browser (Playwright Chromium, headless):
//   1. load the app with #file=<note> on a fresh page: time until the note is
//      rendered, the file tree is populated, and the Backlinks panel is filled;
//   2. click a backlink to open another note: time until its backlinks show;
//   3. full-text search: type a query in the search modal, time until results.
// Requires a built dist/ (npm run build).
//
//   node bench/browser-bench.mjs <corpusDir> [--runs N] [--server path] [--port P]
import { spawn } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const corpus = args[0];
const opt = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d; };
const RUNS = Number(opt('--runs', 5));
const PORT = Number(opt('--port', 4331));
const SERVER = opt('--server', join(here, '..', 'server.mjs'));
const base = `http://localhost:${PORT}`;
const d = join(corpus, 'projects/group-0/topic-0');
const note = `projects/group-0/topic-0/${readdirSync(d).filter((n) => n.endsWith('.md')).sort()[0]}`;

const child = spawn(process.execPath, [SERVER, corpus, '--port', String(PORT)], { stdio: ['ignore', 'ignore', 'inherit'] });
for (;;) { try { await fetch(`${base}/api/info`); break; } catch { await new Promise((r) => setTimeout(r, 20)); } }
await new Promise((r) => setTimeout(r, 1500)); // let the watcher's initial scan finish

// Use a preinstalled Chromium when the bundled one is missing (CHROMIUM_PATH).
const browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
const rows = [];
for (let run = 0; run < RUNS + 1; run++) {
  const ctx = await browser.newContext({ deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  const t0 = Date.now();
  await page.goto(`${base}/#file=${encodeURIComponent(note)}`);
  const marks = await page.evaluate(() => new Promise((resolve) => {
    const m = {};
    const start = performance.timeOrigin;
    const check = () => {
      const now = performance.now();
      if (m.doc === undefined && document.querySelector('#viewer h1')) m.doc = now;
      if (m.tree === undefined && document.querySelector('#filetree .filetree-name')) m.tree = now;
      if (m.backlinks === undefined && document.querySelector('#backlinks-section .backlink-item')) m.backlinks = now;
      if (m.doc !== undefined && m.tree !== undefined && m.backlinks !== undefined) resolve(m);
      else requestAnimationFrame(check);
    };
    check();
  }));
  if (process.env.WATERFALL && run === RUNS) {
    const r = await page.evaluate(() => performance.getEntriesByType('resource').filter((e) => e.name.includes('/api/')).map((e) => [e.name.replace(location.origin, '').slice(0, 60), Math.round(e.startTime), Math.round(e.responseEnd)]));
    console.log(JSON.stringify(marks)); for (const x of r) console.log(x.join('\t'));
  }
  // Navigate via a backlink (a second note open in the same session): time
  // until the new note's Backlinks response has been received and rendered.
  const t1 = await page.evaluate(() => performance.now());
  const blResp = page.waitForResponse((r) => r.url().includes('/api/backlinks') && !r.url().includes(encodeURIComponent(note)), { timeout: 120000 });
  await page.click('#backlinks-section .backlink-item');
  await (await blResp).finished();
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => r())));
  const t2 = await page.evaluate(() => performance.now());
  // Full-text search (default mode): open the modal, type a rare query, time
  // from the last keystroke until results are shown (includes 300 ms debounce).
  await page.click('#btn-search');
  const input = page.locator('.search-input');
  await input.waitFor();
  await page.waitForFunction(() => document.activeElement?.classList.contains('search-input'));
  await page.keyboard.type('Note 4321 ', { delay: 40 });
  const typed = await page.evaluate(() => performance.now());
  await page.waitForFunction(() => document.querySelector('.search-context-line--hit') || document.querySelector('.search-results .search-empty, .search-empty'), null, { timeout: 120000 });
  const t4 = await page.evaluate(() => performance.now());
  await ctx.close();
  if (run === 0) continue; // first run warms server caches and the browser HTTP cache
  rows.push({ doc: marks.doc, tree: marks.tree, backlinks: marks.backlinks, nav2: t2 - t1, searchAfterTyping: t4 - typed, wall: Date.now() - t0 });
}
await browser.close();
child.kill();
const med = (k) => { const s = rows.map((r) => r[k]).sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; };
const mx = (k) => Math.max(...rows.map((r) => r[k]));
console.log(`corpus=${corpus} runs=${rows.length} (ms since navigation start; median / max)`);
for (const k of ['doc', 'tree', 'backlinks', 'nav2', 'searchAfterTyping']) console.log(`${k.padEnd(18)} ${med(k).toFixed(0).padStart(6)} / ${mx(k).toFixed(0)}`);
