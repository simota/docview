// Filesystem calls for whole-tree scans (file tree, search, backlinks, link
// check), which issue one stat/readdir/read per entry.
//
// An async fs call costs a libuv threadpool round trip (queue, wake a worker,
// wake the loop) that is often 10x the syscall itself when metadata and data
// are in the OS cache — measured ~25 µs vs ~2 µs per stat (bench/README.md).
// So scans run the synchronous calls, but:
//   - in time slices: after SLICE_MS of sync work the caller yields to the
//     event loop (setImmediate). Another request's async steps then wait at
//     most a slice each instead of a whole scan (with 1 ms slices a small
//     /api/file during a full scan took ~11 ms vs ~69 ms with 8 ms slices,
//     at the same scan throughput);
//   - only while they are fast: when calls are consistently slow (moving
//     average above SLOW_AVG_MS, e.g. a network mount or cold disk) or two
//     calls take longer than STALL_MS within STALL_WINDOW_MS, every scan
//     switches back to async calls for ASYNC_BACKOFF_MS, so a slow
//     filesystem cannot keep stalling the server. Isolated pauses (GC,
//     preemption) of a few ms barely move the average.
// Results and errors are identical to the fs/promises calls they replace.
import { statSync, readdirSync, readFileSync } from 'node:fs';
import { stat as statAsync, readdir as readdirAsync, readFile as readFileAsync } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';

export const SLICE_MS = 1;
export const ASYNC_BACKOFF_MS = 60_000;
export const SLOW_AVG_MS = 1;
const AVG_WEIGHT = 1 / 128;
export const STALL_MS = 100;
export const STALL_WINDOW_MS = 60_000;
// Reads are expected to take this long per byte (100 MB/s) on top.
const READ_MS_PER_BYTE = 1 / 100_000;

let sliceStart = -Infinity;
let asyncUntil = 0;
let avgMs = 0;
let lastStall = -Infinity;

function switchToAsync(now, why) {
  asyncUntil = now + ASYNC_BACKOFF_MS;
  avgMs = 0;
  lastStall = -Infinity;
  if (process.env.DOCVIEW_DEBUG_FS) process.stderr.write(`[adaptive-fs] using async fs calls for ${ASYNC_BACKOFF_MS / 1000}s: ${why}\n`);
}

function noteDuration(elapsed, result) {
  const bytes = result && typeof result.length === 'number' && !Array.isArray(result) ? result.length : 0;
  const ms = Math.max(0, elapsed - bytes * READ_MS_PER_BYTE);
  const now = performance.now();
  // One outlier moves the average by at most STALL_MS * AVG_WEIGHT (< 1 ms).
  avgMs += (Math.min(ms, STALL_MS) - avgMs) * AVG_WEIGHT;
  if (avgMs > SLOW_AVG_MS) { switchToAsync(now, `average call ${avgMs.toFixed(2)} ms`); return; }
  if (ms > STALL_MS) {
    if (now - lastStall < STALL_WINDOW_MS) switchToAsync(now, `calls took ${ms.toFixed(0)} ms`);
    else lastStall = now;
  }
}

const yieldToLoop = () => new Promise((resolve) => setImmediate(resolve));

async function run(syncFn, asyncFn, args) {
  const now = performance.now();
  if (now < asyncUntil) return asyncFn(...args);
  if (now - sliceStart >= SLICE_MS) {
    // Start a new slice after letting pending I/O and timers run. A caller
    // arriving after an idle gap starts its slice at once.
    if (now - sliceStart < SLICE_MS * 4) await yieldToLoop();
    sliceStart = performance.now();
  }
  const t0 = performance.now();
  let result;
  try {
    result = syncFn(...args);
    return result;
  } finally {
    noteDuration(performance.now() - t0, result);
  }
}

export const scanStat = (path, options) => run(statSync, statAsync, [path, options]);
export const scanReaddir = (path, options) => run(readdirSync, readdirAsync, [path, options]);
export const scanReadFile = (path, options) => run(readFileSync, readFileAsync, [path, options]);

/** Test hook: current mode and a way to reset it. */
export const _adaptiveFsState = {
  get asyncUntil() { return asyncUntil; },
  get avgMs() { return avgMs; },
  reset() { asyncUntil = 0; sliceStart = -Infinity; avgMs = 0; lastStall = -Infinity; },
  noteDuration,
  forceAsync(ms) { asyncUntil = performance.now() + ms; },
};
