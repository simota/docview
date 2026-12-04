# DocView

> Beautiful document viewer for Markdown, YAML, JSON, config files, and images — served locally in your browser.

## Try it in 10 seconds

No install needed. Open your terminal, `cd` into any folder with documents, and run:

```bash
npx github:simota/docview
```

Your browser opens at `http://localhost:4000` and the folder becomes a browsable document site. Press `Ctrl + C` to stop.

> **First time opening a terminal?** You only need to do this once.
> - **macOS** — Press `⌘ + Space`, type `Terminal`, press `Enter`.
> - **Windows** — Press the `Windows` key, type `PowerShell`, press `Enter`.
> - **Linux** — Press `Ctrl + Alt + T` (most distros), or search for `Terminal` in your apps.
>
> Then install [Node.js 22.22+](https://nodejs.org/) (the **LTS** button is the safe choice), close and reopen the terminal, and run the command above.

### Try it on a specific folder or file

```bash
npx github:simota/docview ./docs        # view a folder
npx github:simota/docview README.md     # open a single file
```

### Does it work? — quick verification

| OS | What to expect |
|----|----------------|
| macOS | Your default browser opens at `http://localhost:4000` with a file tree on the left. |
| Windows | Edge (or your default browser) opens at `http://localhost:4000` with a file tree on the left. |
| Linux | Your default browser opens at `http://localhost:4000` with a file tree on the left. |

If the browser doesn't open, copy `http://localhost:4000` into any browser — it works the same way.

## Features

- **Markdown rendering** — full CommonMark support with GitHub Flavored Markdown, footnotes, definition lists, subscript/superscript, emoji, and front matter
- **Marp slides** — Markdown files with `marp: true` front matter are presented as faithful Marp slides (default / gaia / uncover themes, `paginate` / `header` / `footer` / `_class` directives) via the toolbar **Slides** button or `Cmd/Ctrl + Shift + S`
- **Mermaid diagrams** — flowcharts, sequence diagrams, ER diagrams, and more rendered inline
- **KaTeX math** — inline and block LaTeX math expressions
- **GitHub Alerts** — `[!NOTE]`, `[!WARNING]`, `[!TIP]`, `[!IMPORTANT]`, `[!CAUTION]` callout blocks
- **YAML / JSON tree views** — structured, collapsible tree rendering for data files
- **CSV / JSONL tables** — sortable tables with a row-number column; jump to any row via the "行へ移動" toolbar input or a `&line=N` deep link
- **HTML view** — renders `.html` / `.htm` files in a sandboxed iframe (Preview / Source toggle). Scripts are disabled by default and can be enabled per-file via the toolbar toggle
- **Crontab preview** — parses crontab files into a table with human-readable schedule descriptions (Japanese / English toggle), a 24-hour timeline visualizing each job's daily run hours, a file-wide day-of-week × hour heatmap, an execution-frequency ranking, same-minute collision warnings, and the next execution times for each job (JST / UTC toggle)
- **Config file highlighting** — syntax highlighting for TOML, INI, `.env`, `.conf`, and similar formats
- **Image display** — renders PNG, JPEG, GIF, SVG, WebP, BMP, and ICO files directly in the browser
- **Office / iWork file handling** — lists Excel, PowerPoint, Numbers, Pages, and Keynote files, opens them in the OS default app from the local server, and keeps a download fallback for normal files. Browser WebViews cannot directly preview these formats without a conversion or app runtime
- **PDF view** — renders `.pdf` files with the browser's built-in PDF viewer (streamed with HTTP Range support), plus open-in-new-tab / open-in-app / download actions
- **File tree with auto-reload** — sidebar listing of all files in the served directory; changes are detected and reloaded automatically via file watching. Right-click an item for a context menu (copy path / file name / absolute path, open in split view)
- **Themes** — light, dark and many reading themes (Paper, Solarized, Qiita, Zenn, Novel, …) from the toolbar theme menu; the first visit follows the OS light/dark setting and the choice is persisted
- **Text size** — adjust document text from 50% to 200% in 10% steps; preference is persisted
- **Table of contents** — auto-generated TOC sidebar from heading structure
- **Search** — full-text search across all files in the directory
- **Diff view** — compare any two text files side by side or unified, with word-level highlights, change navigation (`n` / `p`), whitespace-insensitive mode, expandable context, click-through to the line, and patch copy / `.patch` download. Right-click a file → *表示中の「…」と比較* or *比較元として選択*
- **Live change review** — when an open file is edited by another tool, a *変更あり +N −M* chip appears next to the breadcrumb; click it (or press `D`) to see exactly what changed since you opened it, and *確認済みにする* to reset the baseline
- **Git history** — for files in a Git repository, compare the working copy against `HEAD` or any of the last 30 commits that touched the file. The file tree marks uncommitted changes (`M` / `A` / `U`) and the filter menu adds *Git: 変更のみ*. Read-only: DocView only runs `git status`, `git log` and `git show`
- **Link check** — finds relative links, images, reference definitions and `[[wiki links]]` in Markdown whose target does not exist (resolved exactly as the viewer resolves them), with same-name files suggested as fixes. Per-document results appear in the TOC panel; right-click a folder (or the root name) for a report you can copy as a Markdown checklist. The report re-checks live as files change
- **Tabs** — open multiple files as tabs within a single session

## Supported Formats

| Category  | Extensions                                   |
|-----------|----------------------------------------------|
| Markdown  | `.md` `.markdown` `.mdx` `.txt`              |
| HTML      | `.html` `.htm` (sandboxed iframe preview)    |
| Diagrams  | `.mmd` `.mermaid`                            |
| Data      | `.json` `.jsonl` `.ndjson` `.yaml` `.yml` `.csv` `.tsv` |
| Config    | `.toml` `.ini` `.conf` `.env` `.cfg` `.properties` |
| Logs      | `.log`                                       |
| Crontab   | `.cron` `.crontab` (and files named `crontab`)     |
| Images    | `.png` `.jpg` `.jpeg` `.gif` `.svg` `.webp` `.bmp` `.ico` |
| Videos    | `.mp4` `.m4v` `.webm` `.ogv` `.mov`          |
| Office / iWork | `.xls` `.xlsx` `.ppt` `.pptx` `.numbers` `.pages` `.key` (listed, open in default app / download fallback for normal files; no direct WebView preview) |
| PDF       | `.pdf` (browser built-in viewer in an iframe; open in new tab / default app / download) |

## Installation (optional)

`npx github:simota/docview` works without installing anything — that is the recommended way for most people. Install globally only if you use DocView every day and want a shorter command.

### macOS / Linux

```bash
npm install -g github:simota/docview
```

Seeing `EACCES` / permission errors? **Don't use `sudo`.** Either stick with `npx github:simota/docview` (no install needed) or configure npm to use a user directory — [npm's official guide](https://docs.npmjs.com/resolving-eacces-permissions-errors-when-installing-packages-globally) walks through it.

### Windows

```powershell
npm install -g github:simota/docview
```

Run PowerShell as a regular user — admin mode is not required.

### Verify the install

```bash
docview --version
```

If you see a version number, you're ready. Run `docview` inside any folder to start the viewer.

## Usage

```bash
# View current directory
docview

# View a specific directory
docview ./docs

# Open a specific file
docview README.md

# Use the mdv alias with a custom port
mdv config.yaml -p 8080

# Open only this file, without scanning its (huge) directory
docview huge-dir/notes.md --single

# Don't auto-open the browser
docview ./docs --no-open
```

### Options

| Flag                  | Description                         | Default |
|-----------------------|-------------------------------------|---------|
| `-p`, `--port <port>` | Port number                         | `4000`  |
| `--no-open`           | Don't auto-open the browser         | —       |
| `--single`            | With a file path, serve only that file: siblings are not listed, searched or watched. Use it when the file's directory holds a very large number of files | — |
| `--host <address>`    | Bind address (`0.0.0.0` exposes it on the LAN) | `127.0.0.1` |
| `--allowed-host <name>` | Also accept this `Host` header name, e.g. a LAN hostname (repeatable). IP addresses and `localhost` are always accepted; other names are refused to block DNS rebinding | — |
| `--no-remote`         | Disable the remote URL fetcher (`Cmd/Ctrl + L` with an `http(s)://` URL) | — |
| `--allow-private-remote` | Also let the remote fetcher reach private / loopback addresses | — |
| `--remote-max-size <bytes>` | Largest remote response, in bytes | `5242880` (5 MB) |
| `--remote-strict-tls` | Verify TLS certificates of remote URLs. By default verification is relaxed so self-signed or corporate-proxy certificates don't block fetches | — |
| `-h`, `--help`        | Show help                           | —       |
| `-v`, `--version`     | Show version                        | —       |

## Keyboard Shortcuts

| Shortcut          | Action                              |
|-------------------|-------------------------------------|
| `Cmd/Ctrl + P`    | Quick file switcher                 |
| `Cmd/Ctrl + E`    | Recent files                        |
| `Cmd/Ctrl + O`    | Open a local file                   |
| `Cmd/Ctrl + L`    | Open by URL or path                 |
| `Cmd/Ctrl + B`    | Toggle sidebar                      |
| `Cmd/Ctrl + Shift + F` | Full-text search               |
| `/`               | Find in document                    |
| `Cmd/Ctrl + J`    | Toggle table of contents            |
| `Cmd/Ctrl + \`   | Toggle split view                   |
| `Alt + Z`         | Toggle word wrap                    |
| `Cmd/Ctrl + Shift + S` | Present as slides (Marp deck for `marp: true` files) |
| `Cmd/Ctrl + Shift + E` | Export as HTML                 |
| `D`               | Diff the current file (changes since opened, else Git `HEAD`) |
| `n` / `p` (`j` / `k`) | Next / previous change in the diff view |
| `u`               | Toggle side-by-side / unified diff  |
| `Cmd/Ctrl + =` / `-` / `0` | Increase / decrease / reset document text size |
| `?`               | Show keyboard shortcut help (also lists album and lightbox keys) |
| `↑` / `↓`         | Navigate file list / search results |

## Custom CSS

Place a `.docview.css` file in the directory you are viewing. DocView will automatically load it and apply your styles on top of the default theme. Symlinks must resolve inside the served directory.

Set `--font-size-base` to customize the document size used at the 100% Text size setting.

```css
/* .docview.css */
:root {
  --font-size-base: 16px;
}

.markdown-body h1 {
  border-bottom: 2px solid var(--color-accent);
}
```

## Excluding files

DocView always skips common build, dependency, and cache directories
(`node_modules`, `dist`, `build`, `out`, `target`, `vendor`, `coverage`,
`.next`, `.nuxt`, `.svelte-kit`, `.cache`, `__pycache__`, …) and hidden
directories from the file tree, search, backlinks, and live reload — so it stays
usable on a real repository. Hidden *files* such as `.env` remain visible.

To exclude more, drop a `.docviewignore` file (gitignore-style) in the directory
you are viewing. Changes take effect on the next request — no restart needed.

```gitignore
# .docviewignore
generated          # any dir/file named "generated"
docs/legacy        # a specific path, relative to the served root
*.min.js           # glob within a path segment
fixtures/**        # everything under fixtures/
```

`.gitignore` is intentionally **not** honored automatically, because files like
`.env` are commonly git-ignored yet you usually want to view them here.

## Development and verification

Use `npm ci` to reproduce the dependencies in `npm-shrinkwrap.json`. Installation
also builds the frontend. Run `npm run test:unit`, `npm run check:contrast`, and,
after `npx playwright install chromium`, `npm run test:e2e` to verify changes.

For frontend work, run `node server.mjs /path/to/documents` (port 4000) and
`npm run dev` side by side: the Vite dev server reloads the UI on save and
proxies `/api` to that DocView server.

To run the CLI using this checkout's fixed dependency tree, use
`node bin/mdv.mjs /path/to/documents` after `npm ci`. In the npm 11.9 environment
used for the audit, installing DocView as a dependency from GitHub or a tarball
re-resolved upstream-pinned dependencies instead of using the bundled shrinkwrap;
see [the audit record](docs/audit-2026-09-13.md) for the remaining dependency issue.

The C2PA native module is optional. If it cannot be installed, normal document
viewing and byte-based provenance detection remain available; cryptographic
C2PA verification is unavailable in that environment.

## Tech Stack

- **[Vite](https://vitejs.dev/)** — build tooling and dev server
- **[TypeScript](https://www.typescriptlang.org/)** — type-safe frontend code
- **[markdown-it](https://github.com/markdown-it/markdown-it)** — Markdown parser with plugin ecosystem
- **[Mermaid](https://mermaid.js.org/)** — diagram and chart rendering
- **[Marp Core](https://marp.app/)** — Markdown-driven slide rendering
- **[KaTeX](https://katex.org/)** — fast LaTeX math rendering
- **[highlight.js](https://highlightjs.org/)** — syntax highlighting for code blocks and config files
- **[chokidar](https://github.com/paulmillr/chokidar)** — file system watcher for live reload

## License

MIT © 2026
