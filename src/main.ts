import { renderMarkdown, renderMermaidDiagrams, renderExternalDiagrams, updateMermaidTheme } from './markdown';
import { isMarpMarkdown, renderMarpDeck } from './marp';
import { initTheme, setTheme, type Theme, THEMES } from './theme';
import { FileTree, initSidebarResize } from './filetree';
import { TableOfContents } from './toc';
import { SearchModal } from './search';
import { renderJsonTree } from './json-tree';
import { renderYamlTree, maskYamlSecrets } from './yaml-tree';
import { TabBar, addRecent, getRecent } from './tabs';
import { renderCsvTable, maskCsvSecrets, initCsvSort, initCsvColumnCopy } from './csv-viewer';
import { renderJsonlTable } from './jsonl-viewer';
import { renderHtmlView, initHtmlScriptsToggle, initHtmlScreenshotToggle, captureHtmlFullPage } from './html-viewer';
import { renderLogTable, initLaravelSort } from './log-viewer';
import { renderCronTable, initCronToggles } from './cron-viewer';
import { ChunkedTable } from './chunked-table';
import { FindBar } from './find-bar';
import { ImageMetaPanel } from './image-meta-panel';
import { HelpModal } from './help-modal';
import { UrlBar } from './url-bar';
import { isSecretSafeModeEnabled, maskSecretValue, maskSecrets } from './secret-mask';
import { DiffView, isDiffablePath, type DiffSource, type Snapshot } from './diff-view';
import { diffLines } from './text-diff';
import { LinkReport } from './link-report';
import DOMPurify from 'dompurify';
import hljs from 'highlight.js';
import './style.css';

const MAX_FILE_SIZE = 1024 * 1024; // 1MB
const CHUNK_THRESHOLD = 5 * 1024 * 1024; // 5MB — files above this use chunked loading
const FONT_SIZE_STORAGE_KEY = 'docview.fontSize';
const FONT_SIZE_MIN = 50;
const FONT_SIZE_MAX = 200;
const FONT_SIZE_STEP = 10;
const FONT_SIZE_DEFAULT = 100;
let fontSizePercent = loadFontSize();

type FontSizeUpdateOptions = {
  persist: boolean;
  statusMode: 'announce' | 'sync' | 'preserve';
};

// Export mode: ?export strips all UI chrome for Playwright screenshots
const exportMode = new URLSearchParams(location.search).has('export');
if (exportMode) document.documentElement.classList.add('export-mode');

let currentFilePath: string | null = null;
let leftLoadSeq = 0;
let rightLoadSeq = 0;
let disposeCurrentAlbum: (() => void) | null = null;

function isCurrentPaneLoad(pane: PaneId, seq: number, target: HTMLElement): boolean {
  return pane === 'left'
    ? seq === leftLoadSeq && target === viewer
    : seq === rightLoadSeq && target === splitViewer && splitActive;
}
let sidebarVisible = false;
let tocVisible = localStorage.getItem('docview.tocVisible') !== 'false';
let wordWrap = false; // (#7)
const scrollPositions = new Map<string, number>();

type PaneId = 'left' | 'right';
type LineJumpTarget = { line: number; lineEnd: number | null };

// Split view state
let splitActive = false;
// Held by reference: rendered markdown may contain raw HTML reusing the same id.
let splitPaneEl: HTMLDivElement | null = null;
let splitViewer: HTMLDivElement | null = null;
let splitFilePath: string | null = null;
const splitScrollPositions = new Map<string, number>();
let splitPendingLineJump: LineJumpTarget | null = null;
let currentHighlightedLine: number | null = null;
let splitCurrentHighlightedLine: number | null = null;
let activePane: PaneId = 'left';
let splitFindBar: FindBar | null = null;
let syncSplitScroll = localStorage.getItem('docview.syncSplitScroll') !== 'false';
let syncingSplitScroll = false;
let leftCompareHeader: HTMLDivElement | null = null;
let leftComparePath: HTMLSpanElement | null = null;
let rightComparePath: HTMLSpanElement | null = null;
let btnSyncScroll: HTMLButtonElement | null = null;

// --- Compare view (multi-pane image compare) state ---
let compareActive = false;
let comparePane: HTMLElement | null = null;
let syncCompareZoom = false;

// --- DOM refs ---
const viewer = document.getElementById('viewer') as HTMLDivElement;
const viewerPane = document.getElementById('viewer-pane') as HTMLDivElement;
const imageMetaPanel = new ImageMetaPanel(viewer);
const workspace = document.getElementById('workspace') as HTMLElement;
const btnTheme = document.getElementById('btn-theme') as HTMLButtonElement;
const btnFontSize = document.querySelector<HTMLButtonElement>('#btn-font-size');
const fontSizePopover = document.querySelector<HTMLElement>('#font-size-popover');
const fontSizeSlider = document.querySelector<HTMLInputElement>('#font-size-slider');
const fontSizeOutput = document.querySelector<HTMLElement>('#font-size-output');
const fontSizeStatus = document.querySelector<HTMLElement>('#font-size-status');
const btnFontSizeDecrease = document.querySelector<HTMLButtonElement>('#btn-font-size-decrease');
const btnFontSizeReset = document.querySelector<HTMLButtonElement>('#btn-font-size-reset');
const btnFontSizeIncrease = document.querySelector<HTMLButtonElement>('#btn-font-size-increase');
const btnHelp = document.getElementById('btn-help') as HTMLButtonElement;
const btnOpen = document.getElementById('btn-open') as HTMLButtonElement;
const btnOpenUrl = document.getElementById('btn-open-url') as HTMLButtonElement;
const btnSidebar = document.getElementById('btn-sidebar') as HTMLButtonElement;
const btnToc = document.getElementById('btn-toc') as HTMLButtonElement;
const btnCollapseCode = document.getElementById('btn-collapse-code') as HTMLButtonElement;
const btnSearch = document.getElementById('btn-search') as HTMLButtonElement;
const btnPrint = document.getElementById('btn-print') as HTMLButtonElement;
const btnExport = document.getElementById('btn-export') as HTMLButtonElement;
const btnSlides = document.getElementById('btn-slides') as HTMLButtonElement;
const fileInput = document.getElementById('file-input') as HTMLInputElement;
const sidebar = document.getElementById('sidebar') as HTMLElement;
const breadcrumb = document.getElementById('breadcrumb') as HTMLElement;
const tocSidebar = document.getElementById('toc-sidebar') as HTMLElement;
const tabBarEl = document.getElementById('tab-bar') as HTMLElement;
const progressBar = document.getElementById('progress-bar') as HTMLElement;
let splitTabBarEl: HTMLElement | null = null;
let splitProgressBar: HTMLElement | null = null;

// Apply the stored preference after DOM references exist and before content rendering starts.
setFontSize(fontSizePercent, { persist: false, statusMode: 'sync' });

// --- Find bar (/) ---
const findBar = new FindBar(viewer);

// --- Tab bar (#14) ---
// Compare view tabs are stored with a synthetic path `__compare__=<p1>,<p2>,...`
// so they share the existing TabBar infrastructure without a new tab model.
const COMPARE_TAB_PREFIX = '__compare__=';

function isCompareTabPath(path: string): boolean {
  return path.startsWith(COMPARE_TAB_PREFIX);
}

function parseCompareTabPath(path: string): string[] | null {
  if (!isCompareTabPath(path)) return null;
  const csv = path.slice(COMPARE_TAB_PREFIX.length);
  const paths = csv
    .split(',')
    .filter((p) => p.length > 0)
    .map((p) => {
      try {
        return decodeURIComponent(p);
      } catch {
        return p;
      }
    });
  return paths.length >= 2 ? paths : null;
}

function buildCompareTabPath(paths: string[]): string {
  return `${COMPARE_TAB_PREFIX}${paths.map(encodeURIComponent).join(',')}`;
}

function buildCompareTabTitle(paths: string[]): string {
  const names = paths.map((p) => p.split('/').pop() ?? p);
  // "Compare: a.png, b.png" or "Compare: a.png, b.png (+2)" when more
  if (paths.length === 2) return `Compare: ${names[0]} + ${names[1]}`;
  if (paths.length === 3) return `Compare: ${names[0]} + ${names[1]} + ${names[2]}`;
  // 4: show first two + count suffix
  return `Compare: ${names[0]}, ${names[1]} (+${names.length - 2})`;
}

function handleTabSelect(path: string): void {
  if (isCompareTabPath(path)) {
    const paths = parseCompareTabPath(path);
    if (paths) void renderCompare(paths, { fromTabSwitch: true });
    return;
  }
  // Switching to a non-compare tab closes compare view (if open)
  if (compareActive) closeCompareView({ skipAlbumRestore: true });
  void loadServerFile(path);
}

function handleTabClose(path: string): void {
  if (!path) {
    showWelcome();
    return;
  }
  if (isCompareTabPath(path)) {
    const paths = parseCompareTabPath(path);
    if (paths) void renderCompare(paths, { fromTabSwitch: true });
    return;
  }
  if (compareActive) closeCompareView({ skipAlbumRestore: true });
  void loadServerFile(path);
}

const tabBar = new TabBar(
  tabBarEl,
  (path) => handleTabSelect(path),
  (path) => handleTabClose(path),
);
let splitTabBar: TabBar | null = null;

// --- File type detection ---
const MARKDOWN_EXT = new Set(['.md', '.markdown', '.mdx', '.txt']);
const MERMAID_EXT = new Set(['.mmd', '.mermaid']);
const DATA_EXT = new Set(['.json', '.yaml', '.yml']);
const CSV_EXT = new Set(['.csv', '.tsv']);
const JSONL_EXT = new Set(['.jsonl', '.ndjson']);
const CONFIG_EXT = new Set(['.toml', '.ini', '.conf', '.env', '.cfg', '.properties']);
const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.svg', '.webp', '.bmp', '.ico']);
const VIDEO_EXT = new Set(['.mp4', '.m4v', '.webm', '.ogv', '.mov']);
const OFFICE_EXT = new Set(['.xls', '.xlsx', '.ppt', '.pptx', '.numbers', '.pages', '.key']);
const PDF_EXT = new Set(['.pdf']);
const LOG_EXT = new Set(['.log']);
const CRON_EXT = new Set(['.cron', '.crontab']);
const HTML_EXT = new Set(['.html', '.htm']);

type FileType = 'markdown' | 'mermaid' | 'data' | 'csv' | 'jsonl' | 'config' | 'log' | 'cron' | 'image' | 'video' | 'office' | 'pdf' | 'html' | 'unknown';

function getExt(path: string): string {
  return '.' + (path.split('.').pop()?.toLowerCase() || '');
}

// crontab ファイルは拡張子を持たないことが多い (例: crontab, /etc/crontab, cron.d/*)
function isCrontabFile(path: string): boolean {
  const base = (path.split('/').pop() || '').toLowerCase();
  if (base === 'crontab') return true;
  if (/(^|\/)cron\.d\//.test(path)) return true;
  return false;
}

function detectFileType(path: string): FileType {
  const ext = getExt(path);
  if (MARKDOWN_EXT.has(ext)) return 'markdown';
  if (MERMAID_EXT.has(ext)) return 'mermaid';
  if (DATA_EXT.has(ext)) return 'data';
  if (CSV_EXT.has(ext)) return 'csv';
  if (JSONL_EXT.has(ext)) return 'jsonl';
  if (CONFIG_EXT.has(ext)) return 'config';
  if (LOG_EXT.has(ext)) return 'log';
  if (CRON_EXT.has(ext) || isCrontabFile(path)) return 'cron';
  if (IMAGE_EXT.has(ext)) return 'image';
  if (VIDEO_EXT.has(ext)) return 'video';
  if (OFFICE_EXT.has(ext)) return 'office';
  if (PDF_EXT.has(ext)) return 'pdf';
  if (HTML_EXT.has(ext)) return 'html';
  return 'unknown';
}

function langFromExt(path: string): string {
  const ext = path.split('.').pop()?.toLowerCase() || '';
  const map: Record<string, string> = {
    json: 'json', yaml: 'yaml', yml: 'yaml',
    toml: 'toml', ini: 'ini', conf: 'ini',
    env: 'bash', cfg: 'ini', properties: 'properties',
  };
  return map[ext] || 'plaintext';
}

// --- TOC ---
const toc = new TableOfContents(tocSidebar, viewer);

// --- Search ---
const searchModal = new SearchModal(({ path, line }) => openFileLocation(path, line ?? null, null, getNavigationPane()));

// --- Help modal (?) ---
const helpModal = new HelpModal();

// --- Diff view & live-change tracking ---
// The first text loaded for a path in this session is kept as its baseline, so
// edits made by another tool while the file is open can be reviewed as a diff.
const SNAPSHOT_LIMIT = 50;
const SNAPSHOT_MAX_CHARS = 4 * 1024 * 1024;
const liveSnapshots = new Map<string, Snapshot>();
const btnLiveChanges = document.getElementById('btn-live-changes') as HTMLButtonElement | null;
const btnDiff = document.getElementById('btn-diff') as HTMLButtonElement | null;

function recordSnapshot(path: string, text: string, replace = false): void {
  if (text.length > SNAPSHOT_MAX_CHARS) return;
  if (liveSnapshots.has(path) && !replace) {
    // Refresh LRU order without replacing the baseline.
    const snap = liveSnapshots.get(path)!;
    liveSnapshots.delete(path);
    liveSnapshots.set(path, snap);
    return;
  }
  liveSnapshots.delete(path);
  liveSnapshots.set(path, { text, takenAt: Date.now() });
  while (liveSnapshots.size > SNAPSHOT_LIMIT) {
    const oldest = liveSnapshots.keys().next().value;
    if (oldest === undefined) break;
    liveSnapshots.delete(oldest);
  }
}

/** Show "changed since opened" with +/− counts, or hide it when unchanged. */
function updateLiveChangeChip(path: string | null, text: string | null): void {
  if (!btnLiveChanges) return;
  const snap = path ? liveSnapshots.get(path) : undefined;
  if (!path || text === null || !snap || snap.text === text) {
    btnLiveChanges.hidden = true;
    btnLiveChanges.dataset.path = '';
    return;
  }
  const { stats } = diffLines(snap.text, text);
  btnLiveChanges.hidden = false;
  btnLiveChanges.dataset.path = path;
  btnLiveChanges.innerHTML = `<span class="live-change-dot" aria-hidden="true"></span>変更あり <span class="diff-stat-add">+${stats.added}</span> <span class="diff-stat-del">−${stats.removed}</span>`;
  btnLiveChanges.setAttribute('aria-label', `開いてから変更されました: ${stats.added} 行追加、${stats.removed} 行削除。差分を表示`);
}

const diffView = new DiffView({
  getSnapshot: (path) => liveSnapshots.get(path) ?? null,
  resetSnapshot: (path, text) => {
    recordSnapshot(path, text, true);
    if (path === currentFilePath) updateLiveChangeChip(path, text);
  },
  openLocation: (path, line) => openFileLocation(path, line, null, 'left'),
  notify: (message) => showCopyToast(message),
});

/** Open the most useful diff for a file: unseen live edits first, then Git HEAD. */
async function openDiffForFile(path: string | null): Promise<void> {
  if (!path || !isDiffablePath(path)) {
    showCopyToast('テキストファイルを開いているときに使えます');
    return;
  }
  const working: DiffSource = { kind: 'file', path };
  if (btnLiveChanges && !btnLiveChanges.hidden && btnLiveChanges.dataset.path === path) {
    await diffView.open({ kind: 'snapshot', path }, working);
    return;
  }
  let base: DiffSource = liveSnapshots.has(path) ? { kind: 'snapshot', path } : working;
  try {
    const res = await fetch(`/api/git/log?path=${encodeURIComponent(path)}&limit=1`, { cache: 'no-store' });
    const log = res.ok ? await res.json() as { git: boolean; commits: unknown[] } : null;
    if (log?.git && log.commits.length > 0) base = { kind: 'git', path, rev: 'HEAD' };
  } catch { /* no git history — fall back to the session baseline */ }
  await diffView.open(base, working);
}

/** Compare two served files (old → new). */
function compareFiles(oldPath: string, newPath: string): void {
  if (!isDiffablePath(oldPath) || !isDiffablePath(newPath)) {
    showCopyToast('テキストとして比較できない形式です');
    return;
  }
  void diffView.open({ kind: 'file', path: oldPath }, { kind: 'file', path: newPath });
}

const linkReport = new LinkReport({
  openLocation: (path, line) => openFileLocation(path, line, null, 'left'),
  notify: (message) => showCopyToast(message),
});

btnLiveChanges?.addEventListener('click', () => {
  const path = btnLiveChanges.dataset.path;
  if (path) void diffView.open({ kind: 'snapshot', path }, { kind: 'file', path });
});
btnDiff?.addEventListener('click', () => void openDiffForFile(currentFilePath));

// --- URL bar (Cmd+L) ---
const urlBar = new UrlBar((target) => {
  if (target.kind === 'local') {
    openFileLocation(target.path, target.line, target.lineEnd, getNavigationPane());
  } else if (target.kind === 'album') {
    void loadAlbumView(target.albumPath, target.recursive);
  } else {
    void loadRemoteUrl(target.url);
  }
});

function getNavigationPane(): PaneId {
  return splitActive ? activePane : 'left';
}

function getPaneViewer(pane: PaneId): HTMLDivElement | null {
  return pane === 'left' ? viewer : splitViewer;
}

function getPanePath(pane: PaneId): string | null {
  return pane === 'left' ? currentFilePath : splitFilePath;
}

function getPaneScrollMap(pane: PaneId): Map<string, number> {
  return pane === 'left' ? scrollPositions : splitScrollPositions;
}

function getPendingLineJump(pane: PaneId): LineJumpTarget | null {
  return pane === 'left' ? pendingLineJump : splitPendingLineJump;
}

function setPendingLineJump(pane: PaneId, jump: LineJumpTarget | null) {
  if (pane === 'left') pendingLineJump = jump;
  else splitPendingLineJump = jump;
}

function getHighlightedLine(pane: PaneId): number | null {
  return pane === 'left' ? currentHighlightedLine : splitCurrentHighlightedLine;
}

function setHighlightedLine(pane: PaneId, line: number | null) {
  if (pane === 'left') currentHighlightedLine = line;
  else splitCurrentHighlightedLine = line;
}

function getFindBarForPane(pane: PaneId): FindBar | null {
  return pane === 'left' ? findBar : splitFindBar;
}

function getProgressBarForPane(pane: PaneId): HTMLElement | null {
  return pane === 'left' ? progressBar : splitProgressBar;
}

function getPaneIdForTarget(target: HTMLElement): PaneId | null {
  if (target === viewer) return 'left';
  if (splitViewer && target === splitViewer) return 'right';
  return null;
}

function formatPanePath(path: string | null): string {
  return path || 'Select a file to compare';
}

function updatePaneLabels() {
  if (leftComparePath) leftComparePath.textContent = formatPanePath(currentFilePath);
  if (rightComparePath) rightComparePath.textContent = formatPanePath(splitFilePath);
}

function updateSyncScrollButton() {
  if (!btnSyncScroll) return;
  btnSyncScroll.textContent = syncSplitScroll ? 'Sync scroll: On' : 'Sync scroll: Off';
  btnSyncScroll.setAttribute('aria-pressed', String(syncSplitScroll));
}

function setPaneProgress(pane: PaneId, pct: number) {
  getProgressBarForPane(pane)?.style.setProperty('width', `${Math.max(0, Math.min(100, pct))}%`);
}

function setActivePane(pane: PaneId) {
  activePane = splitActive ? pane : 'left';
  viewerPane.classList.toggle('compare-pane-active', splitActive && activePane === 'left');
  splitPaneEl?.classList.toggle('compare-pane-active', splitActive && activePane === 'right');
}

function toggleSyncSplitScroll() {
  syncSplitScroll = !syncSplitScroll;
  localStorage.setItem('docview.syncSplitScroll', String(syncSplitScroll));
  updateSyncScrollButton();
}

viewerPane.addEventListener('click', () => {
  if (splitActive) setActivePane('left');
});

// --- Breadcrumb (#3) ---
function updateBreadcrumb(path: string | null, mtime?: string | null) {
  if (!path) { breadcrumb.innerHTML = ''; return; }
  const parts = path.split('/');
  let html = parts.map((p, i) => {
    const isLast = i === parts.length - 1;
    return `<span class="breadcrumb-item ${isLast ? 'active' : ''}">${escapeHtml(p)}</span>`;
  }).join('<span class="breadcrumb-sep">/</span>');
  if (mtime) {
    const date = new Date(mtime);
    const fmt = date.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
    html += `<span class="breadcrumb-mtime" title="${escapeHtml(mtime)}">${fmt}</span>`;
  }
  breadcrumb.innerHTML = html;
}

// --- Tree/Source toggle ---
function initToggleButtons(container: HTMLElement) {
  container.querySelectorAll<HTMLButtonElement>('.json-toggle-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const view = btn.dataset.view;
      container.querySelectorAll('.json-toggle-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      const tree = container.querySelector('.json-view-tree') as HTMLElement;
      const source = container.querySelector('.json-view-source') as HTMLElement;
      if (tree) tree.style.display = view === 'tree' ? '' : 'none';
      if (source) source.style.display = view === 'source' ? '' : 'none';
    });
  });
}

// --- Copy button on code blocks (#4) ---
function addCopyButtons(target: HTMLElement = viewer) {
  target.querySelectorAll<HTMLElement>('.code-block, .data-view').forEach((block) => {
    if (block.querySelector('.copy-btn')) return;
    const btn = document.createElement('button');
    btn.className = 'copy-btn';
    btn.textContent = 'Copy';
    btn.addEventListener('click', () => {
      const code = block.querySelector('code');
      if (code) {
        navigator.clipboard.writeText(code.textContent || '');
        btn.textContent = 'Copied!';
        setTimeout(() => { btn.textContent = 'Copy'; }, 1500);
      }
    });
    block.style.position = 'relative';
    block.appendChild(btn);
  });
}

// --- Copy reference button on markdown headings (#13) ---
// Adds a per-heading button that copies a `path#heading` reference so a section
// can be linked/quoted elsewhere. Mirrors the hover-reveal feel of .header-anchor.
const HEADING_COPY_ICON =
  '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>';

function headingText(h: HTMLElement): string {
  const clone = h.cloneNode(true) as HTMLElement;
  clone.querySelectorAll('.header-anchor, .heading-copy-btn').forEach((el) => el.remove());
  return (clone.textContent || '').trim();
}

function addHeadingCopyButtons(target: HTMLElement, path: string) {
  target
    .querySelectorAll<HTMLElement>('.markdown-body h1, .markdown-body h2, .markdown-body h3, .markdown-body h4, .markdown-body h5, .markdown-body h6')
    .forEach((h) => {
      if (h.querySelector('.heading-copy-btn')) return;
      const text = headingText(h);
      if (!text) return;
      const ref = `${path}#${text}`;
      const btn = document.createElement('button');
      btn.className = 'heading-copy-btn';
      btn.type = 'button';
      btn.title = `Copy "${ref}"`;
      btn.setAttribute('aria-label', `Copy reference ${ref}`);
      btn.innerHTML = HEADING_COPY_ICON;
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        navigator.clipboard.writeText(ref).then(
          () => showCopyToast(`Copied: ${ref}`),
          () => showCopyToast(`Reference: ${ref}`),
        );
      });
      h.appendChild(btn);
    });
}

// --- Collapse button on code blocks ---
function setBlockCollapsed(block: HTMLElement, collapsed: boolean) {
  block.classList.toggle('collapsed', collapsed);
  const btn = block.querySelector<HTMLButtonElement>('.collapse-btn');
  if (btn) {
    btn.setAttribute('aria-expanded', String(!collapsed));
    btn.textContent = collapsed ? '▸' : '▾';
  }
}

function addCollapseButtons(target: HTMLElement = viewer) {
  target.querySelectorAll<HTMLElement>('.code-block').forEach((block) => {
    if (block.querySelector('.collapse-btn')) return;
    const btn = document.createElement('button');
    btn.className = 'collapse-btn';
    btn.type = 'button';
    btn.setAttribute('aria-label', 'Toggle code block');
    btn.setAttribute('aria-expanded', 'true');
    btn.textContent = '▾';
    btn.addEventListener('click', () => {
      setBlockCollapsed(block, !block.classList.contains('collapsed'));
    });
    block.style.position = 'relative';
    block.appendChild(btn);
  });
}

function toggleAllCodeBlocks() {
  const blocks = Array.from(document.querySelectorAll<HTMLElement>('.code-block'));
  if (blocks.length === 0) return;
  const anyExpanded = blocks.some((b) => !b.classList.contains('collapsed'));
  blocks.forEach((b) => setBlockCollapsed(b, anyExpanded));
  btnCollapseCode.setAttribute('aria-pressed', String(anyExpanded));
}

// --- Scroll position memory (#7) ---
// While the loading skeleton is shown, scrollTop has been clamped to 0 and is
// not the reader's position; recording it would erase the one to restore.
function isShowingLoadingSkeleton(target: HTMLElement): boolean {
  return Boolean(target.firstElementChild?.classList.contains('loading-skeleton'));
}

function saveScrollPosition(pane: PaneId = 'left') {
  const path = getPanePath(pane);
  const target = getPaneViewer(pane);
  if (path && target && !isShowingLoadingSkeleton(target)) {
    getPaneScrollMap(pane).set(path, target.scrollTop);
  }
}

function restoreScrollPosition(path: string, pane: PaneId = 'left') {
  const target = getPaneViewer(pane);
  const pos = getPaneScrollMap(pane).get(path);
  if (target && pos !== undefined) {
    requestAnimationFrame(() => { target.scrollTop = pos; });
  }
}

function syncScrollFrom(sourcePane: PaneId) {
  if (!splitActive || !syncSplitScroll || syncingSplitScroll) return;
  const source = getPaneViewer(sourcePane);
  const targetPane: PaneId = sourcePane === 'left' ? 'right' : 'left';
  const target = getPaneViewer(targetPane);
  if (!source || !target) return;

  const sourceMax = source.scrollHeight - source.clientHeight;
  const targetMax = target.scrollHeight - target.clientHeight;
  if (sourceMax <= 0 || targetMax <= 0) return;

  syncingSplitScroll = true;
  target.scrollTop = (source.scrollTop / sourceMax) * targetMax;
  requestAnimationFrame(() => {
    syncingSplitScroll = false;
  });
}

function handlePaneScroll(pane: PaneId) {
  const target = getPaneViewer(pane);
  if (!target) return;

  const path = getPanePath(pane);
  if (path && !isShowingLoadingSkeleton(target)) getPaneScrollMap(pane).set(path, target.scrollTop);

  const scrollHeight = target.scrollHeight - target.clientHeight;
  const pct = scrollHeight > 0 ? (target.scrollTop / scrollHeight) * 100 : 0;
  setPaneProgress(pane, pct);

  syncScrollFrom(pane);
}

viewer.addEventListener('scroll', () => handlePaneScroll('left'));

// --- URL hash routing (#9) ---
// Format: #file=<path>[&line=<N>[-<M>]] or #album=<path>[&recursive=0|1]
// or #compare=<path1>&compare=<path2>[&compare=<path3>[&compare=<path4>]]
interface ParsedHash {
  path: string | null;
  line: number | null;
  lineEnd: number | null;
  albumPath: string | null;
  albumRecursive: boolean;
  comparePaths: string[] | null;
}

function parseHash(hash: string = location.hash): ParsedHash {
  const raw = hash.startsWith('#') ? hash.slice(1) : hash;
  if (!raw) return { path: null, line: null, lineEnd: null, albumPath: null, albumRecursive: false, comparePaths: null };
  // URLSearchParams.get() already percent-decodes; do not decode again here or
  // filenames containing `%` (e.g. `100%.md`) break or throw.
  const params = new URLSearchParams(raw);

  const compareRaw = params.get('compare');
  if (compareRaw !== null) {
    const compareValues = params.getAll('compare').filter((p) => p.length > 0);
    const comparePaths = compareValues.length >= 2
      ? compareValues
      : compareRaw.split(',').filter((p) => p.length > 0);
    if (comparePaths.length >= 2) {
      return { path: null, line: null, lineEnd: null, albumPath: null, albumRecursive: false, comparePaths };
    }
  }

  const albumPath = params.get('album');
  if (albumPath !== null) {
    return {
      path: null,
      line: null,
      lineEnd: null,
      albumPath,
      albumRecursive: params.get('recursive') === '1',
      comparePaths: null,
    };
  }
  const path = params.get('file');
  const lineStr = params.get('line');
  let line: number | null = null;
  let lineEnd: number | null = null;
  if (lineStr) {
    const m = lineStr.match(/^(\d+)(?:-(\d+))?$/);
    if (m) {
      line = parseInt(m[1], 10);
      if (m[2]) {
        lineEnd = parseInt(m[2], 10);
        if (lineEnd < line) [line, lineEnd] = [lineEnd, line];
      }
    }
  }
  if (line !== null && (!Number.isSafeInteger(line) || line < 1 || (lineEnd !== null && (!Number.isSafeInteger(lineEnd) || lineEnd < 1)))) {
    line = null;
    lineEnd = null;
  }
  return { path, line, lineEnd, albumPath: null, albumRecursive: false, comparePaths: null };
}

function buildAlbumHash(albumPath: string, recursive: boolean): string {
  let h = `#album=${encodeURIComponent(albumPath)}`;
  if (recursive) h += '&recursive=1';
  return h;
}

function buildCompareHash(paths: string[]): string {
  const params = new URLSearchParams();
  paths.forEach((path) => params.append('compare', path));
  return `#${params.toString()}`;
}

function sameStringArray(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

function buildHash(path: string | null, line?: number | null, lineEnd?: number | null): string {
  if (!path) return '';
  let h = `#file=${encodeURIComponent(path)}`;
  if (line != null) {
    h += `&line=${line}`;
    if (lineEnd != null && lineEnd !== line) h += `-${lineEnd}`;
  }
  return h;
}

function updateHash(path: string | null, line?: number | null, lineEnd?: number | null) {
  if (path) {
    history.replaceState(null, '', buildHash(path, line, lineEnd));
  } else {
    history.replaceState(null, '', location.pathname + location.search);
  }
}

function openFileLocation(path: string, line: number | null = null, lineEnd: number | null = null, pane: PaneId = 'left') {
  if (pane === 'right' && splitActive && splitViewer) {
    if (line != null) {
      setPendingLineJump('right', { line, lineEnd });
      if (path === splitFilePath) {
        if (scrollToLine(line, lineEnd, splitViewer, 'right')) setPendingLineJump('right', null);
        return;
      }
      void loadIntoSplit(path);
      return;
    }

    setPendingLineJump('right', null);
    if (path !== splitFilePath) void loadIntoSplit(path);
    return;
  }

  if (line != null) {
    setPendingLineJump('left', { line, lineEnd });
    updateHash(path, line, lineEnd);

    if (path === currentFilePath) {
      if (scrollToLine(line, lineEnd, viewer, 'left')) setPendingLineJump('left', null);
      return;
    }

    void loadServerFile(path);
    return;
  }

  setPendingLineJump('left', null);
  updateHash(path, null, null);
  if (path !== currentFilePath) void loadServerFile(path);
}

// --- Line jump (URL hash #file=...&line=N[-M]) ---
// Tracks the line requested by URL hash. Consumed (and cleared) after rendering.
let pendingLineJump: LineJumpTarget | null = null;

function clearLineHighlights(target: HTMLElement = viewer) {
  target.querySelectorAll('.line-highlighted').forEach((el) => el.classList.remove('line-highlighted'));
}

function highlightLines(start: number, end: number | null, target: HTMLElement = viewer) {
  clearLineHighlights(target);
  const last = end ?? start;
  target.querySelectorAll<HTMLElement>('.line-row[data-line], tr[data-line]').forEach((el) => {
    const line = Number(el.dataset.line);
    if (line >= start && line <= last) el.classList.add('line-highlighted');
  });
}

function scrollToLine(line: number, lineEnd: number | null, target: HTMLElement = viewer, pane: PaneId = 'left') {
  const el = target.querySelector(`.line-row[data-line="${line}"], tr[data-line="${line}"]`) as HTMLElement | null;
  if (!el) return false;
  highlightLines(line, lineEnd, target);
  setHighlightedLine(pane, line);
  // Center in view; fall back to scrollIntoView for robustness.
  requestAnimationFrame(() => {
    el.scrollIntoView({ block: 'center', behavior: 'auto' });
  });
  return true;
}

function showCopyToast(message: string) {
  const existing = document.getElementById('copy-toast');
  if (existing) existing.remove();
  const toast = document.createElement('div');
  toast.id = 'copy-toast';
  toast.className = 'copy-toast';
  toast.textContent = message;
  document.body.appendChild(toast);
  requestAnimationFrame(() => toast.classList.add('copy-toast-visible'));
  setTimeout(() => {
    toast.classList.remove('copy-toast-visible');
    setTimeout(() => toast.remove(), 250);
  }, 1600);
}

// --- Table row jump (CSV/JSONL "行へ移動" toolbar input) ---
// Reuses the line-jump machinery: table rows carry `data-line="<rowNumber>"`,
// so scrollToLine highlights + centers the requested row.
function jumpToTableRow(input: HTMLInputElement) {
  const n = parseInt(input.value, 10);
  if (!Number.isFinite(n)) return;
  const maxRow = parseInt(input.max || '', 10);
  const clamped = Math.max(1, Number.isFinite(maxRow) ? Math.min(n, maxRow) : n);
  let target: HTMLElement = viewer;
  let pane: PaneId = 'left';
  if (splitViewer && splitViewer.contains(input)) {
    target = splitViewer;
    pane = 'right';
  }
  if (!scrollToLine(clamped, null, target, pane)) {
    showCopyToast(`行 ${clamped} が見つかりません`);
  }
}

function initTableRowJump() {
  document.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest('.csv-row-jump-btn');
    if (!btn) return;
    const input = btn
      .closest('.csv-row-jump')
      ?.querySelector('.csv-row-jump-input') as HTMLInputElement | null;
    if (input) jumpToTableRow(input);
  });
  document.addEventListener('keydown', (e) => {
    const t = e.target as HTMLElement;
    if (!t.classList.contains('csv-row-jump-input') || e.key !== 'Enter') return;
    e.preventDefault();
    jumpToTableRow(t as HTMLInputElement);
  });
}

async function copyLinkToLine(pane: PaneId, line: number, lineEnd: number | null) {
  const path = getPanePath(pane);
  if (!path) return;
  if (pane === 'left') updateHash(path, line, lineEnd);
  const url = `${location.origin}${location.pathname}${buildHash(path, line, lineEnd)}`;
  try {
    await navigator.clipboard.writeText(url);
    const label = lineEnd != null && lineEnd !== line
      ? `Copied link to lines ${line}–${lineEnd}`
      : `Copied link to line ${line}`;
    showCopyToast(label);
  } catch {
    showCopyToast(`Link: ${url}`);
  }
}

function handleLineNumClick(e: Event, pane: PaneId) {
  const t = e.target as HTMLElement;
  const el = t.closest('[data-line]') as HTMLElement | null;
  if (!el) return;
  // Only line-num spans (source view) and log-line-num cells (log table) are clickable.
  if (!el.classList.contains('line-num') && !el.classList.contains('log-line-num')) return;
  const line = parseInt(el.dataset.line || '', 10);
  if (!Number.isFinite(line)) return;
  e.preventDefault();

  const mouseEvt = e as MouseEvent;
  const shift = mouseEvt.shiftKey;
  const target = getPaneViewer(pane);
  const highlightedLine = getHighlightedLine(pane);
  if (!target) return;

  if (shift && highlightedLine != null && highlightedLine !== line) {
    const start = Math.min(highlightedLine, line);
    const end = Math.max(highlightedLine, line);
    highlightLines(start, end, target);
    void copyLinkToLine(pane, start, end);
  } else {
    highlightLines(line, null, target);
    setHighlightedLine(pane, line);
    void copyLinkToLine(pane, line, null);
  }
}

function handleLineNumKey(e: KeyboardEvent, pane: PaneId) {
  if (e.key !== 'Enter' && e.key !== ' ') return;
  const t = e.target as HTMLElement;
  if (!t.classList.contains('line-num') && !t.classList.contains('log-line-num')) return;
  e.preventDefault();
  handleLineNumClick(e, pane);
}

function handleLaravelExpand(e: Event): boolean {
  const t = e.target as HTMLElement;
  const btn = t.closest('.laravel-expand') as HTMLElement | null;
  if (!btn) return false;
  const row = btn.closest('.laravel-row') as HTMLElement | null;
  if (!row) return false;
  e.preventDefault();
  e.stopPropagation();
  const rowIdx = row.dataset.row;
  const tbody = row.parentElement;
  if (!tbody || rowIdx == null) return true;
  const detail = tbody.querySelector(
    `.laravel-row-detail[data-row="${rowIdx}"]`
  ) as HTMLElement | null;
  if (!detail) return true;
  const expanded = row.classList.toggle('expanded');
  detail.hidden = !expanded;
  btn.setAttribute('aria-expanded', expanded ? 'true' : 'false');
  return true;
}

function bindLineInteractions(target: HTMLElement, pane: PaneId) {
  target.addEventListener('click', (e) => {
    if (handleLaravelExpand(e)) return;
    handleLineNumClick(e, pane);
  });
  target.addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ' ') && (e.target as HTMLElement).classList?.contains('laravel-expand')) {
      handleLaravelExpand(e);
      return;
    }
    handleLineNumKey(e, pane);
  });
}

// Delegated line-number click handler on the viewer.
bindLineInteractions(viewer, 'left');

// Resolve URI-encoded Markdown resources against the current document directory.
function resolveDocumentResource(href: string, currentPath: string): { path: string; heading: string } | null {
  if (/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(href)) return null;
  try {
    const base = currentPath.split('/').map(encodeURIComponent).join('/');
    const url = new URL(href, `https://docview.invalid/${base}`);
    return { path: decodeURIComponent(url.pathname.slice(1)), heading: decodeURIComponent(url.hash.slice(1)) };
  } catch { return null; }
}

const pendingHeadings = new Map<PaneId, { path: string; heading: string; seq: number }>();

// --- Relative link navigation (#10) ---
function interceptRelativeLinks(currentPath: string, target: HTMLElement = viewer, pane: PaneId = 'left') {
  target.querySelectorAll<HTMLAnchorElement>('a[href]').forEach((a) => {
    const href = a.getAttribute('href');
    if (!href) return;
    if (href.startsWith('#')) {
      // Shared DocView links are application routes, handled by hashchange.
      // Require a `key=` pair: heading ids such as `#file` or `#album` are
      // in-page anchors, and generated ids never contain `=`.
      const params = new URLSearchParams(href.slice(1));
      if (href.includes('=') && (params.has('file') || params.has('album') || params.has('compare'))) return;
      a.addEventListener('click', (e) => {
        if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        if (href === '#') { target.scrollTop = 0; return; }
        try { target.querySelector(`#${CSS.escape(decodeURIComponent(href.slice(1)))}`)?.scrollIntoView({ block: 'start' }); } catch { /* ignore malformed fragments */ }
      });
      return;
    }
    if (/^https?:\/\//i.test(currentPath)) {
      try { a.href = new URL(href, currentPath).href; } catch { /* leave invalid links unchanged */ }
      return;
    }
    const resource = resolveDocumentResource(href, currentPath);
    if (!resource) return;
    a.addEventListener('click', (e) => {
      if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      e.preventDefault();
      const previousPath = getPanePath(pane);
      pendingHeadings.delete(pane);
      openFileLocation(resource.path, null, null, pane);
      if (resource.heading) {
        const heading = previousPath === resource.path
          ? target.querySelector(`#${CSS.escape(resource.heading)}`) : null;
        if (heading) heading.scrollIntoView({ block: 'start' });
        else pendingHeadings.set(pane, { ...resource, seq: pane === 'left' ? leftLoadSeq : rightLoadSeq });
      }
    });
  });
}

// --- Rendering ---
function renderContent(content: string, path: string, target: HTMLElement = viewer, sourceUrl?: string) {
  const pane = getPaneIdForTarget(target) ?? 'left';
  // Replacing the viewer's innerHTML below detaches any nodes the find bar
  // holds Ranges into, leaving it pointing at stale content. Close it first.
  getFindBarForPane(pane)?.close();
  const type = detectFileType(path);
  const secretSafe = isSecretSafeModeEnabled();
  const displayContent = secretSafe ? maskSecrets(content) : content;
  document.documentElement.classList.toggle('secret-safe-mode', secretSafe);

  if (target === viewer) refreshSlidesButton(null);

  switch (type) {
    case 'markdown': {
      const mdExt = (path.split('.').pop() || 'md').toUpperCase();
      const mdSource = hljs.getLanguage('markdown')
        ? hljs.highlight(displayContent, { language: 'markdown' }).value
        : escapeHtml(displayContent);
      target.innerHTML = `
        <div class="json-view-toggle">
          <button class="json-toggle-btn active" data-view="tree">Preview</button>
          <button class="json-toggle-btn" data-view="source">Source</button>
        </div>
        <div class="json-view-tree markdown-body">${renderMarkdown(displayContent)}</div>
        <div class="json-view-source" style="display:none"><div class="data-view"><span class="data-lang">${mdExt}</span><pre class="hljs"><code>${mdSource}</code></pre></div></div>`;
      initToggleButtons(target);
      renderMermaidDiagrams(target);
      renderExternalDiagrams(target);
      fixRelativeImages(sourceUrl ?? path, target);
      if (target === viewer) {
        toc.update();
        toc.loadBacklinks(path);
        if (!sourceUrl && /\.(?:md|markdown|mdx)$/i.test(path)) void toc.loadBrokenLinks(path);
      }
      interceptRelativeLinks(sourceUrl ?? path, target, pane);
      addHeadingCopyButtons(target, path);
      if (target === viewer) refreshSlidesButton(displayContent);
      break;
    }

    case 'mermaid': {
      const id = `mmd-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const escapedSource = escapeHtml(displayContent);
      target.innerHTML = `
        <div class="json-view-toggle">
          <button class="json-toggle-btn active" data-view="tree">Diagram</button>
          <button class="json-toggle-btn" data-view="source">Source</button>
        </div>
        <div class="json-view-tree"><div class="mermaid-container"><div class="mermaid-label">Diagram</div><pre class="mermaid" id="${id}">${escapedSource}</pre></div></div>
        <div class="json-view-source" style="display:none"><div class="data-view"><span class="data-lang">MERMAID</span><pre class="hljs"><code>${escapedSource}</code></pre></div></div>`;
      initToggleButtons(target);
      renderMermaidDiagrams(target);
      if (target === viewer) toc.clear();
      break;
    }

    case 'data': {
      if (path.endsWith('.json')) {
        const treeHtml = renderJsonTree(content, secretSafe ? maskSecretValue : undefined);
        if (treeHtml) {
          let prettyJson: string;
          try { prettyJson = JSON.stringify(JSON.parse(content), null, 2); } catch { prettyJson = content; }
          const lang = 'json';
          const sourceJson = secretSafe ? maskSecrets(prettyJson) : prettyJson;
          const highlighted = hljs.highlight(sourceJson, { language: lang }).value;
          target.innerHTML = `
            <div class="json-view-toggle">
              <button class="json-toggle-btn active" data-view="tree">Tree</button>
              <button class="json-toggle-btn" data-view="source">Source</button>
            </div>
            <div class="json-view-tree">${treeHtml}</div>
            <div class="json-view-source" style="display:none"><div class="data-view"><span class="data-lang">JSON</span><pre class="hljs"><code>${highlighted}</code></pre></div></div>`;
          initToggleButtons(target);
        } else {
          renderHighlighted(content, path, target);
        }
      } else if (path.endsWith('.yaml') || path.endsWith('.yml')) {
        // Build the tree from the masked document too: an alias (`other: *pw`)
        // would otherwise resolve to the secret behind a masked anchor.
        const treeSource = secretSafe ? maskYamlSecrets(content, { maskKeys: false }) : content;
        const treeHtml = renderYamlTree(treeSource, secretSafe ? maskSecretValue : undefined);
        if (treeHtml) {
          const highlighted = hljs.highlight(secretSafe ? maskYamlSecrets(content) : content, { language: 'yaml' }).value;
          target.innerHTML = `
            <div class="json-view-toggle">
              <button class="json-toggle-btn active" data-view="tree">Tree</button>
              <button class="json-toggle-btn" data-view="source">Source</button>
            </div>
            <div class="json-view-tree">${treeHtml}</div>
            <div class="json-view-source" style="display:none"><div class="data-view"><span class="data-lang">YAML</span><pre class="hljs"><code>${highlighted}</code></pre></div></div>`;
          initToggleButtons(target);
        } else {
          renderHighlighted(content, path, target);
        }
      } else {
        renderHighlighted(content, path, target);
      }
      if (target === viewer) toc.clear();
      break;
    }

    case 'csv': {
      const tableHtml = renderCsvTable(content, path, secretSafe ? maskSecretValue : undefined);
      const ext = path.split('.').pop()?.toUpperCase() || 'CSV';
      const escaped = escapeHtml(secretSafe ? maskCsvSecrets(content) : content);
      target.innerHTML = `
        <div class="json-view-toggle">
          <button class="json-toggle-btn active" data-view="tree">Table</button>
          <button class="json-toggle-btn" data-view="source">Source</button>
        </div>
        <div class="json-view-tree">${tableHtml}</div>
        <div class="json-view-source" style="display:none"><div class="data-view"><span class="data-lang">${ext}</span><pre class="hljs"><code>${escaped}</code></pre></div></div>`;
      initToggleButtons(target);
      if (target === viewer) toc.clear();
      break;
    }

    case 'jsonl': {
      const tableHtml = renderJsonlTable(content, path, secretSafe ? maskSecretValue : undefined);
      const escaped = escapeHtml(displayContent);
      target.innerHTML = `
        <div class="json-view-toggle">
          <button class="json-toggle-btn active" data-view="tree">Table</button>
          <button class="json-toggle-btn" data-view="source">Source</button>
        </div>
        <div class="json-view-tree">${tableHtml}</div>
        <div class="json-view-source" style="display:none"><div class="data-view"><span class="data-lang">JSONL</span><pre class="hljs"><code>${escaped}</code></pre></div></div>`;
      initToggleButtons(target);
      if (target === viewer) toc.clear();
      break;
    }

    case 'log': {
      const tableHtml = renderLogTable(content, path, secretSafe ? maskSecretValue : undefined);
      if (tableHtml) {
        const escaped = escapeHtml(displayContent);
        target.innerHTML = `
          <div class="json-view-toggle">
            <button class="json-toggle-btn active" data-view="tree">Table</button>
            <button class="json-toggle-btn" data-view="source">Source</button>
          </div>
          <div class="json-view-tree">${tableHtml}</div>
          <div class="json-view-source" style="display:none"><div class="data-view"><span class="data-lang">LOG</span><pre class="hljs"><code>${escaped}</code></pre></div></div>`;
        initToggleButtons(target);
      } else {
        // Not a recognized access log format — render as plain text
        renderHighlighted(content, path, target);
      }
      if (target === viewer) toc.clear();
      break;
    }

    case 'cron': {
      const tableHtml = renderCronTable(content, path, secretSafe ? maskSecretValue : undefined);
      const escaped = escapeHtml(displayContent);
      target.innerHTML = `
        <div class="json-view-toggle">
          <button class="json-toggle-btn active" data-view="tree">Preview</button>
          <button class="json-toggle-btn" data-view="source">Source</button>
        </div>
        <div class="json-view-tree">${tableHtml}</div>
        <div class="json-view-source" style="display:none"><div class="data-view"><span class="data-lang">CRONTAB</span><pre class="hljs"><code>${escaped}</code></pre></div></div>`;
      initToggleButtons(target);
      if (target === viewer) toc.clear();
      break;
    }

    case 'html': {
      const htmlExt = (path.split('.').pop() || 'html').toUpperCase();
      const htmlSource = hljs.getLanguage('xml')
        ? hljs.highlight(displayContent, { language: 'xml' }).value
        : escapeHtml(displayContent);
      target.innerHTML = renderHtmlView(displayContent, htmlExt, htmlSource, sourceUrl ?? path);
      initToggleButtons(target);
      if (target === viewer) toc.clear();
      break;
    }

    case 'office':
      void renderOfficeUnsupported(path, target);
      break;

    case 'pdf':
      void renderPdf(path, target);
      break;

    case 'config':
      renderHighlighted(content, path, target);
      if (target === viewer) toc.clear();
      break;

    default:
      target.innerHTML = `<pre class="hljs"><code>${escapeHtml(displayContent)}</code></pre>`;
      if (target === viewer) toc.clear();
  }

  const heading = pendingHeadings.get(pane);
  const hasPendingHeading = heading?.path === path && isCurrentPaneLoad(pane, heading.seq, target);
  if (hasPendingHeading) {
    pendingHeadings.delete(pane);
    requestAnimationFrame(() => {
      if (isCurrentPaneLoad(pane, heading.seq, target)) target.querySelector(`#${CSS.escape(heading.heading)}`)?.scrollIntoView({ block: 'start' });
    });
  }
  addCopyButtons(target);
  addCollapseButtons(target);
  initImageZoom(target);
  const lineJump = getPendingLineJump(pane);
  if (lineJump) {
    const { line, lineEnd } = lineJump;
    setPendingLineJump(pane, null);
    scrollToLine(line, lineEnd, target, pane);
  } else {
    if (!hasPendingHeading) restoreScrollPosition(path, pane);
  }
}

function renderHighlighted(content: string, path: string, target: HTMLElement = viewer) {
  const source = isSecretSafeModeEnabled() ? maskSecrets(content) : content;
  const lang = langFromExt(path);
  const ext = path.split('.').pop()?.toUpperCase() || '';
  let highlighted: string;
  if (hljs.getLanguage(lang)) {
    highlighted = hljs.highlight(source, { language: lang }).value;
  } else {
    highlighted = hljs.highlightAuto(source).value;
  }
  const lines = highlighted.split('\n');
  const numbered = lines.map((line, i) => {
    const n = i + 1;
    return `<span class="line-row" data-line="${n}"><span class="line-num" data-line="${n}" role="button" tabindex="0" title="Click to copy link to line ${n} (Shift+Click for range)">${n}</span><span class="line-content">${line}</span></span>`;
  }).join('\n');
  target.innerHTML = `<div class="data-view"><span class="data-lang">${ext}</span><pre class="hljs has-line-nums"><code>${numbered}</code></pre></div>`;
}

function formatFileSize(size: number | null | undefined): string {
  if (typeof size !== 'number' || !Number.isFinite(size) || size < 0) return '';
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(size < 10 * 1024 ? 1 : 0)} KB`;
  if (size < 1024 * 1024 * 1024) return `${(size / (1024 * 1024)).toFixed(size < 10 * 1024 * 1024 ? 1 : 0)} MB`;
  return `${(size / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}

function officeKind(path: string): 'Excel' | 'PowerPoint' | 'Numbers' | 'Pages' | 'Keynote' | 'Office' {
  const ext = getExt(path);
  if (ext === '.xls' || ext === '.xlsx') return 'Excel';
  if (ext === '.ppt' || ext === '.pptx') return 'PowerPoint';
  if (ext === '.numbers') return 'Numbers';
  if (ext === '.pages') return 'Pages';
  if (ext === '.key') return 'Keynote';
  return 'Office';
}

async function renderOfficeUnsupported(path: string, target: HTMLElement = viewer, options: { localFile?: File; remote?: boolean } = {}) {
  const pane = getPaneIdForTarget(target) ?? 'left';
  const seq = pane === 'left' ? leftLoadSeq : rightLoadSeq;
  const kind = officeKind(path);
  const ext = getExt(path).replace('.', '').toUpperCase();
  let sizeText = '';
  let mtime: string | null = null;
  let isDirectory = false;

  if (options.localFile) {
    sizeText = formatFileSize(options.localFile.size);
  } else if (!options.remote) {
    try {
      const metaRes = await fetch(`/api/file/meta?path=${encodeURIComponent(path)}`);
      if (metaRes.ok) {
        const meta = await metaRes.json();
        sizeText = formatFileSize(meta.size);
        mtime = meta.mtime ?? null;
        isDirectory = Boolean(meta.isDirectory);
      }
    } catch { /* ignore */ }
  }

  if (!isCurrentPaneLoad(pane, seq, target)) return;
  if (target === viewer) updateBreadcrumb(path, mtime);

  const canOpenInApp = !options.remote && !options.localFile;
  const downloadUrl = options.remote || options.localFile || isDirectory
    ? ''
    : `/api/raw/${encodeURIComponent(path)}`;
  const openAction = canOpenInApp
    ? '<button class="office-preview-action office-preview-open-app" type="button">アプリで開く</button>'
    : '';
  const downloadAction = downloadUrl
    ? `<a class="office-preview-action" href="${downloadUrl}" download="${escapeHtml(path.split('/').pop() || path)}">ダウンロード</a>`
    : '';
  const actions = openAction || downloadAction
    ? `<div class="office-preview__actions">
        ${openAction}
        ${downloadAction}
      </div>`
    : '';

  target.innerHTML = `
    <div class="office-preview" role="region" aria-label="${kind} preview unavailable">
      <div class="office-preview__badge">${escapeHtml(ext || kind)}</div>
      <h2>${escapeHtml(kind)} ファイル</h2>
      <p>このブラウザ内の WebView では ${escapeHtml(kind)} ファイルを直接プレビューできません。</p>
      <p class="office-preview__detail">Office / iWork ファイルは独自のバイナリ形式またはパッケージ形式で、DocView は外部変換サービスや Office 実行環境を使わずにローカル表示します。</p>
      <dl class="office-preview__meta">
        <div><dt>File</dt><dd>${escapeHtml(path)}</dd></div>
        ${sizeText ? `<div><dt>Size</dt><dd>${escapeHtml(sizeText)}</dd></div>` : ''}
      </dl>
      ${actions}
    </div>`;
  target.querySelector<HTMLButtonElement>('.office-preview-open-app')?.addEventListener('click', () => {
    void openInApp(path);
  });
  if (target === viewer) toc.clear();
  setPendingLineJump(pane, null);
}

// PDF: delegate rendering to the browser's built-in viewer via a same-origin
// iframe. Server files stream from /api/file (Range-capable); remote and
// drag-and-dropped files are shown from a blob: URL (CSP frame-src allows it).
async function renderPdf(path: string, target: HTMLElement = viewer, options: { src?: string; localFile?: File; remote?: boolean } = {}) {
  const pane = getPaneIdForTarget(target) ?? 'left';
  const seq = pane === 'left' ? leftLoadSeq : rightLoadSeq;
  const isServerFile = !options.remote && !options.localFile;
  const src = options.src ?? `/api/file?path=${encodeURIComponent(path)}`;
  const fileName = path.split('/').pop() || path;

  if (target === viewer && isServerFile) {
    try {
      const headRes = await fetch(src, { method: 'HEAD' });
      if (!isCurrentPaneLoad(pane, seq, target)) return;
      updateBreadcrumb(path, headRes.headers.get('X-File-Mtime'));
    } catch { /* ignore */ }
  }

  if (!isCurrentPaneLoad(pane, seq, target)) return;
  const actions = [
    `<a class="pdf-view__action" href="${escapeHtml(src)}" target="_blank" rel="noopener">新しいタブで開く</a>`,
    isServerFile ? '<button class="pdf-view__action pdf-view-open-app" type="button">アプリで開く</button>' : '',
    isServerFile ? `<a class="pdf-view__action" href="/api/raw/${encodeURIComponent(path)}" download="${escapeHtml(fileName)}">ダウンロード</a>` : '',
  ].join('');

  target.innerHTML = `
    <div class="pdf-view">
      <div class="pdf-view__toolbar">
        <span class="pdf-view__name">${escapeHtml(path)}</span>
        <div class="pdf-view__actions">${actions}</div>
      </div>
      <iframe class="pdf-view__frame" src="${escapeHtml(src)}" title="${escapeHtml(fileName)}"></iframe>
      <p class="pdf-view__fallback">PDF が表示されない場合は「新しいタブで開く」または「アプリで開く」を使用してください。</p>
    </div>`;
  target.querySelector<HTMLButtonElement>('.pdf-view-open-app')?.addEventListener('click', () => {
    void openInApp(path);
  });
  if (target === viewer) toc.clear();
  setPendingLineJump(pane, null);
}

async function renderVideo(path: string, target: HTMLElement = viewer, src?: string) {
  const url = src ?? `/api/file?path=${encodeURIComponent(path)}`;
  // Single-file mode: just show a controlled <video> inline. The album-style
  // Lightbox (with prev/next nav) is reserved for gallery openings.
  target.innerHTML = `<div class="video-view">
    <video class="video-view__player"
           src="${url}"
           controls
           preload="metadata"
           playsinline></video>
    <p class="image-caption">${escapeHtml(path)}</p>
  </div>`;
  const v = target.querySelector<HTMLVideoElement>('.video-view__player');
  v?.addEventListener('error', () => {
    if (!v.parentElement) return;
    v.parentElement.insertAdjacentHTML(
      'beforeend',
      `<div class="video-view__error">この動画はこのブラウザで再生できないコーデックの可能性があります。${escapeHtml(path).endsWith('.mov') ? ' (.mov は QuickTime コンテナ依存)' : ''}</div>`,
    );
  });
}

async function renderImage(path: string) {
  const seq = leftLoadSeq;
  const url = `/api/file?path=${encodeURIComponent(path)}`;
  if (path.toLowerCase().endsWith('.svg')) {
    try {
      const res = await fetch(url);
      if (seq !== leftLoadSeq) return;
      if (!res.ok) {
        showError(`Failed to load: ${path} (${res.status})`);
        return;
      }
      const svgText = await res.text();
      if (seq !== leftLoadSeq) return;
      const cleanSvg = DOMPurify.sanitize(svgText, { USE_PROFILES: { html: true, svg: true, svgFilters: true }, ADD_TAGS: ['use', 'foreignObject'] });
      viewer.innerHTML = `<div class="image-view"><div class="svg-container">${cleanSvg}</div><p class="image-caption">${escapeHtml(path)}</p></div>`;
      const svgEl = viewer.querySelector('.svg-container svg') as SVGElement | null;
      if (svgEl) {
        svgEl.setAttribute('width', '100%');
        svgEl.removeAttribute('height');
        svgEl.style.maxHeight = '85vh';
      }
      initImageZoom(viewer);
      imageMetaPanel.mount(path);
    } catch {
      if (seq === leftLoadSeq) showError(`Connection error loading: ${path}`);
    }
    return;
  }
  viewer.innerHTML = `<div class="image-view"><img src="${url}" alt="${escapeHtml(path)}" /><p class="image-caption">${escapeHtml(path)}</p></div>`;
  initImageZoom(viewer);
  imageMetaPanel.mount(path);
}

// Relative images in Markdown (#5)
function fixRelativeImages(currentPath: string, target: HTMLElement = viewer) {
  target.querySelectorAll<HTMLImageElement>('img[src]').forEach((img) => {
    const src = img.getAttribute('src') || '';
    if (!src) return;
    if (/^https?:\/\//i.test(currentPath)) {
      try { img.src = new URL(src, currentPath).href; } catch { /* leave invalid sources unchanged */ }
      return;
    }
    if (src.startsWith('/api/')) return;
    const resource = resolveDocumentResource(src, currentPath);
    if (!resource) return;
    img.src = `/api/file?path=${encodeURIComponent(resource.path)}`;
  });
}

// Text size (#6)
function parseStoredFontSize(raw: string | null): number | null {
  if (raw === null || !/^(?:0|[1-9]\d*)$/.test(raw)) return null;

  const value = Number(raw);
  if (!Number.isSafeInteger(value) || String(value) !== raw) return null;
  if (value < FONT_SIZE_MIN || value > FONT_SIZE_MAX) return null;
  if ((value - FONT_SIZE_MIN) % FONT_SIZE_STEP !== 0) return null;
  return value;
}

function removeStoredFontSize(): void {
  try {
    window.localStorage.removeItem(FONT_SIZE_STORAGE_KEY);
  } catch {
    // Storage is optional; keep the in-memory preference when access is unavailable.
  }
}

function loadFontSize(): number {
  try {
    const raw = window.localStorage.getItem(FONT_SIZE_STORAGE_KEY);
    const parsed = parseStoredFontSize(raw);
    if (parsed !== null) return parsed;
    if (raw !== null) removeStoredFontSize();
  } catch {
    // Storage is optional; the safe default keeps rendering available.
  }
  return FONT_SIZE_DEFAULT;
}

function persistFontSize(value: number): void {
  try {
    window.localStorage.setItem(FONT_SIZE_STORAGE_KEY, String(value));
  } catch {
    // Storage is optional; the current page still keeps the selected value.
  }
}

function normalizeFontSize(value: number): number {
  if (!Number.isFinite(value)) return FONT_SIZE_DEFAULT;
  const clamped = Math.min(FONT_SIZE_MAX, Math.max(FONT_SIZE_MIN, value));
  return FONT_SIZE_MIN + Math.round((clamped - FONT_SIZE_MIN) / FONT_SIZE_STEP) * FONT_SIZE_STEP;
}

function applyFontSize(): void {
  workspace.style.setProperty('--docview-font-scale', String(fontSizePercent / 100));
}

function updateFontSizeControls(statusMode: FontSizeUpdateOptions['statusMode']): void {
  const current = `${fontSizePercent}%`;
  btnFontSize?.setAttribute('aria-label', `Text size: ${current}`);
  if (fontSizeSlider) {
    fontSizeSlider.min = String(FONT_SIZE_MIN);
    fontSizeSlider.max = String(FONT_SIZE_MAX);
    fontSizeSlider.step = String(FONT_SIZE_STEP);
    fontSizeSlider.value = String(fontSizePercent);
    fontSizeSlider.setAttribute('aria-valuenow', String(fontSizePercent));
    fontSizeSlider.setAttribute('aria-valuetext', current);
  }
  if (fontSizeOutput) fontSizeOutput.textContent = current;
  if (btnFontSizeDecrease) btnFontSizeDecrease.disabled = fontSizePercent === FONT_SIZE_MIN;
  if (btnFontSizeIncrease) btnFontSizeIncrease.disabled = fontSizePercent === FONT_SIZE_MAX;
  const statusText = `Text size ${current}`;
  if (fontSizeStatus && statusMode !== 'preserve' && fontSizeStatus.textContent !== statusText) {
    if (statusMode === 'sync') fontSizeStatus.setAttribute('aria-live', 'off');
    fontSizeStatus.textContent = statusText;
    if (statusMode === 'sync') {
      queueMicrotask(() => fontSizeStatus.setAttribute('aria-live', 'polite'));
    }
  }
}

function setFontSize(
  value: number,
  options: FontSizeUpdateOptions = { persist: true, statusMode: 'announce' },
): void {
  const next = normalizeFontSize(value);
  const changed = next !== fontSizePercent;
  fontSizePercent = next;
  applyFontSize();
  const statusMode = options.statusMode === 'sync'
    ? 'sync'
    : changed ? options.statusMode : 'preserve';
  updateFontSizeControls(statusMode);
  if (options.persist) persistFontSize(fontSizePercent);
}

function changeFontSize(delta: number): void {
  setFontSize(fontSizePercent + delta);
}

function setFontSizePopoverOpen(open: boolean, restoreFocus = false): void {
  if (!fontSizePopover || !btnFontSize) return;
  if (open) setThemeMenuOpen(false);
  fontSizePopover.hidden = !open;
  btnFontSize.setAttribute('aria-expanded', open ? 'true' : 'false');
  if (open) fontSizeSlider?.focus();
  else if (restoreFocus) btnFontSize.focus();
}

// Word wrap toggle (#7)
function toggleWordWrap() {
  wordWrap = !wordWrap;
  viewer.classList.toggle('word-wrap', wordWrap);
  splitViewer?.classList.toggle('word-wrap', wordWrap);
}

// Slide mode (#9) — split by --- and present
function enterSlideMode() {
  if (!currentFilePath || detectFileType(currentFilePath) !== 'markdown') return;
  const slides = viewer.innerHTML.split(/<hr\s*\/?>/gi).filter((s) => s.trim());
  if (slides.length < 2) return;

  let idx = 0;
  const overlay = document.createElement('div');
  overlay.className = 'slide-overlay';

  function renderSlide() {
    overlay.innerHTML = `
      <div class="slide-container">
        <div class="slide-content markdown-body">${slides[idx]}</div>
        <div class="slide-nav">
          <span class="slide-counter">${idx + 1} / ${slides.length}</span>
          <div class="slide-buttons">
            <button class="slide-btn" id="slide-prev" ${idx === 0 ? 'disabled' : ''}>&#8592; Prev</button>
            <button class="slide-btn" id="slide-next" ${idx === slides.length - 1 ? 'disabled' : ''}>Next &#8594;</button>
            <button class="slide-btn slide-exit" id="slide-exit">Exit</button>
          </div>
        </div>
      </div>`;
    overlay.querySelector('#slide-prev')?.addEventListener('click', () => { if (idx > 0) { idx--; renderSlide(); } });
    overlay.querySelector('#slide-next')?.addEventListener('click', () => { if (idx < slides.length - 1) { idx++; renderSlide(); } });
    overlay.querySelector('#slide-exit')?.addEventListener('click', () => { overlay.remove(); document.removeEventListener('keydown', keyHandler); });
  }

  renderSlide();
  document.body.appendChild(overlay);

  const keyHandler = (e: KeyboardEvent) => {
    if (!document.body.contains(overlay)) { document.removeEventListener('keydown', keyHandler); return; }
    if (e.key === 'ArrowRight' || e.key === ' ') { e.preventDefault(); if (idx < slides.length - 1) { idx++; renderSlide(); } }
    if (e.key === 'ArrowLeft') { e.preventDefault(); if (idx > 0) { idx--; renderSlide(); } }
    if (e.key === 'Escape') { overlay.remove(); document.removeEventListener('keydown', keyHandler); }
  };
  document.addEventListener('keydown', keyHandler);
}

// --- Marp slides ---
// A markdown file whose front matter declares `marp: true` is presented as real
// Marp slides (themes + directives, via @marp-core) instead of the simple <hr>
// split used by enterSlideMode. The toolbar "Slides" button is shown only while
// such a file is open in the main viewer.
let currentSlideSource: string | null = null;

function refreshSlidesButton(source: string | null) {
  currentSlideSource = source && isMarpMarkdown(source) ? source : null;
  btnSlides.style.display = currentSlideSource ? '' : 'none';
}

async function enterMarpSlideMode(source: string) {
  const seq = leftLoadSeq;
  const path = currentFilePath;
  let deck: Awaited<ReturnType<typeof renderMarpDeck>>;
  try {
    deck = await renderMarpDeck(source);
  } catch {
    showCopyToast('Marp スライドの生成に失敗しました');
    return;
  }
  if (deck.slideCount === 0 || seq !== leftLoadSeq || document.querySelector('.marp-slide-overlay')) return;

  const overlay = document.createElement('div');
  overlay.className = 'marp-slide-overlay';

  const style = document.createElement('style');
  style.textContent = deck.css;
  overlay.appendChild(style);

  const stage = document.createElement('div');
  stage.className = 'marp-slide-stage';
  stage.innerHTML = deck.html;
  if (path) fixRelativeImages(path, stage);
  overlay.appendChild(stage);

  const slides = Array.from(stage.querySelectorAll<HTMLElement>('.marpit > svg[data-marpit-svg]'));

  const nav = document.createElement('div');
  nav.className = 'marp-slide-nav';
  nav.innerHTML = `
    <span class="slide-counter"></span>
    <div class="slide-buttons">
      <button class="slide-btn" data-act="prev">&#8592; Prev</button>
      <button class="slide-btn" data-act="next">Next &#8594;</button>
      <button class="slide-btn slide-exit" data-act="exit">Exit (Esc)</button>
    </div>`;
  overlay.appendChild(nav);

  const counter = nav.querySelector('.slide-counter') as HTMLElement;
  const prevBtn = nav.querySelector('[data-act="prev"]') as HTMLButtonElement;
  const nextBtn = nav.querySelector('[data-act="next"]') as HTMLButtonElement;
  let idx = 0;

  function show(i: number) {
    idx = Math.max(0, Math.min(slides.length - 1, i));
    slides.forEach((s, n) => { s.style.display = n === idx ? 'block' : 'none'; });
    counter.textContent = `${idx + 1} / ${slides.length}`;
    prevBtn.disabled = idx === 0;
    nextBtn.disabled = idx === slides.length - 1;
  }

  function close() {
    overlay.remove();
    document.removeEventListener('keydown', keyHandler);
    document.body.classList.remove('marp-slide-open');
  }

  function keyHandler(e: KeyboardEvent) {
    if (!document.body.contains(overlay)) { document.removeEventListener('keydown', keyHandler); return; }
    if (e.key === 'ArrowRight' || e.key === ' ' || e.key === 'PageDown') { e.preventDefault(); show(idx + 1); }
    else if (e.key === 'ArrowLeft' || e.key === 'PageUp') { e.preventDefault(); show(idx - 1); }
    else if (e.key === 'Home') { e.preventDefault(); show(0); }
    else if (e.key === 'End') { e.preventDefault(); show(slides.length - 1); }
    else if (e.key === 'Escape') { e.preventDefault(); close(); }
  }

  nav.addEventListener('click', (e) => {
    const act = (e.target as HTMLElement).closest('[data-act]')?.getAttribute('data-act');
    if (act === 'prev') show(idx - 1);
    else if (act === 'next') show(idx + 1);
    else if (act === 'exit') close();
  });

  document.body.appendChild(overlay);
  document.body.classList.add('marp-slide-open');
  document.addEventListener('keydown', keyHandler);
  show(0);
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function leaveCompareViewForNavigation(): void {
  if (compareActive) closeCompareView({ skipAlbumRestore: true });
}

function clearAlbumTracking(): void {
  disposeCurrentAlbum?.();
  _currentAlbumPath = null;
  _currentAlbumRecursive = false;
  if (_albumSseDebounce) {
    clearTimeout(_albumSseDebounce);
    _albumSseDebounce = null;
  }
}

function isAlbumEventPath(path: string, albumPath: string): boolean {
  if (albumPath === '.') return true;
  return path === albumPath || path.startsWith(`${albumPath}/`);
}

// --- Album view ---
async function loadAlbumView(albumPath: string, recursive = false): Promise<void> {
  const seq = ++leftLoadSeq;
  leaveCompareViewForNavigation();
  clearAlbumTracking();
  saveScrollPosition('left');
  currentFilePath = null;
  _currentAlbumPath = albumPath;
  _currentAlbumRecursive = recursive;
  refreshSlidesButton(null);
  document.title = `Album: ${albumPath} — DocView`;
  updateBreadcrumb(`Album: ${albumPath}`);
  toc.clear();
  updatePaneLabels();
  history.replaceState(null, '', buildAlbumHash(albumPath, recursive));

  viewer.innerHTML = `<div class="loading-skeleton">${'<div class="skel-line"></div>'.repeat(6)}</div>`;

  const { renderAlbum, disposeAlbum } = await import('./album-viewer.js');
  if (seq !== leftLoadSeq) return;
  disposeCurrentAlbum = disposeAlbum;

  await renderAlbum(
    albumPath,
    viewer,
    (imagePath: string) => {
      _currentAlbumPath = null;
      void loadServerFile(imagePath);
    },
    recursive,
    (paths: string[]) => {
      void renderCompare(paths);
    },
  );
}

async function reloadCurrentAlbum(): Promise<void> {
  if (_currentAlbumPath === null || currentFilePath !== null || compareActive) return;
  const seq = leftLoadSeq;
  const albumPath = _currentAlbumPath;
  const { refreshAlbum, disposeAlbum } = await import('./album-viewer.js');
  if (seq !== leftLoadSeq || _currentAlbumPath !== albumPath || currentFilePath !== null || compareActive) return;
  disposeCurrentAlbum = disposeAlbum;
  await refreshAlbum(
    albumPath,
    viewer,
    (imagePath: string) => {
      _currentAlbumPath = null;
      void loadServerFile(imagePath);
    },
    _currentAlbumRecursive,
    (paths: string[]) => {
      void renderCompare(paths);
    },
  );
}

// --- Compare view (multi-pane image compare, F5) ---

interface CloseCompareOptions {
  /** Skip restoring album view after close (used when switching tabs). */
  skipAlbumRestore?: boolean;
  /** Skip removing the tab entry (used when tab close triggered this). */
  skipTabRemoval?: boolean;
}

function closeCompareView(opts: CloseCompareOptions = {}): void {
  if (!compareActive) return;
  compareActive = false;
  syncCompareZoom = false;
  const closedPaths = _currentComparePaths.slice();
  _currentComparePaths = [];
  if (comparePane) {
    comparePane.remove();
    comparePane = null;
  }
  workspace.classList.remove('compare-view-active');

  // Remove the compare tab entry
  if (!opts.skipTabRemoval && closedPaths.length >= 2) {
    const tabPath = buildCompareTabPath(closedPaths);
    // Directly splice the tab list without re-triggering onClose navigation
    removeTabSilent(tabBar, tabPath);
  }

  if (opts.skipAlbumRestore) return;

  // Restore album view in the viewer if we came from album
  if (_currentAlbumPath !== null) {
    void loadAlbumView(_currentAlbumPath, _currentAlbumRecursive);
  } else if (currentFilePath) {
    // The file load may have been superseded while the comparison was open.
    void loadServerFile(currentFilePath);
  } else {
    history.replaceState(null, '', location.pathname + location.search);
    showWelcome();
  }
}

// TabBar internal shape reused for silent tab manipulation (compare view needs
// to add/remove tabs without recursive onClose/onSelect firing).
interface TabBarInternals {
  tabs: Array<{ path: string; name: string; kind?: 'file' | 'compare' }>;
  activePath: string | null;
  render: () => void;
}

// Open or re-activate a compare tab with a custom display title.
function openCompareTab(bar: TabBar, tabPath: string, title: string): void {
  const anyBar = bar as unknown as TabBarInternals;
  const existing = anyBar.tabs.find((t) => t.path === tabPath);
  if (existing) {
    existing.name = title;
    existing.kind = 'compare';
  } else {
    anyBar.tabs.push({ path: tabPath, name: title, kind: 'compare' });
  }
  anyBar.activePath = tabPath;
  anyBar.render();
}

// Remove a tab entry without triggering onSelect/onClose callbacks.
function removeTabSilent(bar: TabBar, tabPath: string): void {
  const anyBar = bar as unknown as TabBarInternals;
  const idx = anyBar.tabs.findIndex((t) => t.path === tabPath);
  if (idx < 0) return;
  anyBar.tabs.splice(idx, 1);
  if (anyBar.activePath === tabPath) {
    anyBar.activePath = null;
  }
  anyBar.render();
}

interface RenderCompareOptions {
  /** True when triggered by a tab switch (skip re-opening the tab). */
  fromTabSwitch?: boolean;
}

let _currentComparePaths: string[] = [];

async function renderCompare(paths: string[], opts: RenderCompareOptions = {}): Promise<void> {
  if (paths.length < 2 || paths.length > 4) return;
  ++leftLoadSeq;
  disposeCurrentAlbum?.();

  // Close any existing compare view (but keep the tab slot for replacement)
  if (compareActive) closeCompareView({ skipAlbumRestore: true, skipTabRemoval: true });

  compareActive = true;
  syncCompareZoom = false;
  _currentComparePaths = paths.slice();

  // Register a compare tab entry so users can switch back via tabs
  if (!opts.fromTabSwitch) {
    const tabPath = buildCompareTabPath(paths);
    openCompareTab(tabBar, tabPath, buildCompareTabTitle(paths));
  } else {
    tabBar.setActive(buildCompareTabPath(paths));
  }

  // Update URL
  history.replaceState(null, '', buildCompareHash(paths));

  document.title = `Compare: ${paths.length} images — DocView`;
  updateBreadcrumb(`Compare: ${paths.length} images`);
  toc.clear();
  refreshSlidesButton(null);

  // Build the compare pane overlay over the viewer area
  const pane = document.createElement('div');
  pane.id = 'compare-view-pane';
  pane.className = 'compare-view-pane';
  workspace.classList.add('compare-view-active');

  const colsClass = `compare-grid--cols-${paths.length}`;
  const truncTitle = paths.map((p) => p.split('/').pop() ?? p).join(' + ');
  const displayTitle = truncTitle.length > 60 ? `${paths.length} images` : truncTitle;

  pane.innerHTML = `
    <div class="compare-toolbar">
      <span class="compare-toolbar__title">Compare: ${escapeHtml(displayTitle)}</span>
      <label class="compare-sync-zoom-label">
        <input type="checkbox" id="compare-sync-zoom" ${syncCompareZoom ? 'checked' : ''}/>
        Sync Zoom
      </label>
      <button type="button" class="compare-close-btn" aria-label="Close compare view">&#x2715; Close</button>
    </div>
    <div class="compare-grid ${colsClass}">
      ${paths.map((p, i) => {
    const name = p.split('/').pop() ?? p;
    return `<div class="compare-pane-item" data-index="${i}" data-path="${escapeHtml(p)}">
          <div class="compare-pane-item__header">
            <span class="compare-pane-item__name" title="${escapeHtml(p)}">${escapeHtml(name)}</span>
          </div>
          <div class="compare-pane-item__img-wrap" id="compare-pane-wrap-${i}">
            <div class="compare-loading">読み込み中...</div>
          </div>
        </div>`;
  }).join('')}
    </div>`;

  // Keep compare inside the main viewer pane so it replaces the document area
  // instead of becoming a separate flex column next to the tab bar.
  viewerPane.appendChild(pane);
  comparePane = pane;

  // Wire close button
  pane.querySelector('.compare-close-btn')?.addEventListener('click', () => closeCompareView());

  // Wire sync zoom toggle
  const syncZoomCheck = pane.querySelector<HTMLInputElement>('#compare-sync-zoom');
  syncZoomCheck?.addEventListener('change', () => {
    syncCompareZoom = syncZoomCheck.checked;
  });

  // Load images into each pane
  await Promise.all(paths.map(async (p, i) => {
    const wrap = pane.querySelector<HTMLElement>(`#compare-pane-wrap-${i}`);
    if (!wrap) return;
    await loadImageIntoComparePane(p, i, wrap);
  }));
}

async function loadImageIntoComparePane(path: string, paneIndex: number, wrap: HTMLElement): Promise<void> {
  const url = `/api/file?path=${encodeURIComponent(path)}`;

  if (path.toLowerCase().endsWith('.svg')) {
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const svgText = await res.text();
      const cleanSvg = DOMPurify.sanitize(svgText, {
        USE_PROFILES: { html: true, svg: true, svgFilters: true },
        ADD_TAGS: ['use', 'foreignObject'],
      });
      wrap.innerHTML = `<div class="image-view compare-image-view"><div class="svg-container">${cleanSvg}</div></div>`;
    } catch {
      wrap.innerHTML = '<div class="compare-load-error">画像を読み込めませんでした</div>';
    }
  } else {
    const imgEl = document.createElement('img');
    imgEl.className = 'compare-img';
    imgEl.alt = path.split('/').pop() ?? path;
    imgEl.src = url;
    wrap.innerHTML = '';
    const imgView = document.createElement('div');
    imgView.className = 'image-view compare-image-view';
    imgView.appendChild(imgEl);
    wrap.appendChild(imgView);
  }

  // Init zoom for this pane
  initComparePaneZoom(wrap, paneIndex);
}

// Zoom state per compare pane
type CompareZoomState = {
  scale: number;
  translateX: number;
  translateY: number;
};

const _compareZoomStates: CompareZoomState[] = [];
let _compareZoomSyncRaf: number | null = null;

function initComparePaneZoom(wrap: HTMLElement, paneIndex: number): void {
  _compareZoomStates[paneIndex] = { scale: 1, translateX: 0, translateY: 0 };

  const imgWrap = wrap.querySelector<HTMLElement>('.image-view, .compare-image-view');
  if (!imgWrap) return;

  const getEl = (): HTMLElement | null =>
    imgWrap.querySelector<HTMLElement>('img, .svg-container');

  function applyTransform(el: HTMLElement, state: CompareZoomState): void {
    el.style.transform = `translate(${state.translateX}px, ${state.translateY}px) scale(${state.scale})`;
    el.style.cursor = state.scale > 1 ? 'grab' : 'zoom-in';
  }

  function broadcastZoom(state: CompareZoomState): void {
    if (!syncCompareZoom) return;
    if (_compareZoomSyncRaf !== null) cancelAnimationFrame(_compareZoomSyncRaf);
    _compareZoomSyncRaf = requestAnimationFrame(() => {
      _compareZoomSyncRaf = null;
      _compareZoomStates.forEach((s, idx) => {
        if (idx === paneIndex) return;
        const otherWrap = comparePane?.querySelector<HTMLElement>(`#compare-pane-wrap-${idx}`);
        if (!otherWrap) return;
        const otherEl = otherWrap.querySelector<HTMLElement>('img, .svg-container');
        if (!otherEl) return;
        s.scale = state.scale;
        s.translateX = state.translateX;
        s.translateY = state.translateY;
        applyTransform(otherEl, s);
      });
    });
  }

  imgWrap.addEventListener('wheel', (e: WheelEvent) => {
    e.preventDefault();
    const el = getEl();
    if (!el) return;
    const state = _compareZoomStates[paneIndex];
    if (!state) return;
    const delta = e.deltaY > 0 ? -0.1 : 0.1;
    state.scale = Math.max(0.5, Math.min(5, state.scale + delta));
    if (state.scale <= 1) { state.translateX = 0; state.translateY = 0; }
    applyTransform(el, state);
    broadcastZoom(state);
  }, { passive: false });

  imgWrap.addEventListener('dblclick', () => {
    const el = getEl();
    if (!el) return;
    const state = _compareZoomStates[paneIndex];
    if (!state) return;
    state.scale = state.scale > 1 ? 1 : 2;
    state.translateX = 0;
    state.translateY = 0;
    applyTransform(el, state);
    broadcastZoom(state);
  });

  let isDragging = false;
  let startX = 0;
  let startY = 0;

  const mouseMoveHandler = (e: MouseEvent): void => {
    if (!isDragging) return;
    const state = _compareZoomStates[paneIndex];
    if (!state) return;
    state.translateX = e.clientX - startX;
    state.translateY = e.clientY - startY;
    const el = getEl();
    if (el) applyTransform(el, state);
    broadcastZoom(state);
  };

  const mouseUpHandler = (): void => {
    if (isDragging) {
      isDragging = false;
      const state = _compareZoomStates[paneIndex];
      const el = getEl();
      if (el && state) el.style.cursor = state.scale > 1 ? 'grab' : 'zoom-in';
    }
    document.removeEventListener('mousemove', mouseMoveHandler);
    document.removeEventListener('mouseup', mouseUpHandler);
  };

  imgWrap.addEventListener('mousedown', (e: MouseEvent) => {
    const state = _compareZoomStates[paneIndex];
    if (!state || state.scale <= 1) return;
    isDragging = true;
    startX = e.clientX - state.translateX;
    startY = e.clientY - state.translateY;
    const el = getEl();
    if (el) el.style.cursor = 'grabbing';
    e.preventDefault();
    document.addEventListener('mousemove', mouseMoveHandler);
    document.addEventListener('mouseup', mouseUpHandler);
  });
}

function showWelcome() {
  ++leftLoadSeq;
  leaveCompareViewForNavigation();
  saveScrollPosition('left');
  currentFilePath = null;
  clearAlbumTracking();
  refreshSlidesButton(null);
  const recent = getRecent().slice(0, 5);
  let recentSection = '';
  if (recent.length > 0) {
    const items = recent.map((p) => {
      const parts = p.split('/');
      const fileName = parts[parts.length - 1] ?? p;
      const parentDir = parts.length >= 2 ? parts[parts.length - 2] + '/' : '';
      return `<button class="welcome-recent-item" data-path="${escapeHtml(p)}" title="${escapeHtml(p)}">
        <span class="welcome-recent-dir">${escapeHtml(parentDir)}</span><span class="welcome-recent-name">${escapeHtml(fileName)}</span>
      </button>`;
    }).join('');
    recentSection = `<div class="welcome-recent"><p class="welcome-recent-title">Recent files</p>${items}</div>`;
  } else {
    recentSection = `<p class="welcome-hint">&#8592; Click <strong>Files</strong> in the toolbar to browse</p>`;
  }

  viewer.innerHTML = `
    <div class="welcome">
      <div class="welcome-icon">D.</div>
      <h1>DocView</h1>
      <p>Document &amp; data file viewer</p>
      <div class="welcome-formats">
        <span>Markdown</span><span>YAML</span><span>JSON</span>
        <span>TOML</span><span>INI</span><span>Images</span>
      </div>
      ${recentSection}
      <p class="welcome-hint"><kbd>Cmd+P</kbd> to search files &nbsp; <kbd>Cmd+Shift+F</kbd> for full-text search</p>
    </div>`;

  viewer.querySelectorAll<HTMLButtonElement>('.welcome-recent-item').forEach((btn) => {
    btn.addEventListener('click', () => {
      const path = btn.dataset.path;
      if (path) loadServerFile(path);
    });
  });

  toc.clear();
  updateBreadcrumb(null);
  updatePaneLabels();
  updateHash(null);
}

// --- Chunked file type check ---
const CHUNKED_TYPES = new Set<FileType>(['csv', 'jsonl', 'log']);

function fileTypeToChunkKind(type: FileType): 'csv' | 'jsonl' | 'log' | null {
  if (type === 'csv') return 'csv';
  if (type === 'jsonl') return 'jsonl';
  if (type === 'log') return 'log';
  return null;
}

// --- File loading ---
async function loadServerFile(path: string) {
  const seq = ++leftLoadSeq;
  refreshSlidesButton(null);
  findBar.close();
  leaveCompareViewForNavigation();
  clearAlbumTracking();
  imageMetaPanel.destroy(); // tear down panel when navigating away
  saveScrollPosition('left');
  const type = detectFileType(path);
  const fileChanged = currentFilePath !== path;
  currentFilePath = path;
  if (fileChanged) updateLiveChangeChip(null, null);
  document.title = `${path} — DocView`;
  updateBreadcrumb(path);
  updatePaneLabels();
  // Preserve existing line info in hash when the caller didn't provide one.
  const existingHash = parseHash();
  const hashLine = existingHash.path === path ? existingHash.line : null;
  const hashLineEnd = existingHash.path === path ? existingHash.lineEnd : null;
  updateHash(path, hashLine, hashLineEnd);
  if (fileChanged) currentHighlightedLine = null;
  // Re-apply the URL-declared line on every (re)load so SSE-triggered reloads
  // and manual reloads keep the shared-link highlight intact. Only set when
  // not already queued by hashchange/init, to avoid stomping a fresher target.
  if (hashLine != null && !pendingLineJump) {
    pendingLineJump = { line: hashLine, lineEnd: hashLineEnd };
  }
  addRecent(path);
  tabBar.open(path);

  if (type === 'image') {
    await renderImage(path);
    if (seq !== leftLoadSeq) return;
    // Fetch mtime for images too
    try {
      const headRes = await fetch(`/api/file?path=${encodeURIComponent(path)}`, { method: 'HEAD' });
      if (seq !== leftLoadSeq) return;
      updateBreadcrumb(path, headRes.headers.get('X-File-Mtime'));
    } catch { /* ignore */ }
    if (seq !== leftLoadSeq) return;
    toc.clear();
    fileTree?.setActive(path);
    return;
  }

  if (type === 'video') {
    await renderVideo(path);
    if (seq !== leftLoadSeq) return;
    try {
      const headRes = await fetch(`/api/file?path=${encodeURIComponent(path)}`, { method: 'HEAD' });
      if (seq !== leftLoadSeq) return;
      updateBreadcrumb(path, headRes.headers.get('X-File-Mtime'));
    } catch { /* ignore */ }
    if (seq !== leftLoadSeq) return;
    toc.clear();
    fileTree?.setActive(path);
    return;
  }

  if (type === 'office') {
    await renderOfficeUnsupported(path);
    if (seq !== leftLoadSeq) return;
    fileTree?.setActive(path);
    setPaneProgress('left', 0);
    return;
  }

  if (type === 'pdf') {
    await renderPdf(path);
    if (seq !== leftLoadSeq) return;
    fileTree?.setActive(path);
    setPaneProgress('left', 0);
    return;
  }

  // Show loading skeleton for feedback
  viewer.innerHTML = `<div class="loading-skeleton">${'<div class="skel-line"></div>'.repeat(6)}</div>`;

  try {
    // Pre-check file size for chunk-eligible types
    const chunkKind = fileTypeToChunkKind(type);
    if (chunkKind && CHUNKED_TYPES.has(type)) {
      const metaRes = await fetch(`/api/file/meta?path=${encodeURIComponent(path)}`);
      if (seq !== leftLoadSeq) return;
      if (metaRes.ok) {
        const meta = await metaRes.json();
        if (seq !== leftLoadSeq) return;
        updateBreadcrumb(path, meta.mtime);

        if (meta.size > CHUNK_THRESHOLD) {
          // Chunked mode — never load full file. Pass the pending line jump
          // so ChunkedTable opens on the page containing the target line.
          // Per-row highlight inside a chunked page is a follow-up; here we
          // at least avoid silently ignoring `&line=N` on large files.
          const chunked = new ChunkedTable(viewer, {
            path,
            kind: chunkKind,
            totalLines: meta.lines ?? 0,
            fileSize: meta.size,
            mtime: meta.mtime,
          }, {
            isCurrent: () => seq === leftLoadSeq,
            initialLine: pendingLineJump?.line ?? null,
            initialLineEnd: pendingLineJump?.lineEnd ?? null,
          });
          await chunked.init();
          if (seq !== leftLoadSeq) return;

          // If log format is unknown, fall back to plain chunked text
          if (chunked.isLogUnknown()) {
            await loadFullFile(path, seq);
          } else {
            // ChunkedTable consumed the line target (page navigation). Clear
            // it so a later non-chunked render doesn't try to re-apply.
            pendingLineJump = null;
            toc.clear();
            fileTree?.setActive(path);
            setPaneProgress('left', 0);
          }
          return;
        }
      }
    }

    // Standard full-file loading
    await loadFullFile(path, seq);
  } catch {
    if (seq !== leftLoadSeq) return;
    showError(`Connection error loading: ${path}`);
  }

  if (seq !== leftLoadSeq) return;
  fileTree?.setActive(path);
  // Reset progress bar
  setPaneProgress('left', 0);
}

// --- Remote URL loading (Phase 3) ---
// Remote views are stateless: no tab entry, no hash update, no SSE tracking,
// no scroll memory — each open is a fresh read through /api/remote.
async function loadRemoteUrl(rawUrl: string) {
  const seq = ++leftLoadSeq;
  refreshSlidesButton(null);
  findBar.close();
  imageMetaPanel.destroy();
  leaveCompareViewForNavigation();
  clearAlbumTracking();
  saveScrollPosition('left');
  currentFilePath = null;
  currentHighlightedLine = null;
  const displayName = remoteDisplayName(rawUrl);
  document.title = `${displayName} — DocView (remote)`;
  updateBreadcrumb(rawUrl);
  updatePaneLabels();
  // Deactivate all local tabs — remote views aren't tabbed.
  tabBar.setActive('');
  viewer.innerHTML = `<div class="loading-skeleton">${'<div class="skel-line"></div>'.repeat(6)}</div>`;

  try {
    const res = await fetch(`/api/remote?url=${encodeURIComponent(rawUrl)}`);
    if (seq !== leftLoadSeq) return;
    if (!res.ok) {
      const detail = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
      if (seq !== leftLoadSeq) return;
      showError(`Remote fetch failed: ${detail.error ?? res.status}`);
      return;
    }
    const type = detectFileType(displayName);

    if (type === 'image') {
      const blob = await res.blob();
      if (seq !== leftLoadSeq) return;
      const blobUrl = URL.createObjectURL(blob);
      viewer.innerHTML = `<div class="image-view"><img src="${blobUrl}" alt="${escapeHtml(rawUrl)}" /><p class="image-caption">${escapeHtml(rawUrl)}</p></div>`;
      initImageZoom(viewer);
      toc.clear();
      return;
    }

    if (type === 'office') {
      await renderOfficeUnsupported(displayName, viewer, { remote: true });
      return;
    }

    if (type === 'pdf') {
      const blob = await res.blob();
      if (seq !== leftLoadSeq) return;
      const blobUrl = URL.createObjectURL(new Blob([blob], { type: 'application/pdf' }));
      await renderPdf(displayName, viewer, { src: blobUrl, remote: true });
      return;
    }

    const content = await res.text();
    if (seq !== leftLoadSeq) return;
    renderContent(content, displayName, viewer, rawUrl);
    const mtime = res.headers.get('X-File-Mtime');
    updateBreadcrumb(rawUrl, mtime);
  } catch (err) {
    if (seq !== leftLoadSeq) return;
    showError(`Remote fetch error: ${String(err)}`);
  }
}

function remoteDisplayName(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    const last = u.pathname.split('/').filter(Boolean).pop();
    return last || u.hostname;
  } catch {
    return rawUrl;
  }
}

async function loadFullFile(path: string, seq: number) {
  const res = await fetch(`/api/file?path=${encodeURIComponent(path)}`);
  // The user may have navigated elsewhere while this was in flight — don't let
  // a slow response for an old file clobber a newer view.
  if (seq !== leftLoadSeq) return;
  if (!res.ok) {
    showError(`Failed to load: ${path} (${res.status})`);
    return;
  }
  const mtime = res.headers.get('X-File-Mtime');
  updateBreadcrumb(path, mtime);
  const content = await res.text();
  if (seq !== leftLoadSeq) return;
  recordSnapshot(path, content);
  updateLiveChangeChip(path, content);

  // Large file warning
  if (content.length > MAX_FILE_SIZE) {
    viewer.innerHTML = `<div class="error-banner">
      <p><strong>Large file</strong> (${(content.length / 1024).toFixed(0)} KB)</p>
      <p>This file may be slow to render.</p>
      <button class="error-btn" id="force-render">Render anyway</button>
    </div>`;
    document.getElementById('force-render')?.addEventListener('click', () => renderContent(content, path));
    return;
  }

  renderContent(content, path);
}

// Error UX (#11)
function showError(message: string, target: HTMLElement = viewer) {
  target.innerHTML = `<div class="error-banner"><p>${escapeHtml(message)}</p><button class="error-btn" onclick="location.reload()">Reload</button></div>`;
}

async function reloadCurrentFile() {
  if (currentFilePath) await loadServerFile(currentFilePath);
}

function loadLocalFile(file: File) {
  const seq = ++leftLoadSeq;
  refreshSlidesButton(null);
  findBar.close();
  imageMetaPanel.destroy();
  leaveCompareViewForNavigation();
  clearAlbumTracking();
  saveScrollPosition('left');
  const type = detectFileType(file.name);
  currentFilePath = null;
  document.title = `${file.name} — DocView`;
  updateBreadcrumb(file.name);
  updatePaneLabels();

  if (type === 'image') {
    const url = URL.createObjectURL(file);
    viewer.innerHTML = `<div class="image-view"><img src="${url}" alt="${escapeHtml(file.name)}" /><p class="image-caption">${escapeHtml(file.name)}</p></div>`;
    toc.clear();
    return;
  }

  if (type === 'video') {
    void renderVideo(file.name, viewer, URL.createObjectURL(file));
    toc.clear();
    return;
  }

  if (type === 'office') {
    void renderOfficeUnsupported(file.name, viewer, { localFile: file });
    return;
  }

  if (type === 'pdf') {
    const blobUrl = URL.createObjectURL(new Blob([file], { type: 'application/pdf' }));
    void renderPdf(file.name, viewer, { src: blobUrl, localFile: file });
    return;
  }

  const reader = new FileReader();
  reader.onload = () => {
    if (seq === leftLoadSeq) renderContent(reader.result as string, file.name);
  };
  reader.readAsText(file);
}

// --- UI ---
// Below this width the sidebar and TOC are in-flow panels wide enough to push
// the document off-screen, so opening one hides the content entirely.
const MOBILE_SIDEBAR_BREAKPOINT = 640;

function toggleSidebar() {
  sidebarVisible = !sidebarVisible;
  sidebar.classList.toggle('sidebar-hidden', !sidebarVisible);
  btnSidebar.classList.toggle('toolbar-btn-active', sidebarVisible);
}

// On narrow viewports the open sidebar covers the whole width, so a freshly
// selected file renders behind it and looks like "nothing happened". Collapse
// it after a selection to reveal the document — the usual mobile drawer flow.
function collapseSidebarOnMobile() {
  if (sidebarVisible && window.innerWidth <= MOBILE_SIDEBAR_BREAKPOINT) {
    toggleSidebar();
  }
}

function applyTocVisibility(visible: boolean, focusBtn?: boolean) {
  tocVisible = visible;
  tocSidebar.classList.toggle('toc-hidden', !tocVisible);
  tocSidebar.setAttribute('aria-hidden', String(!tocVisible));
  btnToc.classList.toggle('toolbar-btn-active', tocVisible);
  btnToc.setAttribute('aria-pressed', String(tocVisible));
  localStorage.setItem('docview.tocVisible', String(tocVisible));
  if (!visible && focusBtn) btnToc.focus();
}

function toggleToc() {
  applyTocVisibility(!tocVisible, true);
}

// --- Keyboard navigation in sidebar (#5) ---
function setupSidebarKeyNav() {
  sidebar.addEventListener('keydown', (e) => {
    const items = Array.from(sidebar.querySelectorAll<HTMLElement>('.filetree-item[data-type="file"]'));
    if (!items.length) return;
    const activeIdx = items.findIndex((el) => el.classList.contains('active'));

    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const next = e.key === 'ArrowDown'
        ? Math.min(activeIdx + 1, items.length - 1)
        : Math.max(activeIdx - 1, 0);
      items[next]?.click();
      items[next]?.scrollIntoView({ block: 'nearest' });
    }
  });
  sidebar.tabIndex = 0;
}

// --- Event handlers ---
function handleFileSelect(e: Event) {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;
  loadLocalFile(file);
  input.value = '';
}

function handleDrop(e: DragEvent) {
  e.preventDefault();
  e.stopPropagation();
  document.body.classList.remove('dragging');
  const file = e.dataTransfer?.files[0];
  if (file) loadLocalFile(file);
}


// Recent files modal (#15)
function showRecentFiles() {
  const recent = getRecent();
  if (recent.length === 0) { searchModal.open('files'); return; }
  searchModal.open('files');
  // Inject recent list into search
}

// HTML export (#16)
function exportHTML() {
  const content = viewer.innerHTML;
  const html = `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>${document.title}</title>
<style>body{font-family:Inter,sans-serif;max-width:900px;margin:40px auto;padding:0 20px;line-height:1.7;color:#1a1c2e}
pre{background:#f5f6fb;padding:1em;border-radius:8px;overflow-x:auto}code{font-family:'JetBrains Mono',monospace}
table{border-collapse:collapse;width:100%}th,td{border:1px solid #ddd;padding:8px;text-align:left}
blockquote{border-left:3px solid #6366f1;margin:0;padding:0.5em 1em;color:#555}
img{max-width:100%}h1,h2,h3{color:#1a1c2e}</style></head>
<body>${content}</body></html>`;
  const blob = new Blob([html], { type: 'text/html' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = (currentFilePath?.replace(/\.[^.]+$/, '') || 'document') + '.html';
  a.click();
  URL.revokeObjectURL(url);
}

function handleKeyboard(e: KeyboardEvent) {
  if (e.isComposing || e.keyCode === 229) return; // keys driving an IME conversion
  if (helpModal.isOpen) return;
  if (diffView.isOpen || linkReport.isOpen) return;
  const openPaneFindBar = [findBar, splitFindBar].find((bar) => bar?.active);
  if (openPaneFindBar) {
    if (e.key === 'Escape') { openPaneFindBar.close(); e.preventDefault(); }
    return;
  }
  if (searchModal.isOpen) return;
  if (urlBar.isOpen) return;

  // Guard: don't fire single-key shortcuts when typing in an input
  const target = e.target instanceof HTMLElement ? e.target : null;
  const tag = target?.tagName;
  const isEditable = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || Boolean(target?.isContentEditable);

  // Vim-style find (/)
  if (e.key === '/' && !e.metaKey && !e.ctrlKey && !e.altKey && !isEditable) {
    e.preventDefault();
    getFindBarForPane(getNavigationPane())?.open();
    return;
  }
  if (e.key === 'n' && !e.metaKey && !e.ctrlKey) {
    // n/N for next/prev match when find was used
  }

  // Diff for the current file (live edits since opened, else Git HEAD)
  if ((e.key === 'd' || e.key === 'D') && !e.metaKey && !e.ctrlKey && !e.altKey && !isEditable
    && !document.querySelector('.album-view, .slide-overlay, .marp-slide-overlay')) {
    e.preventDefault();
    void openDiffForFile(activePane === 'right' && splitActive ? splitFilePath : currentFilePath);
    return;
  }

  if (e.key === '?' && !e.metaKey && !e.ctrlKey && !isEditable) {
    e.preventDefault();
    helpModal.toggle();
    return;
  }
  if ((e.metaKey || e.ctrlKey) && e.key === 'p') {
    e.preventDefault();
    searchModal.open('files');
    return;
  }
  if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'f') {
    e.preventDefault();
    searchModal.open('fulltext');
    return;
  }
  if ((e.metaKey || e.ctrlKey) && e.key === 'e' && !e.shiftKey) {
    e.preventDefault();
    showRecentFiles();
    return;
  }
  if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'e') {
    e.preventDefault();
    exportHTML();
    return;
  }
  if ((e.metaKey || e.ctrlKey) && e.key === 'o') {
    e.preventDefault();
    fileInput.click();
  }
  if ((e.metaKey || e.ctrlKey) && e.key === 'l' && !e.shiftKey && !e.altKey) {
    e.preventDefault();
    urlBar.open();
    return;
  }
  if ((e.metaKey || e.ctrlKey) && e.key === 'b') {
    e.preventDefault();
    toggleSidebar();
  }
  if ((e.metaKey || e.ctrlKey) && e.key === 'j' && !e.shiftKey) {
    e.preventDefault();
    toggleToc();
  }
  // Text size (#6)
  if (!isEditable && (e.metaKey || e.ctrlKey) && (e.key === '=' || e.key === '+')) {
    e.preventDefault();
    changeFontSize(FONT_SIZE_STEP);
  }
  if (!isEditable && (e.metaKey || e.ctrlKey) && e.key === '-') {
    e.preventDefault();
    changeFontSize(-FONT_SIZE_STEP);
  }
  if (!isEditable && (e.metaKey || e.ctrlKey) && e.key === '0') {
    e.preventDefault();
    setFontSize(FONT_SIZE_DEFAULT);
  }
  // Word wrap (#7)
  if (e.altKey && e.key === 'z') {
    e.preventDefault();
    toggleWordWrap();
  }
  // Slide mode (#9) — Marp files present via @marp-core, others via <hr> split
  if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 's') {
    e.preventDefault();
    if (currentSlideSource) void enterMarpSlideMode(currentSlideSource);
    else enterSlideMode();
  }
  // Split view
  if ((e.metaKey || e.ctrlKey) && e.key === '\\') {
    e.preventDefault();
    toggleSplitView();
  }
}

// --- SSE ---
// Debounce timer for album SSE refresh
let _albumSseDebounce: ReturnType<typeof setTimeout> | null = null;
let _currentAlbumPath: string | null = null;
let _currentAlbumRecursive = false;

// Set when the stream drops. The server does not replay events, so anything
// that changed during the outage is only picked up by resyncing on reconnect.
let sseNeedsResync = false;

// Edits change Git status without a tree reload; coalesce bursts of events.
let gitStatusTimer: ReturnType<typeof setTimeout> | null = null;
function scheduleGitStatusRefresh() {
  if (gitStatusTimer) clearTimeout(gitStatusTimer);
  gitStatusTimer = setTimeout(() => { gitStatusTimer = null; void fileTree?.refreshGitStatus(); }, 600);
}

// A commit made in a terminal changes status without touching watched files.
window.addEventListener('focus', () => scheduleGitStatusRefresh());

function connectSSE() {
  const evtSource = new EventSource('/api/watch');
  evtSource.onmessage = (event) => {
    if (event.data === 'connected') {
      if (sseNeedsResync) {
        sseNeedsResync = false;
        resyncAfterReconnect();
      }
      return;
    }
    try {
      const data = JSON.parse(event.data) as { event: string; path: string };
      if (data.event === 'change' || data.event === 'unlink') diffView.notifyFileChanged(data.path);
      if (data.event === 'add' || data.event === 'unlink') diffView.invalidateFileList();
      scheduleGitStatusRefresh();
      linkReport.notifyChange();
      if (data.event === 'change' && data.path === currentFilePath) reloadCurrentFile();
      if (data.event === 'change' && splitActive && data.path === splitFilePath) void loadIntoSplit(data.path);
      if (data.event === 'add' || data.event === 'unlink') fileTree?.refresh();

      // Album live reload: only while the album view is the active main view.
      if (_currentAlbumPath !== null && currentFilePath === null && !compareActive) {
        if (isAlbumEventPath(data.path, _currentAlbumPath)) {
          if (_albumSseDebounce) clearTimeout(_albumSseDebounce);
          _albumSseDebounce = setTimeout(() => {
            void reloadCurrentAlbum();
          }, 500);
        }
      }
    } catch { /* ignore */ }
  };
  evtSource.onerror = () => {
    evtSource.close();
    sseNeedsResync = true;
    setReconnectBanner('Connection lost — reconnecting...');
    setTimeout(connectSSE, 3000);
  };
}

/** Re-fetch every live view, as if each had received a change event. */
function resyncAfterReconnect() {
  fileTree?.refresh();
  // A comparison keeps the file it replaced as current; reloading that would
  // navigate away from the comparison.
  if (currentFilePath && !compareActive) void reloadCurrentFile();
  if (splitActive && splitFilePath) void loadIntoSplit(splitFilePath);
  void reloadCurrentAlbum();
  if (reconnectBanner) {
    setReconnectBanner('Reconnected');
    reconnectBannerTimer = setTimeout(() => setReconnectBanner(null), 2000);
  }
}

let reconnectBanner: HTMLDivElement | null = null;
let reconnectBannerTimer: ReturnType<typeof setTimeout> | null = null;

/** Show the banner with `text` (kept up until replaced), or remove it with null. */
function setReconnectBanner(text: string | null) {
  if (reconnectBannerTimer) clearTimeout(reconnectBannerTimer);
  reconnectBannerTimer = null;
  if (text === null) {
    reconnectBanner?.remove();
    reconnectBanner = null;
    return;
  }
  if (!reconnectBanner?.isConnected) {
    reconnectBanner = document.createElement('div');
    reconnectBanner.id = 'reconnect-banner';
    reconnectBanner.className = 'reconnect-banner';
    reconnectBanner.setAttribute('role', 'status');
    document.body.appendChild(reconnectBanner);
  }
  reconnectBanner.textContent = text;
}

let serverRootPath: string | null = null;

async function detectServerMode(): Promise<{ server: boolean; initialFile: string | null }> {
  try {
    const res = await fetch('/api/info');
    if (res.ok) {
      const data = await res.json();
      serverRootPath = data.rootPath || null;
      return { server: true, initialFile: data.initialFile || null };
    }
  } catch { /* not server mode */ }
  return { server: false, initialFile: null };
}

/** Open a file in the split (right) pane, enabling split view if needed. */
function openInSplit(path: string) {
  if (!splitActive) toggleSplitView();
  setActivePane('right');
  void loadIntoSplit(path);
}

/** Open a served file with the OS default application. */
async function openInApp(path: string) {
  try {
    const res = await fetch('/api/open', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path }),
    });
    if (!res.ok) {
      const detail = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
      showCopyToast(`アプリで開けません: ${detail.error ?? res.status}`);
      return;
    }
    showCopyToast('アプリで開きました');
  } catch {
    showCopyToast('アプリで開けません');
  }
}

/** Open a folder in the OS file manager (Finder/Explorer/…) through the local server. */
async function revealInOS(folderPath: string) {
  try {
    const res = await fetch('/api/reveal', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: folderPath }),
    });
    if (!res.ok) {
      const detail = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
      showCopyToast(`フォルダを開けません: ${detail.error ?? res.status}`);
      return;
    }
    showCopyToast('フォルダを開きました');
  } catch {
    showCopyToast('フォルダを開けません');
  }
}

// --- Custom CSS (#13) ---
async function loadCustomCSS() {
  try {
    const res = await fetch('/api/custom-css');
    if (res.ok) {
      const css = await res.text();
      const style = document.createElement('style');
      style.id = 'custom-css';
      style.textContent = css;
      document.head.appendChild(style);
    }
  } catch { /* ignore */ }
}

// --- Image zoom/pan ---
function initImageZoom(target: HTMLElement = viewer) {
  target.querySelectorAll<HTMLImageElement>('.image-view img, .image-view .svg-container').forEach((el) => {
    if (el.dataset.zoomInit) return;
    el.dataset.zoomInit = '1';
    let scale = 1;
    let translateX = 0;
    let translateY = 0;
    let isDragging = false;
    let startX = 0;
    let startY = 0;

    function applyTransform() {
      el.style.transform = `translate(${translateX}px, ${translateY}px) scale(${scale})`;
      el.style.cursor = scale > 1 ? 'grab' : 'zoom-in';
    }

    el.addEventListener('wheel', (e: WheelEvent) => {
      e.preventDefault();
      const delta = e.deltaY > 0 ? -0.1 : 0.1;
      scale = Math.max(0.5, Math.min(5, scale + delta));
      if (scale <= 1) { translateX = 0; translateY = 0; }
      applyTransform();
    }, { passive: false });

    el.addEventListener('dblclick', () => {
      scale = scale > 1 ? 1 : 2;
      translateX = 0;
      translateY = 0;
      applyTransform();
    });

    const onMouseMove = (e: MouseEvent) => {
      if (!isDragging) return;
      translateX = e.clientX - startX;
      translateY = e.clientY - startY;
      applyTransform();
    };

    const onMouseUp = () => {
      if (isDragging) {
        isDragging = false;
        el.style.cursor = scale > 1 ? 'grab' : 'zoom-in';
      }
      document.removeEventListener('mousemove', onMouseMove);
      document.removeEventListener('mouseup', onMouseUp);
    };

    el.addEventListener('mousedown', (e: MouseEvent) => {
      if (scale <= 1) return;
      isDragging = true;
      startX = e.clientX - translateX;
      startY = e.clientY - translateY;
      el.style.cursor = 'grabbing';
      e.preventDefault();
      document.addEventListener('mousemove', onMouseMove);
      document.addEventListener('mouseup', onMouseUp);
    });
  });
}

// --- Split view ---
function ensureLeftCompareHeader() {
  if (leftCompareHeader) return;
  leftCompareHeader = document.createElement('div');
  leftCompareHeader.className = 'pane-header compare-pane-header';
  leftCompareHeader.innerHTML = `
    <div class="compare-pane-info">
      <span class="pane-title">Left</span>
      <span class="compare-pane-path"></span>
    </div>`;
  leftComparePath = leftCompareHeader.querySelector('.compare-pane-path') as HTMLSpanElement;
  leftCompareHeader.addEventListener('click', () => setActivePane('left'));
  viewerPane.insertBefore(leftCompareHeader, tabBarEl);
}

function renderSplitEmptyState() {
  if (!splitViewer) return;
  splitViewer.innerHTML = `
    <div class="compare-empty-state">
      <p>Select a file for the right pane.</p>
      <p>Click inside the pane, then choose a file from the sidebar or search.</p>
    </div>`;
}

function resetSplitPane() {
  ++rightLoadSeq;
  splitFilePath = null;
  splitPendingLineJump = null;
  splitCurrentHighlightedLine = null;
  splitFindBar?.close();
  renderSplitEmptyState();
  updatePaneLabels();
}

function toggleSplitView() {
  ++rightLoadSeq;
  splitFindBar?.close();
  splitActive = !splitActive;

  if (splitActive) {
    ensureLeftCompareHeader();
    const pane = document.createElement('div');
    pane.id = 'viewer-pane-right';
    splitPaneEl = pane;
    pane.className = 'viewer-pane-split';
    pane.innerHTML = `
      <div class="pane-header compare-pane-header">
        <div class="compare-pane-info">
          <span class="pane-title">Right</span>
          <span class="compare-pane-path"></span>
        </div>
        <div class="compare-pane-actions">
          <button type="button" class="compare-sync-btn">Sync scroll</button>
        </div>
      </div>
      <div id="tab-bar-right" class="tab-bar split-tab-bar" style="display:none" role="tablist"></div>
      <div id="progress-bar-right" class="progress-bar"></div>
      <div id="viewer-right" class="markdown-body" role="main" aria-label="Comparison viewer"></div>`;
    workspace.classList.add('split-view');
    workspace.insertBefore(pane, tocSidebar);
    splitViewer = pane.querySelector('#viewer-right')!;
    splitTabBarEl = pane.querySelector('#tab-bar-right') as HTMLElement;
    splitProgressBar = pane.querySelector('#progress-bar-right') as HTMLElement;
    rightComparePath = pane.querySelector('.compare-pane-path') as HTMLSpanElement;
    btnSyncScroll = pane.querySelector('.compare-sync-btn') as HTMLButtonElement;
    splitTabBar = new TabBar(
      splitTabBarEl,
      (path) => {
        setActivePane('right');
        void loadIntoSplit(path);
      },
      (path) => {
        setActivePane('right');
        if (path) {
          void loadIntoSplit(path);
        } else {
          resetSplitPane();
        }
      }
    );
    btnSyncScroll.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleSyncSplitScroll();
    });
    pane.addEventListener('click', () => setActivePane('right'));
    splitViewer.addEventListener('scroll', () => handlePaneScroll('right'));
    bindLineInteractions(splitViewer, 'right');
    splitFindBar = new FindBar(splitViewer);
    if (wordWrap) splitViewer.classList.add('word-wrap');
    updatePaneLabels();
    updateSyncScrollButton();
    if (currentFilePath) {
      void loadIntoSplit(currentFilePath);
    } else {
      renderSplitEmptyState();
    }
    setActivePane('right');
  } else {
    workspace.classList.remove('split-view');
    splitPaneEl?.remove();
    splitPaneEl = null;
    splitViewer = null;
    splitTabBar = null;
    splitTabBarEl = null;
    splitProgressBar = null;
    splitFilePath = null;
    splitPendingLineJump = null;
    splitCurrentHighlightedLine = null;
    splitFindBar = null;
    rightComparePath = null;
    btnSyncScroll = null;
    setActivePane('left');
    updatePaneLabels();
  }
}

async function loadIntoSplit(path: string) {
  if (!splitViewer) return;
  const target = splitViewer;
  const seq = ++rightLoadSeq;
  const isCurrent = () => isCurrentPaneLoad('right', seq, target);
  splitFindBar?.close();
  saveScrollPosition('right');
  const fileChanged = splitFilePath !== path;
  splitFilePath = path;
  if (fileChanged) splitCurrentHighlightedLine = null;
  addRecent(path);
  splitTabBar?.open(path);
  updatePaneLabels();
  setPaneProgress('right', 0);
  const type = detectFileType(path);

  if (type === 'image') {
    const url = `/api/file?path=${encodeURIComponent(path)}`;
    if (path.toLowerCase().endsWith('.svg')) {
      try {
        const res = await fetch(url);
        if (!isCurrent()) return;
        if (!res.ok) {
          showError(`Failed to load: ${path} (${res.status})`, target);
          return;
        }
        const svgText = await res.text();
        if (!isCurrent()) return;
        const cleanSvg = DOMPurify.sanitize(svgText, { USE_PROFILES: { html: true, svg: true, svgFilters: true }, ADD_TAGS: ['use', 'foreignObject'] });
        target.innerHTML = `<div class="image-view"><div class="svg-container">${cleanSvg}</div></div>`;
      } catch {
        if (isCurrent()) showError(`Connection error loading: ${path}`, target);
      }
    } else {
      target.innerHTML = `<div class="image-view"><img src="${url}" alt="${escapeHtml(path)}" /></div>`;
    }
    initImageZoom(target);
    if (syncSplitScroll) requestAnimationFrame(() => { if (isCurrent()) syncScrollFrom('left'); });
    return;
  }

  if (type === 'video') {
    await renderVideo(path, target);
    return;
  }

  if (type === 'office') {
    await renderOfficeUnsupported(path, target);
    if (syncSplitScroll) requestAnimationFrame(() => { if (isCurrent()) syncScrollFrom('left'); });
    return;
  }

  if (type === 'pdf') {
    await renderPdf(path, target);
    if (syncSplitScroll) requestAnimationFrame(() => { if (isCurrent()) syncScrollFrom('left'); });
    return;
  }

  try {
    const res = await fetch(`/api/file?path=${encodeURIComponent(path)}`);
    if (!isCurrent()) return;
    if (!res.ok) {
      showError(`Failed to load: ${path} (${res.status})`, target);
      return;
    }
    const content = await res.text();
    if (!isCurrent()) return;
    renderContent(content, path, target);
    initImageZoom(target);
    if (syncSplitScroll) requestAnimationFrame(() => { if (isCurrent()) syncScrollFrom('left'); });
  } catch {
    if (isCurrent()) showError(`Connection error loading: ${path}`, target);
  }
}

// --- Init ---
let fileTree: FileTree | null = null;

async function init() {
  const currentTheme = initTheme();
  updateMermaidTheme(currentTheme);

  const { server: hasServer, initialFile } = await detectServerMode();

  if (hasServer) {
    await loadCustomCSS();

    fileTree = new FileTree(
      document.getElementById('filetree')!,
      (path) => {
        if (splitActive && activePane === 'right') {
          void loadIntoSplit(path);
        } else {
          void loadServerFile(path);
          collapseSidebarOnMobile();
        }
      },
      (albumPath) => {
        void loadAlbumView(albumPath, false);
        collapseSidebarOnMobile();
      },
      {
        notify: (msg) => showCopyToast(msg),
        openInSplit,
        openInApp,
        revealInOS,
        absPath: (rel) => (serverRootPath ? `${serverRootPath.replace(/\/$/, '')}/${rel}` : null),
        canDiff: isDiffablePath,
        currentPath: () => currentFilePath,
        compareFiles,
        showHistory: (path) => void openDiffForFile(path),
        checkLinks: (path) => void linkReport.open(path),
      },
    );
    // The document does not depend on the tree: start both requests now so
    // a large tree (one /api/tree walk) no longer delays the first render.
    // FileTree remembers setActive() and applies it when the tree renders.
    const treeLoaded = fileTree.load();

    // Wire up TOC backlinks to navigate files
    toc.setFileSelectCallback((path) => { void loadServerFile(path); collapseSidebarOnMobile(); });
    toc.setLinkCallbacks(
      (path, line) => openFileLocation(path, line, null, 'left'),
      (scope) => void linkReport.open(scope),
    );

    sidebarVisible = true;
    sidebar.classList.remove('sidebar-hidden');
    btnSidebar.classList.add('toolbar-btn-active');

    // Apply TOC visibility from localStorage
    applyTocVisibility(tocVisible);

    // Wire up TOC close button (delegated — button is rendered on each toc.update())
    tocSidebar.addEventListener('click', (e) => {
      const target = e.target as HTMLElement;
      if (target.closest('.toc-close-btn')) toggleToc();
    });

    connectSSE();
    setupSidebarKeyNav();
    initSidebarResize(sidebar);
    initCsvSort();
    initCsvColumnCopy();
    initTableRowJump();
    initHtmlScriptsToggle();
    initHtmlScreenshotToggle();
    initLaravelSort();
    initCronToggles();

    // URL hash takes priority, then CLI initial file, then first file in tree
    const parsed = parseHash();

    if (parsed.comparePaths !== null) {
      void renderCompare(parsed.comparePaths);
    } else if (parsed.albumPath !== null) {
      void loadAlbumView(parsed.albumPath, parsed.albumRecursive);
    } else {
      const startFile = parsed.path || initialFile;
      if (startFile) {
        if (parsed.path && parsed.line != null) {
          setPendingLineJump('left', { line: parsed.line, lineEnd: parsed.lineEnd });
        }
        void loadServerFile(startFile);
      } else {
        await treeLoaded;
        const firstFile = sidebar.querySelector('.filetree-item[data-type="file"]') as HTMLElement;
        if (firstFile?.dataset.path) {
          void loadServerFile(firstFile.dataset.path);
        } else {
          showWelcome();
        }
      }
    }
  } else {
    sidebar.style.display = 'none';
    btnSidebar.style.display = 'none';
    btnSearch.style.display = 'none';
    showWelcome();
  }
}

init();

// --- Event listeners ---
btnHelp.addEventListener('click', () => helpModal.open());
btnCollapseCode.addEventListener('click', toggleAllCodeBlocks);
const themeMenu = document.getElementById('theme-menu') as HTMLElement | null;

function setThemeMenuOpen(open: boolean) {
  if (!themeMenu) return;
  if (open) setFontSizePopoverOpen(false);
  themeMenu.hidden = !open;
  btnTheme.setAttribute('aria-expanded', open ? 'true' : 'false');
  if (open) {
    const current = document.documentElement.getAttribute('data-theme');
    const target = themeMenu.querySelector<HTMLButtonElement>(
      current ? `[data-theme-value="${current}"]` : '.theme-menu-item',
    );
    target?.focus();
  }
}

function applyTheme(theme: Theme) {
  setTheme(theme);
  applyFontSize();
  updateMermaidTheme(theme);
  if (currentFilePath) void reloadCurrentFile();
  if (splitActive && splitFilePath) void loadIntoSplit(splitFilePath);
}

btnTheme.addEventListener('click', (e) => {
  e.stopPropagation();
  setFontSizePopoverOpen(false);
  if (!themeMenu) {
    const order = [...THEMES];
    const stored = (document.documentElement.getAttribute('data-theme') as Theme | null) ?? 'light';
    const next = order[(order.indexOf(stored) + 1) % order.length];
    applyTheme(next);
    return;
  }
  setThemeMenuOpen(Boolean(themeMenu.hidden));
});

if (themeMenu) {
  themeMenu.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLElement>('[data-theme-value]');
    if (!btn) return;
    const theme = btn.dataset.themeValue as Theme | undefined;
    if (theme && (THEMES as readonly string[]).includes(theme)) {
      applyTheme(theme);
      setThemeMenuOpen(false);
      btnTheme.focus();
    }
  });

  document.addEventListener('click', (e) => {
    if (themeMenu.hidden) return;
    const target = e.target as Node;
    if (!themeMenu.contains(target) && target !== btnTheme && !btnTheme.contains(target)) {
      setThemeMenuOpen(false);
    }
  });

  document.addEventListener('keydown', (e) => {
    if (themeMenu.hidden) return;
    if (e.key === 'Escape') {
      setThemeMenuOpen(false);
      btnTheme.focus();
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const items = Array.from(themeMenu.querySelectorAll<HTMLButtonElement>('.theme-menu-item'));
      if (items.length === 0) return;
      const active = document.activeElement as HTMLElement | null;
      const idx = items.findIndex((el) => el === active);
      const next = e.key === 'ArrowDown'
        ? items[(idx + 1 + items.length) % items.length]
        : items[(idx - 1 + items.length) % items.length];
      next.focus();
    }
  });
}
btnFontSize?.addEventListener('click', (e) => {
  e.stopPropagation();
  if (!fontSizePopover) return;
  setFontSizePopoverOpen(Boolean(fontSizePopover.hidden));
});
fontSizeSlider?.addEventListener('input', () => {
  setFontSize(fontSizeSlider.valueAsNumber, { persist: true, statusMode: 'preserve' });
});
btnFontSizeDecrease?.addEventListener('click', () => changeFontSize(-FONT_SIZE_STEP));
btnFontSizeReset?.addEventListener('click', () => setFontSize(FONT_SIZE_DEFAULT));
btnFontSizeIncrease?.addEventListener('click', () => changeFontSize(FONT_SIZE_STEP));

if (fontSizePopover && btnFontSize) {
  document.addEventListener('click', (e) => {
    if (fontSizePopover.hidden) return;
    const target = e.target;
    if (!(target instanceof Node)) return;
    if (!fontSizePopover.contains(target) && !btnFontSize.contains(target)) {
      setFontSizePopoverOpen(false);
    }
  });

  document.addEventListener('keydown', (e) => {
    if (fontSizePopover.hidden || e.key !== 'Escape') return;
    e.preventDefault();
    setFontSizePopoverOpen(false, true);
  });
}
btnOpen.addEventListener('click', () => fileInput.click());
btnOpenUrl?.addEventListener('click', () => urlBar.open());
btnSidebar.addEventListener('click', toggleSidebar);
btnToc.addEventListener('click', toggleToc);
btnSearch.addEventListener('click', () => searchModal.open('fulltext'));
btnPrint.addEventListener('click', () => window.print()); // #12
btnSlides.addEventListener('click', () => {
  if (currentSlideSource) void enterMarpSlideMode(currentSlideSource);
});
btnExport.addEventListener('click', async () => {
  btnExport.disabled = true;
  btnExport.classList.add('toolbar-btn-active');
  try {
    const htmlFrame = viewer.querySelector('.html-preview-frame') as HTMLIFrameElement | null;
    const jsonTree = viewer.querySelector('.json-view-tree') as HTMLElement | null;
    const isHtmlPreviewActive = htmlFrame && jsonTree && jsonTree.style.display !== 'none';

    if (isHtmlPreviewActive) {
      const cleanName = currentFilePath?.split('/').pop()?.replace(/\.[^.]+$/, '') || 'document';
      const filename = cleanName + '.png';
      await captureHtmlFullPage(htmlFrame, filename);
      return;
    }

    const { domToPng } = await import('modern-screenshot');

    // Temporarily apply export-mode styling in-place
    document.documentElement.classList.add('export-mode');

    // Wait for reflow
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));

    const dataUrl = await domToPng(viewer, {
      scale: 2,
      backgroundColor: getComputedStyle(document.body).getPropertyValue('background-color'),
    });

    document.documentElement.classList.remove('export-mode');

    const a = document.createElement('a');
    a.href = dataUrl;
    a.download = (currentFilePath?.replace(/\.[^.]+$/, '') || 'document') + '.png';
    a.click();
  } catch (err) {
    document.documentElement.classList.remove('export-mode');
    console.error('Export failed:', err);
  } finally {
    btnExport.disabled = false;
    btnExport.classList.remove('toolbar-btn-active');
  }
});
fileInput.addEventListener('change', handleFileSelect);
document.addEventListener('drop', handleDrop);
document.addEventListener('dragover', (e) => { e.preventDefault(); document.body.classList.add('dragging'); });
document.addEventListener('dragleave', () => document.body.classList.remove('dragging'));
document.addEventListener('keydown', handleKeyboard);

// Hash change navigation (#9)
window.addEventListener('hashchange', () => {
  const parsed = parseHash();

  if (parsed.comparePaths !== null) {
    if (!compareActive || !sameStringArray(parsed.comparePaths, _currentComparePaths)) {
      void renderCompare(parsed.comparePaths);
    }
    return;
  }

  if (parsed.albumPath !== null) {
    if (compareActive || parsed.albumPath !== _currentAlbumPath || parsed.albumRecursive !== _currentAlbumRecursive) {
      void loadAlbumView(parsed.albumPath, parsed.albumRecursive);
    }
    return;
  }

  if (!parsed.path) {
    leaveCompareViewForNavigation();
    return;
  }
  leaveCompareViewForNavigation();
  if (parsed.path !== currentFilePath) {
    if (parsed.line != null) {
      setPendingLineJump('left', { line: parsed.line, lineEnd: parsed.lineEnd });
    }
    void loadServerFile(parsed.path);
  } else if (parsed.line != null) {
    scrollToLine(parsed.line, parsed.lineEnd, viewer, 'left');
  } else {
    clearLineHighlights();
    setHighlightedLine('left', null);
  }
});
