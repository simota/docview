# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## Unreleased

### Added

- Diff view for text files: side-by-side / unified layouts, word-level highlights, change navigation, whitespace-insensitive comparison, expandable context, jump-to-line, and patch copy / download. Secret Safe mode masks both sides.
- Live change review: a chip shows `+N −M` when an open file changes on disk, opening a diff against the version first opened in the session (`D` shortcut).
- Git history: compare a file with `HEAD` or recent commits (`/api/git/log`, `/api/git/show`), Git change badges in the file tree and a "Git: 変更のみ" filter (`/api/git/status`).
- Link check: broken relative links, images, reference definitions and wiki links across Markdown documents (`/api/links/check`), shown per document in the TOC panel and as a folder report.

### Fixed

- Line-range reads (`/api/file?offset=`), in-file search and line-count estimates detect the encoding from the same 200 KB sample as full reads, so non-UTF-8 text (e.g. Shift_JIS) that starts after an ASCII preamble is no longer garbled in chunked mode.
- Files under `cron.d/` with a known extension (e.g. `cron.d/diagram.png`) open in their own viewer instead of the crontab viewer.
- Copy buttons report a rejected clipboard write instead of showing success; browsers with blocked storage no longer throw on saved preferences.

### Changed

- The file-type table lives in `lib/file-types.mjs` and drives the server, the viewer, the file picker and `--help` (which now lists every extension).
- `/api/gallery` no longer returns `root` (it always equalled `dir`); legacy `/api/album` is unchanged.
- JSON error responses consistently carry `charset=utf-8` and `Cache-Control: no-store`.
- `npm run dev` proxies `/api` to a DocView server on port 4000; the `preview` and `prepublishOnly` scripts and `.npmignore` were removed (`files` in `package.json` defines the package).

See `docs/audit-2026-12-04-clarity.md`.

### Performance

- Text decoding skips the encoding detector for plain-ASCII files (which decode identically under every supported encoding): full-text search, backlinks and file loading spend far less CPU.
- Plain full-text search skips the per-line scan for files that do not contain the query.
- `/api/tree` stats directory entries concurrently (bounded per directory).
- The file tree coalesces SSE add/unlink bursts into at most one follow-up `/api/tree` reload instead of one per event.
- Content-hashed `/assets/*` bundles are served with `Cache-Control: immutable`, so reloads no longer re-download them.
- Large document trees (10k–30k notes, warm server): opening a note (document + Backlinks + broken-link panel) is ~80× faster (30k: 23.9 s → 0.29 s), Backlinks ~120× (28.6 s → 0.24 s), plain full-text search 75–95×, regex search ~20× (27.6 s → 1.4 s), the file tree ~6× and the folder link report ~3×. The first scan after startup still reads every file once (30k: open 44.6 s → 1.9 s). Scans read files concurrently, skip the encoding detector for UTF-8 files it would classify as UTF-8 anyway, use cheap synchronous fs calls in 1 ms slices (falling back to async on slow filesystems), and cache per-file derived data (lowercased text, links) validated by `stat` on every request, so results stay exactly as fresh. Regex search sends files to its worker in batches (the per-file ReDoS timeout is unchanged). Trade-offs: up to ~256 MB of cache for very large trees (30k: peak RSS 394 → 474 MB), and a small request arriving during a full scan waits ~11 ms instead of ~3 ms (the scan itself finishes in ~0.25 s instead of ~25 s).
- A superseded full-text search is aborted by the browser, and the server stops scanning for a disconnected client.
- First render no longer waits for the file tree, the Google Fonts stylesheet (non-render-blocking now), or the 5 MB Mermaid chunk, which was being loaded on every page because shared modules had been bundled into it.

See `docs/perf/2026-12-large-vault.md` and `bench/README.md`.

## 1.9.0 - 2026-07-30

### Changed

- Default search mode is now set to Full Text search across all files.

## 1.8.0 - 2026-07-23

### Added

- Added Zenn and novel-style reading themes.
- Added document text scaling from 50% to 200% with persistent preferences.
- Added Qiita-specific Markdown rendering for notes, named code fences, and article metadata.

### Changed

- Refined the Qiita article layout to match its article presentation more closely.
- Restored Mermaid diagrams in the Qiita theme to the library's default styling.
