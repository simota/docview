import { fileIcon } from './filetree';
import { escapeHtml } from './html-escape';
import { readPref, writePref } from './prefs';

type TabSelectCallback = (path: string) => void;
/**
 * Called when the active tab is closed, with the tab that became active in
 * its place, or null when no tab is left. Closing an inactive tab is silent.
 */
type ActiveTabClosedCallback = (nextActivePath: string | null) => void;

type TabKind = 'file' | 'compare';

export interface Tab {
  path: string;
  name: string;
  kind?: TabKind;
}

export class TabBar {
  private container: HTMLElement;
  private tabs: Tab[] = [];
  private activePath: string | null = null;
  private onSelect: TabSelectCallback;
  private onActiveTabClosed: ActiveTabClosedCallback;

  constructor(container: HTMLElement, onSelect: TabSelectCallback, onActiveTabClosed: ActiveTabClosedCallback) {
    this.container = container;
    this.onSelect = onSelect;
    this.onActiveTabClosed = onActiveTabClosed;
  }

  open(path: string) {
    if (!this.tabs.find((t) => t.path === path)) {
      const parts = path.split('/');
      const name = parts.pop() || path;
      this.tabs.push({ path, name });
    }
    this.activePath = path;
    this.render();
  }

  close(path: string) {
    const idx = this.tabs.findIndex((t) => t.path === path);
    if (idx === -1) return;
    this.tabs.splice(idx, 1);

    if (this.activePath === path) {
      const next = this.tabs[Math.min(idx, this.tabs.length - 1)];
      this.activePath = next?.path || null;
      this.onActiveTabClosed(this.activePath);
    }
    this.render();
  }

  /** Open or re-activate a compare tab titled `title`, without callbacks. */
  openCompareTab(tabPath: string, title: string) {
    const existing = this.tabs.find((t) => t.path === tabPath);
    if (existing) {
      existing.name = title;
      existing.kind = 'compare';
    } else {
      this.tabs.push({ path: tabPath, name: title, kind: 'compare' });
    }
    this.activePath = tabPath;
    this.render();
  }

  /** Remove a tab without callbacks; closing the active one leaves none active. */
  removeTabSilently(tabPath: string) {
    const idx = this.tabs.findIndex((t) => t.path === tabPath);
    if (idx < 0) return;
    this.tabs.splice(idx, 1);
    if (this.activePath === tabPath) this.activePath = null;
    this.render();
  }

  setActive(path: string) {
    this.activePath = path;
    this.render();
  }

  get count() {
    return this.tabs.length;
  }

  get active() {
    return this.activePath;
  }

  private dragSrcIdx = -1;

  private render() {
    if (this.tabs.length <= 1) {
      this.container.style.display = 'none';
      return;
    }

    this.container.style.display = '';
    this.container.innerHTML = this.tabs.map((tab) => {
      const isActive = tab.path === this.activePath;
      const safePath = escapeHtml(tab.path);
      let labelHtml: string;
      let titleAttr = safePath;
      let extraClass = '';
      if (tab.kind === 'compare') {
        // Compare tabs use a custom name and dedicated icon.
        const compareIcon =
          '<svg class="tab-icon" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="8" height="16" rx="1"/><rect x="13" y="4" width="8" height="16" rx="1"/></svg>';
        labelHtml = `${compareIcon}<span class="tab-filename">${escapeHtml(tab.name)}</span>`;
        titleAttr = escapeHtml(tab.name);
        extraClass = 'tab-compare';
      } else {
        const parts = tab.path.split('/');
        const fileName = parts[parts.length - 1] ?? tab.path;
        const parentDir = parts.length >= 2 ? parts[parts.length - 2] : null;
        const icon = fileIcon(fileName);
        labelHtml = parentDir
          ? `${icon}<span class="tab-parent">${escapeHtml(parentDir)}/</span><span class="tab-filename">${escapeHtml(fileName)}</span>`
          : `${icon}<span class="tab-filename">${escapeHtml(fileName)}</span>`;
      }
      return `<div class="tab-item ${extraClass} ${isActive ? 'active' : ''}" data-path="${safePath}" title="${titleAttr}" draggable="true">
        <span class="tab-name">${labelHtml}</span>
        <button class="tab-close" data-path="${safePath}" title="Close">&times;</button>
      </div>`;
    }).join('');

    const items = this.container.querySelectorAll<HTMLElement>('.tab-item');
    items.forEach((el, idx) => {
      el.addEventListener('click', (e) => {
        if ((e.target as HTMLElement).classList.contains('tab-close')) return;
        const path = el.dataset.path;
        if (path && path !== this.activePath) {
          this.activePath = path;
          this.onSelect(path);
          this.render();
        }
      });

      // Drag & drop reorder
      el.addEventListener('dragstart', (e) => {
        this.dragSrcIdx = idx;
        el.classList.add('tab-dragging');
        e.dataTransfer!.effectAllowed = 'move';
      });
      el.addEventListener('dragend', () => {
        this.dragSrcIdx = -1;
        el.classList.remove('tab-dragging');
        this.container.querySelectorAll('.tab-drop-before, .tab-drop-after').forEach((d) => {
          d.classList.remove('tab-drop-before', 'tab-drop-after');
        });
      });
      el.addEventListener('dragover', (e) => {
        e.preventDefault();
        e.dataTransfer!.dropEffect = 'move';
        const rect = el.getBoundingClientRect();
        const mid = rect.left + rect.width / 2;
        el.classList.toggle('tab-drop-before', e.clientX < mid);
        el.classList.toggle('tab-drop-after', e.clientX >= mid);
      });
      el.addEventListener('dragleave', () => {
        el.classList.remove('tab-drop-before', 'tab-drop-after');
      });
      el.addEventListener('drop', (e) => {
        e.preventDefault();
        if (this.dragSrcIdx < 0 || this.dragSrcIdx === idx) return;
        const rect = el.getBoundingClientRect();
        const mid = rect.left + rect.width / 2;
        const targetIdx = e.clientX < mid ? idx : idx + 1;
        const [moved] = this.tabs.splice(this.dragSrcIdx, 1);
        const insertAt = targetIdx > this.dragSrcIdx ? targetIdx - 1 : targetIdx;
        this.tabs.splice(insertAt, 0, moved);
        this.dragSrcIdx = -1;
        this.render();
      });
    });

    this.container.querySelectorAll<HTMLButtonElement>('.tab-close').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const path = btn.dataset.path;
        if (path) this.close(path);
      });
    });
  }
}

// --- Recent files (#15) ---
const RECENT_KEY = 'docview-recent';
const MAX_RECENT = 20;

export function addRecent(path: string) {
  const list = getRecent().filter((p) => p !== path);
  list.unshift(path);
  if (list.length > MAX_RECENT) list.length = MAX_RECENT;
  try { writePref(RECENT_KEY, JSON.stringify(list)); } catch { /* ignore */ }
}

export function getRecent(): string[] {
  try {
    const value: unknown = JSON.parse(readPref(RECENT_KEY) || '[]');
    return Array.isArray(value) ? value.filter((path): path is string => typeof path === 'string').slice(0, MAX_RECENT) : [];
  } catch { return []; }
}
