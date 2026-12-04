# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

DocView (`docview` / `mdv`) — Node.js CLI tool that serves a local directory as a rich document viewer in the browser. Vanilla TypeScript SPA frontend + native `node:http` backend with SSE-based live reload.

## Commands

```bash
npm run dev          # Vite dev server with HMR; proxies /api to a DocView server you start on :4000 (node server.mjs <dir>)
npm run build        # tsc + vite build → dist/
npm run serve        # Build then launch server.mjs
npm run test:unit    # node:test suites (tests/*.test.mjs) for server/CLI behavior
npm run check:contrast  # Theme color contrast check
npm run test:e2e     # Playwright E2E tests (requires Chromium)
npx playwright test tests/core.spec.ts --headed  # Run single test file with browser visible
```

E2E tests run against the built `dist/` (run `npm run build` first). Playwright config auto-starts DocView on port 4001 (`--allow-private-remote`) and 4002 (default security), both serving `/tmp/md-test-docs` (fixtures written by `tests/setup.ts`), plus a mock remote server on 4090. Outside CI it reuses servers already listening on those ports — stop stale ones after changing `server.mjs`.

No linter/formatter configured. `tsc` (strict, run by `npm run build`) type-checks `src/` only — including the `lib/*.d.mts` declarations `src/` imports; `server.mjs`, `lib/*.mjs`, `bin/` and `tests/` are not type-checked and rely on `test:unit` / `test:e2e`.

## Architecture

**Server (`server.mjs`)** — No framework and no persistent state; in memory it keeps only SSE clients and a per-file cache of derived data (`lib/file-cache.mjs`) re-validated by `stat` on every use. All paths are relative to the served root and pass `safePath` (traversal + symlink check). API:
- `GET /api/tree` — recursive file tree JSON
- `GET /api/info` — served root name/path, initial file, remote-fetch settings
- `GET /api/file?path=` — file content (binary types as bytes; video/PDF with Range). `&offset=&limit=` (0-based lines, default limit 1000) returns a line range with `X-Total-Lines` / `X-Has-More`; `&records=1` counts CSV/TSV records instead of lines
- `GET /api/raw/<path>` — same as `/api/file` without line ranges, for relative resource URLs (HTML preview)
- `GET /api/file/meta?path=` — size, mtime, `lines` (exact ≤ 1 MB, estimated above)
- `GET /api/file/search?path=&q=` — in-file search for chunked mode (`lineNum` is 0-based)
- `GET /api/image/meta?path=` — image dimensions, EXIF, PNG text, AI provenance / C2PA
- `GET /api/search?q=[&regex=1]` — full-text search across the served directory (`line` is 1-based, max 100 results)
- `GET /api/backlinks?path=` — files linking to `path` (unqualified `[[name]]` also matches by name in any folder)
- `GET /api/links/check?path=` — broken relative links in Markdown (resolved like the viewer), scoped to a folder/file
- `GET /api/gallery?path=&recursive=0|1&kind=image|video|all` — media listing for album view; `/api/album` is the legacy images-only shape
- `GET /api/watch` — SSE stream; Chokidar broadcasts file changes to all connected clients
- `GET /api/custom-css` — loads `.docview.css` from the served directory
- `GET /api/git/status` / `GET /api/git/log?path=` / `GET /api/git/show?path=&rev=` — read-only Git history (execFile, validated rev, timeout); `git:false` outside a repo
- `GET /api/remote?url=` — SSRF-guarded fetch of a remote document (off with `--no-remote`)
- `POST /api/open` / `POST /api/reveal` — open a file / folder with the OS (same-origin localhost only)
- `POST /api/download-zip`, `POST /api/diagram` — ZIP of selected media; server-side diagram rendering
- `POST /api/shutdown` (header `x-docview-shutdown: 1`) — used by a new instance to replace an old one on the same port

**Shared rules (`lib/`)** — Plain ES modules used by the server and, through `.d.mts` declarations, by the frontend: `file-types.mjs` (which extensions are shown and as what; also drives `--help` and the file picker), `secret-mask.mjs` (Secret Safe redaction), `wiki-link.mjs` (`[[name]]` → `name.md`), `text-decode.mjs` (encoding detection). Server-only: `adaptive-fs.mjs`, `concurrency.mjs`, `file-cache.mjs`, `server-regex.mjs`, `image-meta.mjs`. Change a rule here, not in a copy.

**Frontend (`src/`)** — Vanilla TypeScript SPA, no framework. Each UI concern is a separate module:
- `main.ts` — app shell, routing (`#file=path`), file fetching, scroll memory, code-block copy buttons
- `markdown.ts` — markdown-it pipeline with GFM, footnotes, KaTeX, Mermaid, DOMPurify sanitization, GitHub Alerts
- `filetree.ts` / `tabs.ts` / `toc.ts` / `search.ts` / `find-bar.ts` — sidebar, tabs, TOC, search modal, vim-style find
- `json-tree.ts` / `yaml-tree.ts` / `csv-viewer.ts` / `jsonl-viewer.ts` / `log-viewer.ts` / `cron-viewer.ts` / `html-viewer.ts` / `marp.ts` — per-format viewers; `chunked-table.ts` pages large CSV/JSONL/log files
- `album-viewer.ts` / `image-meta-panel.ts` — gallery, lightbox, image compare, metadata panel
- `url-bar.ts` + `locator.ts` (hash / path / URL grammar), `help-modal.ts` (shortcut list shown by `?`)
- Small shared helpers: `file-types.ts`, `html-escape.ts`, `svg-sanitize.ts`, `clipboard.ts`, `prefs.ts` (guarded localStorage), `format-bytes.ts`, `secret-mask.ts`
- `theme.ts` — theme menu (light, dark and reading themes); OS light/dark on first visit, choice persisted via `prefs.ts`
- `text-diff.ts` (pure Myers line diff + intraline + unified patch, unit-tested from `tests/text-diff.test.mjs`) / `diff-view.ts` (diff modal: files, Git revisions, in-session snapshots) / `link-report.ts` (link check modal)

**CLI (`bin/mdv.mjs`)** — Handles `--help` / `--version` / `--no-open`, forks `server.mjs` with the remaining arguments (the server parses and validates them), and opens the browser when the server reports `listening` over IPC.

**Data flow:** User action → fetch `/api/file` → server reads file with security checks → frontend detects type by extension → renders with appropriate handler. File changes → Chokidar → SSE → frontend auto-reloads affected file.

## Key Dependencies

| Purpose | Library |
|---------|---------|
| Markdown | markdown-it + plugins (footnote, sub/sup, emoji, deflist, front-matter, container) |
| Math | KaTeX |
| Diagrams | Mermaid |
| Code highlighting | highlight.js |
| HTML sanitization | DOMPurify |
| CSV | PapaParse |
| YAML | yaml |
| File watching | Chokidar |

## Conventions

- Commit messages in Japanese, conventional commit style
- ES Modules throughout (`"type": "module"`)
- No frontend framework — DOM manipulation is direct
- Security: path traversal prevention, CSP headers, CORS restricted to localhost, Host header allowlist (DNS rebinding), cross-origin POST rejection (CSRF), CSP sandbox on served HTML/SVG and remote responses (direct-open XSS)
