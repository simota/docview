import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { stat, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { scanStat, scanReaddir, scanReadFile, _adaptiveFsState, SLOW_AVG_MS, STALL_MS } from '../lib/adaptive-fs.mjs';

const dir = mkdtempSync(join(tmpdir(), 'docview-afs-'));
mkdirSync(join(dir, 'sub'));
writeFileSync(join(dir, 'a.md'), '# A\n日本語\n');
writeFileSync(join(dir, 'sub', 'b.txt'), 'b');
test.after(() => rmSync(dir, { recursive: true, force: true }));

async function sameAsPromises() {
  assert.deepEqual(await scanStat(join(dir, 'a.md'), { bigint: true }), await stat(join(dir, 'a.md'), { bigint: true }));
  assert.deepEqual(await scanReaddir(dir, { withFileTypes: true }), await readdir(dir, { withFileTypes: true }));
  assert.deepEqual(await scanReadFile(join(dir, 'a.md')), await readFile(join(dir, 'a.md')));
  await assert.rejects(scanStat(join(dir, 'missing')), { code: 'ENOENT' });
  await assert.rejects(scanReadFile(join(dir, 'sub')), { code: 'EISDIR' });
}

test('scan calls return exactly what fs/promises returns (sync and async modes)', async () => {
  _adaptiveFsState.reset();
  await sameAsPromises();
  _adaptiveFsState.forceAsync(60_000);
  await sameAsPromises();
  _adaptiveFsState.reset();
});

test('consistently slow calls switch to async; isolated pauses do not', () => {
  _adaptiveFsState.reset();
  // Isolated long pauses (GC, preemption) every so often among fast calls.
  for (let i = 0; i < 2000; i++) _adaptiveFsState.noteDuration(i % 500 === 0 ? 40 : 0.01, undefined);
  assert.equal(_adaptiveFsState.asyncUntil, 0);
  // Large reads are allowed time proportional to their size.
  for (let i = 0; i < 200; i++) _adaptiveFsState.noteDuration(20, { length: 4_000_000 });
  assert.equal(_adaptiveFsState.asyncUntil, 0);
  // A filesystem where every call takes 2 ms (network mount).
  for (let i = 0; i < 400 && _adaptiveFsState.asyncUntil === 0; i++) _adaptiveFsState.noteDuration(SLOW_AVG_MS * 2, undefined);
  assert.ok(_adaptiveFsState.asyncUntil > 0);
  _adaptiveFsState.reset();
  // Two stalls within the window.
  _adaptiveFsState.noteDuration(STALL_MS * 2, undefined);
  assert.equal(_adaptiveFsState.asyncUntil, 0);
  _adaptiveFsState.noteDuration(STALL_MS * 2, undefined);
  assert.ok(_adaptiveFsState.asyncUntil > 0);
  _adaptiveFsState.reset();
});

test('long scans yield to the event loop between slices', async () => {
  _adaptiveFsState.reset();
  let timerRan = false;
  setTimeout(() => { timerRan = true; }, 0);
  const t0 = Date.now();
  while (!timerRan && Date.now() - t0 < 2000) await scanStat(join(dir, 'a.md'));
  assert.equal(timerRan, true);
});
