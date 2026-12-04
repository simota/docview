// Unified locator: parses a user-entered string into a navigation target.
//
// Accepted forms:
//   - Local path:        "docs/guide.md", "/docs/guide.md", "./docs/guide.md"
//   - Hash only:         "#file=docs/guide.md&line=42"
//   - Same-origin URL:   "http://localhost:4000/#file=docs/guide.md&line=42"
//   - Remote URL:        "https://example.com/README.md"   (Phase 3)
//   - File URL:          "file:///abs/root/docs/guide.md"  (must be under rootPath)

export type LocatorResult =
  | { kind: 'local'; path: string; line: number | null; lineEnd: number | null }
  | { kind: 'remote'; url: string }
  | { kind: 'invalid'; reason: string };

export interface LocatorOptions {
  currentOrigin?: string;
  // Absolute path of the served directory (from /api/info); required for file: URLs.
  rootPath?: string | null;
}

export function resolveLocator(input: string, options: LocatorOptions = {}): LocatorResult {
  const raw = input.trim();
  if (!raw) return { kind: 'invalid', reason: 'Empty input' };

  if (raw.startsWith('#')) return parseHashFragment(raw);

  const url = tryParseUrl(raw);
  if (url) {
    if (url.protocol === 'file:') return resolveFileUrl(url, options.rootPath ?? null);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return { kind: 'invalid', reason: `Unsupported protocol: ${url.protocol}` };
    }
    const origin = options.currentOrigin ?? (typeof location !== 'undefined' ? location.origin : '');
    if (origin && url.origin === origin) return parseHashFragment(url.hash || '');
    return { kind: 'remote', url: url.href };
  }

  return { kind: 'local', path: normalizePath(raw), line: null, lineEnd: null };
}

// Maps a file: URL onto a path relative to the served directory. The server
// still enforces containment; this only translates the absolute form.
function resolveFileUrl(url: URL, rootPath: string | null): LocatorResult {
  if (url.host && url.host !== 'localhost') {
    return { kind: 'invalid', reason: `Unsupported file URL host: ${url.host}` };
  }
  if (!rootPath) return { kind: 'invalid', reason: 'Server root path is unavailable' };

  let abs: string;
  try { abs = decodeURIComponent(url.pathname); } catch {
    return { kind: 'invalid', reason: 'Malformed file URL' };
  }
  // Windows: file:///C:/dir → "/C:/dir"; the root arrives as "C:\dir".
  const windows = /^\/[A-Za-z]:\//.test(abs);
  if (windows) abs = abs.slice(1);
  const root = rootPath.replace(/\\/g, '/').replace(/\/+$/, '');
  const fold = (s: string) => (windows ? s.toLowerCase() : s);

  if (!fold(abs).startsWith(`${fold(root)}/`)) {
    return { kind: 'invalid', reason: `Outside the served directory: ${abs}` };
  }
  const rel = abs.slice(root.length + 1);
  if (!rel) return { kind: 'invalid', reason: 'File URL points to the served directory itself' };
  return { kind: 'local', path: normalizePath(rel), line: null, lineEnd: null };
}

function tryParseUrl(raw: string): URL | null {
  try { return new URL(raw); } catch { return null; }
}

/**
 * Parse a `line=` hash value: `N` or `N-M` (1-based, inclusive; a reversed
 * range is swapped). Anything else — zero, unsafe integers, junk — yields
 * { line: null, lineEnd: null }. `lineEnd` is null for a single line.
 */
export function parseLineSpec(lineStr: string | null): { line: number | null; lineEnd: number | null } {
  const m = lineStr?.match(/^(\d+)(?:-(\d+))?$/);
  if (!m) return { line: null, lineEnd: null };
  let line = parseInt(m[1], 10);
  let lineEnd = m[2] ? parseInt(m[2], 10) : null;
  if (lineEnd !== null && lineEnd < line) [line, lineEnd] = [lineEnd, line];
  const valid = (n: number) => Number.isSafeInteger(n) && n >= 1;
  if (!valid(line) || (lineEnd !== null && !valid(lineEnd))) return { line: null, lineEnd: null };
  return { line, lineEnd };
}

function parseHashFragment(hash: string): LocatorResult {
  const body = hash.startsWith('#') ? hash.slice(1) : hash;
  if (!body) return { kind: 'invalid', reason: 'Empty hash fragment' };
  const params = new URLSearchParams(body);
  const path = params.get('file');
  if (!path) return { kind: 'invalid', reason: "Missing 'file=' parameter in hash" };

  const { line, lineEnd } = parseLineSpec(params.get('line'));
  return { kind: 'local', path: normalizePath(path), line, lineEnd };
}

// Server-side path-traversal protection is authoritative — this normalization
// is purely cosmetic so user-entered shapes resolve to the same canonical key.
function normalizePath(p: string): string {
  let out = p.trim();
  if (out.startsWith('/')) out = out.slice(1);
  out = out.replace(/^\.\//, '').replace(/\/+/g, '/');
  return out;
}
