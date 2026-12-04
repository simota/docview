# Large document trees (2k–30k notes) — performance record, 2026-12

## Wall

On a knowledge base of 10k+ Markdown notes, every flow that scans the tree
took seconds to tens of seconds, which made DocView unusable:

- **Opening a note**: the Backlinks panel took 9.4 s (10k) / 28.6 s (30k).
- **Full-text search**: 9.8 s / 27.6 s.
- While a scan was running, everything else on the page was waiting on it.

**Target:** at up to 30k notes on the reference machine (below), opening a
note and finishing a full-text search take **< 1 s** end to end in the browser.
That means the warm state, with the server already running. Results must be
exactly the same, including freshness after edits.

## Measurement conditions

- **Machine**: 4 vCPU / 16 GB Firecracker VM, Linux 6.18, Node v22.23.5, headless Chromium 1243, local ext4-like disk.
- **Corpora**: `bench/gen-corpus.mjs <dir> <n> 1`, with n = 2000, 10000 and 30000 notes. These hold about 1.17 files per note, about 3.4 KB per note, mixed Japanese and English text, and about 5 % broken links.
- **Server**: `bench/server-bench.mjs --runs 7`. The table reports median, p90 and max over 7 sequential runs, plus `first`, which is the first call after startup with a cold derived-data cache.
- **Browser**: `bench/browser-bench.mjs --runs 5`. Each run uses a fresh browser context, and the first run is discarded. The table reports median / max.
- **Before** is `fba00ae` (worktree, same corpus, same script). Runs were never executed in parallel with each other or with builds.

## Changes

| # | Change | Where |
|---|---|---|
| 1 | Skip jschardet for buffers it would classify as UTF-8 anyway. The check is exact: valid UTF-8, non-ASCII within the detector's 200 KB window, no NUL in the first 4 KB, and no ESC or `~{` in the window. Equivalence is tested against direct `jschardet.detect` calls, including random cases. | `lib/text-decode.mjs` |
| 2 | Ordered bounded-concurrency scans with `forEachOrdered`. Results come back in the original order, the scan stops early when it has enough, and errors are raised at their position. | `lib/concurrency.mjs`, `server.mjs` |
| 3 | Per-file derived-data cache: lowercased UTF-8 bytes for the search prefilter, plus backlink and link-check link lists. Each entry is keyed by `(dev, ino, size, mtimeNs, ctimeNs)` and re-validated with `stat` on every request. Files changed within the last 3 s are not cached (racy window). The budget is 256 MB, and when it is full the cache stops admitting instead of thrashing. | `lib/file-cache.mjs` |
| 4 | Scans use synchronous fs calls in 1 ms slices, yielding with `setImmediate` between slices. On slow filesystems (EWMA > 1 ms, or two calls > 100 ms within 60 s) they fall back to async calls for 60 s. | `lib/adaptive-fs.mjs` |
| 5 | Lazy tree walk with string path joins instead of `path.join` / `path.relative`. | `server.mjs` |
| 6 | The server stops a search when its client disconnects. The browser aborts a superseded search. | `server.mjs`, `src/search.ts` |
| 7 | Regex search sends files to the worker in batches (64 files / 2 M chars) instead of one round trip per file. The 1 s ReDoS timeout still applies per file. | `lib/server-regex.mjs`, `server.mjs` |
| 8 | Frontend: first render no longer waits for the tree. The Google Fonts CSS is no longer render-blocking. `codeSplitting` groups stop shared modules from being bundled into the 5 MB mermaid chunk, which had been loaded on every page. | `src/main.ts`, `index.html`, `vite.config.ts` |

## Results — server (ms, median (p90 / max))

### 30,000 notes

| Scenario | Before | After | After, first (cold) | Speedup | CPU / request |
|---|---|---|---|---|---|
| tree | 1340 (1360 / 1398) | 217 (218 / 224) | 224 | 6.2× | 1431 → 193 |
| open (file + backlinks + links) | 23867 (24464 / 25123) | 294 (301 / 382) | 1875 | 81× | 18561 → 326 |
| backlinks | 28586 (29148 / 29398) | 242 (285 / 318) | 227 | 118× | 30500 → 227 |
| search-rare | 27602 (28294 / 30499) | 366 (368 / 382) | 1486 | 75× | 31734 → 333 |
| search-common (≥100 hits) | 41.0 (44.6 / 56.7) | 5.9 (6.5 / 8.4) | 11.2 | 6.9× | 32.9 → 7.1 |
| search-miss | 22632 (23487 / 29041) | 270 (274 / 284) | 271 | 84× | 20093 → 250 |
| search-regex | 27576 (33039 / 33894) | 1382 (1415 / 1457) | 1470 | 20× | 27399 → 1519 |
| links-folder | 731 (769 / 776) | 249 (283 / 310) | 306 | 2.9× | 599 → 244 |
| file-during-scan | 2.7 (2.9 / 11.8) | 11.7 (12.0 / 12.3) | — | **0.23× (worse)** | — |

### 10,000 notes

| Scenario | Before | After | After, first | Speedup |
|---|---|---|---|---|
| tree | 454 (458 / 462) | 85 (95 / 102) | 77 | 5.3× |
| open | 9087 (9324 / 9368) | 115 (123 / 123) | 633 | 79× |
| backlinks | 9392 (9803 / 9977) | 76 (87 / 95) | 101 | 124× |
| search-rare | 9755 (9963 / 10468) | 118 (129 / 150) | 432 | 83× |
| search-miss | 8828 (8928 / 9010) | 91 (94 / 113) | 106 | 97× |
| search-regex | 10517 (10873 / 11969) | 511 (536 / 538) | 499 | 21× |
| links-folder | 598 (623 / 647) | 229 (234 / 241) | 224 | 2.6× |
| file-during-scan | 3.4 (4.8 / 5.3) | 11.3 (12.8 / 14.7) | — | 0.3× (worse) |

### 2,000 notes

| Scenario | Before | After | Speedup |
|---|---|---|---|
| tree | 107 | 19 | 5.6× |
| open | 1986 | 27 | 74× |
| backlinks | 1629 | 16 | 99× |
| search-rare | 1745 | 23 | 78× |
| search-regex | 2239 | 143 | 16× |
| file-during-scan | 3.3 | 2.7 | ≈ |

## Results — browser (ms from navigation, median / max)

| Corpus | Metric | Before | After |
|---|---|---|---|
| 2k | doc / backlinks / nav2 / search | 845 / 2572 / 1699 / 1882 | 432 / 432 / 130 / 295 |
| 10k | doc / backlinks / nav2 / search | 1227 / 10978 / 9783 / 10051 | 381 / 430 / 194 / 405 |
| 30k | doc | 2124 / 2231 | 454 / 604 |
| 30k | tree | 2035 / 2171 | 620 / 648 |
| 30k | backlinks panel | 24458 / 26132 | 722 / 758 |
| 30k | nav2 (click backlink) | 23637 / 26051 | 373 / 414 |
| 30k | searchAfterTyping (incl. 300 ms debounce) | 28589 / 29046 | 655 / 673 |

The target was met for the warm state. Every browser metric at 30k, max
included, is below 1 s.

## Trade-offs

- **Memory**: peak RSS at the end of a 30k run rose from 394 MB to 474 MB. At 10k it went from 244 MB to 231 MB, which is within noise. The derived-data cache is capped at 256 MB of payload. It holds exact-size buffers created with `TextEncoder`, because `Buffer.from` pool slabs would have been pinned and retained more.
- **Latency for other requests during a scan**: a small `/api/file` that arrives during a full scan now takes about 11–12 ms instead of about 3 ms, because sync slices hold the loop for 1 ms at a time. On the other hand, the scan that blocks it finishes 60–120× sooner: about 0.25 s instead of 23–29 s.
- **Cold first request**: the first open after server start at 30k takes 1.9 s (before: 44.6 s), because every file still has to be read once. The cache is not persisted.
- **Complexity**: three new small modules (`file-cache`, `adaptive-fs`, `forEachOrdered`), each with unit tests.

## Rejected hypotheses

- **Trust the watcher and skip `stat`**: stale results after inotify overflow and on NFS. Rejected because freshness is a hard requirement.
- **Regex prefilter on whole content**: not a superset of per-line matching (`^`/`$`, lookarounds). Rejected.
- **8 ms sync slices**: `file-during-scan` went to 65 ms. 1 ms slices kept the same throughput at about 11 ms.
- **3-strikes async fallback**: single 6–13 ms GC or preemption blips flipped whole runs to async and made the results bimodal. Replaced with an EWMA plus a stall rule.

## Correctness

- `bench/compare-outputs.mjs` (2k corpus) compares 104 responses against `fba00ae`, each fetched cold and then warm: **0 differences**. The responses cover tree, plain, regex and secret-safe search, backlinks, link checks and files.
- `npm run test:unit`: 71 tests, 70 pass, 1 skip. The skip is the IPv6-loopback test, which depends on the environment. New coverage:
  - `file-cache`, `adaptive-fs`, `forEachOrdered`, `server-regex` batching;
  - jschardet equivalence;
  - a freshness test in which a same-size rewrite with `mtime` restored must change search, backlinks and link-check results.
- `npm run test:e2e`: 418 passed, 3 skipped (the skips are pre-existing in the specs).

## Remaining limits

- Regex search at 30k takes about 1.4 s. The time is spent running the regex over every line in the worker, and it scales with the corpus.
- The cold first scan is bounded by reading every file once.
- The cache has no persistence across restarts.
- `/api/tree` at 30k returns 4.6 MB of JSON and takes about 0.2 s. Lazy per-folder loading would need a frontend change.

## Behaviour rules learned

1. Repeat every measurement (≥ 5 runs) and look for bimodality before trusting a median.
2. Make adaptive triggers noise-robust and log their switches (`DOCVIEW_DEBUG_FS=1`).
3. Re-measure the constraint metrics, such as other requests' latency during a scan, on every change, not only the headline metric.
4. Measure retained memory after GC, not just RSS deltas.
5. Check the browser waterfall as well, not only server timings.
6. Never run two measurements, or a build, concurrently.

## Resume

```bash
node bench/gen-corpus.mjs /tmp/corpus-30000 30000 1
git worktree add /tmp/docview-base fba00ae && ln -s "$PWD/node_modules" /tmp/docview-base/node_modules
node bench/server-bench.mjs /tmp/corpus-30000 --runs 7 [--server /tmp/docview-base/server.mjs]
npm run build && CHROMIUM_PATH=/opt/pw-browsers/chromium node bench/browser-bench.mjs /tmp/corpus-30000 --runs 5
node bench/compare-outputs.mjs /tmp/corpus-2000 /tmp/docview-base/server.mjs server.mjs
```
