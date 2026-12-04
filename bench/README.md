# DocView benchmarks

Reproducible measurements of the flows a user waits on when DocView serves a
large Markdown tree: opening a note (document + Backlinks + broken-link panel),
full-text search, the file tree, and first page load.

Results and the decisions they drove are recorded in
[`docs/perf/2026-12-large-vault.md`](../docs/perf/2026-12-large-vault.md).

## 1. Corpus

```bash
node bench/gen-corpus.mjs /tmp/corpus-10000 10000 1   # <outDir> <notes> <seed>
```

Deterministic (seeded) knowledge-base layout: 8×6×5 nested folders, notes of
~3.4 KB with front matter, headings, Japanese + English prose, code blocks,
tables, task lists, wiki links (`[[note-…]]`), relative Markdown links
(~5 % broken), plus JSON / YAML / CSV / PNG files (≈1.17 files per note) and an
ignored `node_modules/`. Use 2000 / 10000 / 30000 notes for the size series.

## 2. Server benchmark (HTTP, end to end per request)

```bash
node bench/server-bench.mjs /tmp/corpus-10000 --runs 7 [--server path/to/server.mjs] [--json out.json]
```

Spawns `server.mjs` on the corpus, waits for the first `/api/tree` (reported
as `startup`), lets the watcher's initial scan settle for 1.5 s, then per
scenario: one first call (reported as `first`; cold derived-data cache for
`open` and `search-rare`), then `--runs` sequential calls (median / min / p90 /
max), plus server CPU per request and RSS from `/proc`.

| scenario | request(s) |
|---|---|
| `tree` | `GET /api/tree` |
| `open` | `/api/file` + `/api/backlinks` + `/api/links/check` for one note, in parallel (what opening a note costs) |
| `backlinks` | `GET /api/backlinks` |
| `search-rare` / `-common` / `-miss` / `-regex` | `GET /api/search` (1 hit / ≥100 hits / no hit / regex) |
| `links-folder` | `GET /api/links/check?path=projects` (folder report) |
| `file-during-scan` | `/api/file` issued 30 ms into a full-scan search (how long a scan holds up other clients) |

To compare with an older revision, check it out in a worktree and pass its
`server.mjs`:

```bash
git worktree add /tmp/docview-base <rev> && ln -s "$PWD/node_modules" /tmp/docview-base/node_modules
node bench/server-bench.mjs /tmp/corpus-10000 --server /tmp/docview-base/server.mjs
```

## 3. Output equivalence

```bash
node bench/compare-outputs.mjs /tmp/corpus-2000 /tmp/docview-base/server.mjs server.mjs
```

Byte-compares ~50 API responses (tree, plain/regex/secret-safe search,
backlinks, link checks, files), each fetched twice (cold, then warm cache),
between two builds. Must report `0 differences`.

## 4. Browser benchmark (what the user sees)

```bash
npm run build
CHROMIUM_PATH=/opt/pw-browsers/chromium node bench/browser-bench.mjs /tmp/corpus-10000 --runs 5 [--server …]
```

Headless Chromium, a fresh browser context per run (the first run is discarded
as warm-up). Times are ms from navigation start:

- `doc` — note heading rendered; `tree` — file tree populated;
  `backlinks` — Backlinks panel filled (load with `#file=<note>`);
- `nav2` — click a backlink → that note's Backlinks response rendered;
- `searchAfterTyping` — last keystroke of a full-text query → results shown
  (includes the UI's 300 ms debounce).

`CHROMIUM_PATH` is only needed when Playwright's bundled browser is missing.
`WATERFALL=1` prints the request waterfall of the last run;
`DOCVIEW_DEBUG_FS=1` makes the server log when scans fall back to async fs
calls (see `lib/adaptive-fs.mjs`).

## Notes on interpreting results

- Run nothing else CPU-heavy at the same time; server and browser share CPUs.
- Watch for bimodal results across repeated runs (it exposed a too-eager
  async fallback once); report median and max, not the best run.
- The cache is validated by `stat` per file on every request; a cache "hit"
  still costs one stat per scanned file.
