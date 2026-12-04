import { readPref, writePref } from './prefs';

export type Theme =
  | 'light'
  | 'dark'
  | 'paper'
  | 'whiteboard'
  | 'handwritten'
  | 'sakura'
  | 'matrix'
  | 'cyberpunk'
  | 'ascii'
  | 'origami'
  | 'newspaper'
  | 'galaxy'
  | 'blueprint'
  | 'solarized'
  | 'tokyo'
  | 'aurora'
  | 'glass'
  | 'holo'
  | 'highcontrast'
  | 'ocean'
  | 'eink'
  | 'cyanotype'
  | 'linen'
  | 'dotmatrix'
  | 'ledger'
  | 'plaintext'
  | 'braille'
  | 'qiita'
  | 'zenn'
  | 'novel'
  | 'note';

export const THEMES: readonly Theme[] = [
  'light',
  'dark',
  'paper',
  'whiteboard',
  'handwritten',
  'sakura',
  'matrix',
  'cyberpunk',
  'ascii',
  'origami',
  'newspaper',
  'galaxy',
  'blueprint',
  'solarized',
  'tokyo',
  'aurora',
  'glass',
  'holo',
  'highcontrast',
  'ocean',
  'eink',
  'cyanotype',
  'linen',
  'dotmatrix',
  'ledger',
  'plaintext',
  'braille',
  'qiita',
  'zenn',
  'novel',
  'note',
];

const STORAGE_KEY = 'md-viewer-theme';

function getSystemTheme(): Theme {
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function isValidTheme(v: string | null): v is Theme {
  return v != null && (THEMES as readonly string[]).includes(v);
}

export function getTheme(): Theme {
  const stored = readPref(STORAGE_KEY);
  return isValidTheme(stored) ? stored : getSystemTheme();
}

export function setTheme(theme: Theme): void {
  writePref(STORAGE_KEY, theme);
  document.documentElement.setAttribute('data-theme', theme);
  updateIcon(theme);
  updateMenuActive(theme);
}

function updateIcon(theme: Theme) {
  for (const t of THEMES) {
    const icon = document.getElementById(`icon-theme-${t}`);
    if (icon) (icon as HTMLElement).style.display = t === theme ? 'block' : 'none';
  }
}

function updateMenuActive(theme: Theme) {
  const menu = document.getElementById('theme-menu');
  if (!menu) return;
  menu.querySelectorAll<HTMLButtonElement>('[data-theme-value]').forEach((btn) => {
    const isActive = btn.dataset.themeValue === theme;
    btn.classList.toggle('theme-menu-item-active', isActive);
    btn.setAttribute('aria-checked', isActive ? 'true' : 'false');
  });
}

export function initTheme(): Theme {
  const theme = getTheme();
  setTheme(theme);
  return theme;
}
