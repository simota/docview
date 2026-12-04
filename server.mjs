import { createServer } from 'node:http';
import { createReadStream, readFileSync, realpathSync } from 'node:fs';
import { readFile, readdir, stat, lstat, realpath, open } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { join, resolve, relative, extname, basename, dirname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, execFile } from 'node:child_process';
import { Readable } from 'node:stream';
import { isIP } from 'node:net';
import chokidar from 'chokidar';
import Papa from 'papaparse';
import { createRegexSearch } from './lib/server-regex.mjs';
import { hasUtf8Bom, detectEncoding, decodeTextBuffer } from './lib/text-decode.mjs';
import { mapWithConcurrency, forEachOrdered } from './lib/concurrency.mjs';
import { FileDerivedCache } from './lib/file-cache.mjs';
import { scanStat, scanReaddir, scanReadFile } from './lib/adaptive-fs.mjs';
import {
  parseDimensions, buildDimensions, parsePngTextChunksFromFile,
  extractExif, extractPngColorInfo, detectAiProvenance,
  readC2pa, detectC2paFromBytes, humanSize,
} from './lib/image-meta.mjs';

const __dirname = fileURLToPath(new URL('.', import.meta.url));
const distDir = join(__dirname, 'dist');

// --- Friendly error reporting ---

const ERROR_HINTS = {
  EACCES: {
    title: 'アクセス権限エラー (EACCES)',
    meaning: 'ファイル・ディレクトリ、またはポートへのアクセスが許可されていません。',
    causes: [
      '1024 未満のポート (80, 443 など) を管理者権限なしで使おうとしている',
      '対象ディレクトリやファイルに読み取り権限がない',
    ],
    fixes: [
      '--port 4000 のように 1024 以上のポート番号を指定してください',
      'ls -la <ディレクトリ> で権限を確認してください (自分が読めるか)',
      '別のディレクトリに移動するか、権限を付与してから再実行してください',
    ],
  },
  EADDRINUSE: {
    title: 'ポートが既に使われています (EADDRINUSE)',
    meaning: '指定したポートは他のプロセスが使用中です。',
    causes: [
      '別の docview / 開発サーバが同じポートで起動している',
      '前回の起動プロセスが終了しきれていない',
    ],
    fixes: [
      'docview --port 4001 のように別のポートを指定してください',
      'lsof -i :<port> (macOS/Linux) で使用中のプロセスを特定できます',
      'Windows の場合: netstat -ano | findstr :<port>',
    ],
  },
  ENOENT: {
    title: 'ファイル・ディレクトリが見つかりません (ENOENT)',
    meaning: '指定したパスが存在しません。',
    causes: ['パス名の打ち間違い', 'ファイルが移動・削除された'],
    fixes: [
      'ls で対象のパスが存在するか確認してください',
      '相対パスは現在のディレクトリ (pwd) を基準にします',
      'スペースを含むパスは引用符で囲ってください: docview "My Docs"',
    ],
  },
  EADDRNOTAVAIL: {
    title: 'バインドできないアドレスです (EADDRNOTAVAIL)',
    meaning: '指定したネットワークアドレスがこのマシンで利用できません。',
    causes: ['ホスト名やIPが間違っている', 'ネットワーク設定の問題'],
    fixes: ['localhost または 127.0.0.1 を使用してください'],
  },
  EMFILE: {
    title: 'ファイルディスクリプタが不足しています (EMFILE)',
    meaning: 'OS が許可するオープン可能なファイル数の上限に達しました。',
    causes: ['非常に大量のファイルを監視しようとしている'],
    fixes: [
      'ulimit -n 10240 で上限を引き上げてください (macOS/Linux)',
      'docview <ディレクトリ> でファイル数の少ないディレクトリを指定してください',
    ],
  },
};

function searchUrl(query) {
  return `https://www.google.com/search?q=${encodeURIComponent(query)}`;
}

function formatFriendlyError(err) {
  const code = err && err.code;
  const hint = code && ERROR_HINTS[code];
  const lines = [];
  lines.push('');
  lines.push('  エラーが発生しました');
  lines.push('  ───────────────────────────────');
  if (hint) {
    lines.push(`  種類:  ${hint.title}`);
    lines.push(`  説明:  ${hint.meaning}`);
    lines.push('');
    lines.push('  考えられる原因:');
    hint.causes.forEach((c) => lines.push(`    - ${c}`));
    lines.push('');
    lines.push('  解決方法:');
    hint.fixes.forEach((f) => lines.push(`    - ${f}`));
  } else {
    lines.push(`  ${err && err.message ? err.message : String(err)}`);
    if (code) lines.push(`  コード: ${code}`);
    lines.push('');
    lines.push('  このエラーの意味が分からない場合は、下の検索リンクを開いてみてください。');
  }
  lines.push('');
  lines.push('  この問題の解決策を検索:');
  lines.push(`    ${searchUrl(`node.js ${code || (err && err.message) || 'error'}`)}`);
  if (err && err.message) {
    lines.push('');
    lines.push('  元のエラーメッセージ (そのまま検索にも使えます):');
    lines.push(`    ${err.message}`);
  }
  lines.push('  ───────────────────────────────');
  lines.push('');
  return lines.join('\n');
}

function reportAndExit(err, { exitCode = 1 } = {}) {
  try {
    process.stderr.write(formatFriendlyError(err));
  } catch {
    console.error(err);
  }
  process.exit(exitCode);
}

process.on('uncaughtException', (err) => reportAndExit(err));
process.on('unhandledRejection', (err) => reportAndExit(err instanceof Error ? err : new Error(String(err))));

// --- Encoding detection helpers (lib/text-decode.mjs) ---

async function readFileText(filePath) {
  return decodeTextBuffer(await readFile(filePath));
}

/** readFileText for whole-tree scans (see lib/adaptive-fs.mjs). */
async function scanReadFileText(filePath) {
  return decodeTextBuffer(await scanReadFile(filePath));
}

/**
 * Create a Readable stream of UTF-8 text from a file, auto-detecting encoding.
 * For UTF-8 files, uses createReadStream directly.
 * For non-UTF-8 files, reads the entire file, decodes, and wraps as a stream.
 */
async function createTextReadStream(filePath) {
  // Sample first 4KB to detect encoding
  const { open } = await import('node:fs/promises');
  const fh = await open(filePath, 'r');
  try {
    const sample = Buffer.alloc(4096);
    const { bytesRead } = await fh.read(sample, 0, 4096, 0);
    const encoding = detectEncoding(sample.subarray(0, bytesRead));
    if (encoding === 'utf-8') {
      return createReadStream(filePath, { encoding: 'utf-8', start: hasUtf8Bom(sample) ? 3 : 0 });
    }
    // Non-UTF-8: read full file, decode, return as stream
    const buf = await readFile(filePath);
    const text = new TextDecoder(encoding).decode(buf);
    return Readable.from([text]);
  } finally {
    await fh.close();
  }
}

// Parse CLI args
const args = process.argv.slice(2);
let targetDir = process.cwd();
let initialFile = null;
// --single: serve only the given file. Directory walks and the watcher never
// enumerate its siblings, so a huge parent directory stays cheap.
let singleFile = false;
let port = 4000;
// Bind loopback-only by default so the viewer (and its unauthenticated APIs)
// is not reachable from other machines on the LAN. Opt in with --host.
let host = '127.0.0.1';
// Extra Host header names to serve (e.g. a LAN hostname with --host 0.0.0.0).
const allowedHosts = new Set();
let remoteEnabled = true;
let allowPrivateRemote = false;
let remoteMaxSize = 5 * 1024 * 1024; // 5 MB default
// Default: relaxed TLS so self-signed / corporate-MITM CAs don't block fetches.
// Users who want strict verification can opt in with --remote-strict-tls.
let remoteInsecureTls = true;

for (let i = 0; i < args.length; i++) {
  if (args[i] === '--port' || args[i] === '-p') {
    const raw = args[++i];
    // Strict integer match: reject "4e3", "1.5", "80abc", empty, etc.
    if (typeof raw !== 'string' || !/^\d+$/.test(raw)) {
      reportAndExit(Object.assign(
        new Error(`ポート番号が不正です: "${raw}" (1〜65535 の整数を指定してください)`),
        { code: 'EINVALIDPORT' },
      ));
    }
    const parsed = Number(raw);
    if (parsed < 1 || parsed > 65535) {
      reportAndExit(Object.assign(
        new Error(`ポート番号が範囲外です: "${raw}" (1〜65535 の整数を指定してください)`),
        { code: 'EINVALIDPORT' },
      ));
    }
    port = parsed;
  } else if (args[i] === '--host') {
    const raw = args[++i];
    if (typeof raw !== 'string' || raw.length === 0) {
      reportAndExit(Object.assign(
        new Error(`--host の値が不正です: "${raw}" (例: 0.0.0.0 で LAN 公開)`),
        { code: 'EINVALIDHOST' },
      ));
    }
    host = raw;
  } else if (args[i] === '--allowed-host') {
    const raw = args[++i];
    const name = typeof raw === 'string' && raw.length > 0 ? hostnameOf(raw) : null;
    if (!name) {
      reportAndExit(Object.assign(
        new Error(`--allowed-host の値が不正です: "${raw}" (例: my-mac.local)`),
        { code: 'EINVALIDHOST' },
      ));
    }
    allowedHosts.add(name);
  } else if (args[i] === '--no-remote') {
    remoteEnabled = false;
  } else if (args[i] === '--allow-private-remote') {
    allowPrivateRemote = true;
  } else if (args[i] === '--remote-max-size') {
    const raw = args[++i];
    if (typeof raw !== 'string' || !/^\d+$/.test(raw)) {
      reportAndExit(Object.assign(
        new Error(`--remote-max-size の値が不正です: "${raw}" (バイト数を整数で指定してください)`),
        { code: 'EINVALIDREMOTESIZE' },
      ));
    }
    const parsedSize = Number(raw);
    if (!Number.isSafeInteger(parsedSize) || parsedSize < 1) {
      reportAndExit(Object.assign(
        new Error(`--remote-max-size の値が範囲外です: "${raw}" (1 以上のバイト数を指定してください)`),
        { code: 'EINVALIDREMOTESIZE' },
      ));
    }
    remoteMaxSize = parsedSize;
  } else if (args[i] === '--single') {
    singleFile = true;
  } else if (args[i] === '--remote-strict-tls') {
    remoteInsecureTls = false;
  } else if (args[i] === '--remote-insecure-tls') {
    // No-op — insecure is already the default. Retained so old invocations
    // don't fail.
    remoteInsecureTls = true;
  } else if (!args[i].startsWith('-')) {
    const resolved = resolve(args[i]);
    try {
      const s = await stat(resolved);
      if (s.isFile()) {
        targetDir = dirname(resolved);
        initialFile = basename(resolved);
      } else {
        targetDir = resolved;
      }
    } catch {
      // Path doesn't exist yet — treat as directory
      targetDir = resolved;
    }
  }
}

if (singleFile && !initialFile) {
  reportAndExit(Object.assign(
    new Error('--single には既存のファイルパスを指定してください'),
    { code: 'EINVALIDSINGLE' },
  ));
}

try {
  targetDir = await realpath(targetDir);
} catch {
  // Non-existent roots are handled by the existing friendly error flow later.
}

// --- Directory ignore rules -------------------------------------------------
// Built-in directory names that are almost always build artifacts, vendored
// dependencies, caches, or VCS metadata. They are excluded everywhere the tree
// is walked (file tree, search, backlinks, media scan) and from the watcher so
// real repos do not flood the UI with generated noise.
//
// NOTE: hidden *files* (e.g. `.env`, `.docview.css`) are intentionally NOT
// excluded — only hidden *directories* are. We therefore do not honor
// `.gitignore` automatically, because `.env` is commonly git-ignored yet users
// expect to view it here. Project-specific exclusions go in `.docviewignore`.
const DEFAULT_IGNORED_DIRS = new Set([
  'node_modules', '.git', '.hg', '.svn',
  'dist', 'build', 'out', 'target', 'vendor', 'coverage',
  '.next', '.nuxt', '.svelte-kit', '.cache', '.turbo',
  '.docview-cache', '__pycache__', '.pytest_cache', '.mypy_cache',
]);

/**
 * Compile one `.docviewignore` line (gitignore-style, no negation) into a
 * matcher. Patterns containing `/` are anchored to the directory-relative
 * path; bare names match any entry's basename. `*` matches within a path
 * segment, `**` matches across segments.
 */
function compileIgnorePattern(pattern) {
  const hasSlash = pattern.includes('/');
  const body = pattern.replace(/^\/+|\/+$/g, '');
  const rx = body
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*+|\?/g, (m) => (m === '?' ? '[^/]' : m.length >= 2 ? '.*' : '[^/]*'));
  return { hasSlash, re: new RegExp('^' + rx + '$') };
}

function loadDocviewIgnore(dir) {
  let raw;
  try {
    raw = readFileSync(join(dir, '.docviewignore'), 'utf8');
  } catch {
    return [];
  }
  return raw
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'));
}

let docviewIgnoreLines = loadDocviewIgnore(targetDir);
let docviewIgnorePatterns = docviewIgnoreLines.map(compileIgnorePattern);

// Re-read `.docviewignore` so edits take effect without a server restart.
// Called at the start of each directory-walking handler (tree/search/etc).
function refreshDocviewIgnore() {
  docviewIgnoreLines = loadDocviewIgnore(targetDir);
  docviewIgnorePatterns = docviewIgnoreLines.map(compileIgnorePattern);
}



/** Test a user `.docviewignore` pattern set against an entry. */
function matchesIgnorePattern(name, relPath) {
  const rel = relPath.replace(/\\/g, '/');
  for (const { hasSlash, re } of docviewIgnorePatterns) {
    if (hasSlash ? re.test(rel) : re.test(name)) return true;
  }
  return false;
}

/**
 * Should this directory entry be skipped while walking the tree? Skips the
 * built-in ignored dirs, all hidden directories, and any `.docviewignore`
 * match. `relPath` is the directory's path relative to the served root.
 */
function shouldSkipDir(name, relPath) {
  if (DEFAULT_IGNORED_DIRS.has(name)) return true;
  if (name.startsWith('.')) return true;
  return matchesIgnorePattern(name, relPath);
}

/** Should this file entry be skipped? Only `.docviewignore` matches apply —
 *  hidden files (e.g. `.env`) remain visible. */
function shouldSkipFile(name, relPath) {
  return matchesIgnorePattern(name, relPath);
}

const SUPPORTED_EXTENSIONS = new Set([
  // Markdown
  '.md', '.markdown', '.mdx', '.txt',
  // HTML (rendered in a sandboxed iframe by the frontend)
  '.html', '.htm',
  // Diagrams
  '.mmd', '.mermaid',
  // Data
  '.json', '.jsonl', '.ndjson', '.yaml', '.yml', '.csv', '.tsv',
  // Office / iWork documents (listed and served as binary; browser preview is handled by the frontend)
  '.xls', '.xlsx', '.ppt', '.pptx', '.numbers', '.pages', '.key',
  // PDF (streamed with Range support; rendered by the browser's built-in viewer in an iframe)
  '.pdf',
  // Config
  '.toml', '.ini', '.conf', '.env', '.cfg', '.properties',
  // Logs
  '.log',
  // Crontab
  '.cron', '.crontab',
  // Images
  '.png', '.jpg', '.jpeg', '.gif', '.svg', '.webp', '.bmp', '.ico',
  // Videos (Phase 1 — see docs/design/video-support.md)
  '.mp4', '.m4v', '.webm', '.ogv', '.mov',
]);

// crontab ファイルは拡張子を持たないことが多い (例: crontab, /etc/crontab)
const CRON_FILENAMES = new Set(['crontab']);
function isSupportedFilename(name) {
  const lower = name.toLowerCase();
  // `extname('.env')` is '' in Node, so bare dotfiles whose whole name matches a
  // supported extension (e.g. `.env`) are matched against the full name too.
  return (
    SUPPORTED_EXTENSIONS.has(extname(lower)) ||
    SUPPORTED_EXTENSIONS.has(lower) ||
    CRON_FILENAMES.has(lower)
  );
}

const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.svg', '.webp', '.bmp', '.ico']);
const VIDEO_EXTENSIONS = new Set(['.mp4', '.m4v', '.webm', '.ogv', '.mov']);
const OFFICE_EXTENSIONS = new Set(['.xls', '.xlsx', '.ppt', '.pptx', '.numbers', '.pages', '.key']);
const PDF_EXTENSIONS = new Set(['.pdf']);
// Binary formats: never read as text (line counts, full-text search, in-file search).
function isBinaryExt(ext) {
  return IMAGE_EXTENSIONS.has(ext) || VIDEO_EXTENSIONS.has(ext) || OFFICE_EXTENSIONS.has(ext) || PDF_EXTENSIONS.has(ext);
}
const SEARCH_CONTEXT_LINES = 20;
// Largest file the directory-wide full-text search will read whole. Bigger
// files are skipped so a huge fixture can't block the event loop (see searchDir).
const MAX_SEARCH_FILE_BYTES = 10 * 1024 * 1024; // 10 MB
const MAX_SEARCH_FILE_BYTES_BIG = BigInt(MAX_SEARCH_FILE_BYTES);

// Whole-corpus scans (search, backlinks, link check) read this many files
// concurrently; results are still consumed in walk order.
const SCAN_CONCURRENCY = 16;
// Regex search sends files to its worker in batches of this size.
const REGEX_BATCH_FILES = 64;
const REGEX_BATCH_CHARS = 2 * 1024 * 1024;
// Values derived from file contents (lowercased text for search, links for
// backlinks / link check), re-validated by stat on every use. The budget
// holds a ~200 MB text corpus (about 60k notes of ~3.4 KB); files beyond it
// are simply read on every scan as before.
const FILE_CACHE_MAX_BYTES = 256 * 1024 * 1024;
const fileCache = new FileDerivedCache(FILE_CACHE_MAX_BYTES);
const utf8Encoder = new TextEncoder();
const REDACTED = '[REDACTED]';
const SECRET_KEY_RE =
  /(?:^|[_\-\s.])(password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|client[_-]?secret|authorization|auth[_-]?token|bearer|cookie|session)(?:$|[_\-\s.])/i;

// Match keys separately so quoted and structured values can be consumed whole.
const KEY_VALUE_RE = /(["']?)([A-Za-z_][A-Za-z0-9_.-]*)(\1[ \t]*[:=][ \t]*)/g;

const BEARER_RE = /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi;
const JWT_RE = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;
const HEX_SECRET_RE = /\b[a-f0-9]{32,}\b/gi;
const TOKENISH_RE = /\b(?=[A-Za-z0-9._~+/=-]{28,}\b)(?=[A-Za-z0-9._~+/=-]*[A-Za-z])(?=[A-Za-z0-9._~+/=-]*\d)[A-Za-z0-9._~+/=-]+\b/g;


function isLikelySecretKey(key) {
  if (typeof key !== 'string') return false;
  const normalized = key.replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2').replace(/([a-z0-9])([A-Z])/g, '$1_$2');
  return SECRET_KEY_RE.test(normalized);
}


/** Redact the entire assigned value, including spaces, escapes and containers. */
function maskKeyValues(text) {
  const re = new RegExp(KEY_VALUE_RE.source, 'g');
  let out = '';
  let last = 0;
  let match;
  while ((match = re.exec(text)) !== null) {
    if (!isLikelySecretKey(match[2])) continue;
    const start = re.lastIndex;
    const first = text[start];
    if (first === undefined || /[\r\n]/.test(first)) continue;
    let end = start;
    let quote = '';
    const stack = [];
    if (first === '"' || first === "'") quote = first;
    if (quote) {
      end++;
      while (end < text.length) {
        if (text[end] === '\\') { end += 2; continue; }
        if (text[end++] === quote) break;
      }
    } else if (first === '{' || first === '[') {
      for (; end < text.length; end++) {
        const ch = text[end];
        if (quote) {
          if (ch === '\\') { end++; continue; }
          if (ch === quote) quote = '';
        } else if (ch === '"' || ch === "'") quote = ch;
        else if (ch === '{' || ch === '[') stack.push(ch);
        else if (ch === '}' || ch === ']') {
          stack.pop();
          if (!stack.length) { end++; break; }
        }
      }
    } else if (!match[1] && /(?:authorization|cookie)$/i.test(match[2])) {
      // Header values include schemes and multiple cookies separated by spaces.
      while (end < text.length && !/[\r\n]/.test(text[end])) end++;
    } else {
      while (end < text.length && !/[\s,;&}\]"']/.test(text[end])) end++;
    }
    if (end === start) continue;
    const valueQuote = first === '"' || first === "'" ? first : '';
    out += text.slice(last, start) + valueQuote + REDACTED + valueQuote;
    last = end;
    re.lastIndex = end;
  }
  return out + text.slice(last);
}

function maskSecrets(text) {
  if (!text) return text;
  return maskKeyValues(text)
    .replace(BEARER_RE, (_match, prefix) => `${prefix}${REDACTED}`)
    .replace(JWT_RE, REDACTED)
    .replace(HEX_SECRET_RE, REDACTED)
    .replace(TOKENISH_RE, (match) => {
      if (!/[A-Z]/.test(match) && !/[+/=_-]/.test(match)) return match;
      return REDACTED;
    });
}

// --- Remote URL fetching (Phase 3) ---
// Primary gate: URL path extension must be in SUPPORTED_EXTENSIONS.
// Secondary gate: Content-Type must be in REMOTE_MIME_ALLOW (used when URL has no / unsupported ext).
// Hard deny: Content-Type in REMOTE_MIME_DENY is rejected even if the extension is allowed.
const REMOTE_MIME_ALLOW = new Set([
  'text/markdown', 'text/x-markdown', 'text/plain',
  'application/json', 'application/yaml', 'application/x-yaml',
  'text/yaml', 'text/x-yaml',
  'text/csv', 'text/tab-separated-values',
  'application/x-ndjson', 'application/jsonl',
  'application/toml', 'text/x-toml', 'text/x-ini', 'text/x-properties',
  'image/png', 'image/jpeg', 'image/gif', 'image/svg+xml',
  'image/webp', 'image/bmp', 'image/x-icon', 'image/vnd.microsoft.icon',
  'application/pdf',
]);
const REMOTE_MIME_DENY = new Set([
  'text/html', 'application/xhtml+xml',
  'text/javascript', 'application/javascript', 'application/x-javascript',
]);

function isPrivateIPv4(ip) {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((p) => !Number.isFinite(p) || p < 0 || p > 255)) return true;
  const [a, b] = parts;
  if (a === 0) return true;             // "this network"
  if (a === 10) return true;            // RFC1918
  if (a === 127) return true;           // loopback
  if (a === 169 && b === 254) return true;  // link-local (AWS metadata etc.)
  if (a === 172 && b >= 16 && b <= 31) return true;  // RFC1918
  if (a === 192 && b === 168) return true;           // RFC1918
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT RFC6598
  if (a >= 224) return true;            // multicast / reserved
  return false;
}

function isPrivateIPv6(ip) {
  // WHATWG URLs normalize expanded and dotted IPv6 spellings alike. Mapped
  // IPv4 addresses become hexadecimal (::ffff:7f00:1), not dotted decimal.
  const lower = new URL(`http://[${ip}]/`).hostname.slice(1, -1);
  const v4Mapped = lower.match(/^::ffff:([\da-f]+):([\da-f]+)$/);
  if (v4Mapped) {
    const high = parseInt(v4Mapped[1], 16);
    const low = parseInt(v4Mapped[2], 16);
    return isPrivateIPv4(`${high >>> 8}.${high & 255}.${low >>> 8}.${low & 255}`);
  }
  if (lower === '::1' || lower === '::') return true;
  if ((parseInt(lower.split(':')[0], 16) & 0xffc0) === 0xfe80) return true; // link-local fe80::/10
  if (lower.startsWith('fc') || lower.startsWith('fd')) return true;      // ULA
  if (lower.startsWith('ff')) return true;                                 // multicast
  return false;
}

function isPrivateAddress(ip, family) {
  if (family === 6) return isPrivateIPv6(ip);
  return isPrivateIPv4(ip);
}

function normalizeContentType(ct) {
  return (ct || '').split(';')[0].trim().toLowerCase();
}

/**
 * Fetch a remote URL with SSRF and content-type guards.
 * Re-resolves DNS on every hop (original + redirects) to prevent rebinding.
 *
 * Returns one of:
 *   { status: 200, body: Buffer, contentType, sourceUrl, lastModified }
 *   { status, error }   // any error condition
 */
async function fetchRemoteUrl(rawUrl, config, hopsLeft = 3) {
  const { maxSize, allowPrivate, insecureTls = false, timeoutMs = 5000 } = config;

  let urlObj;
  try { urlObj = new URL(rawUrl); } catch {
    return { status: 400, error: 'Invalid URL' };
  }
  if (urlObj.protocol !== 'http:' && urlObj.protocol !== 'https:') {
    return { status: 400, error: `Unsupported protocol: ${urlObj.protocol}` };
  }

  const ext = extname(urlObj.pathname).toLowerCase();
  const extAllowed = ext.length > 0 && SUPPORTED_EXTENSIONS.has(ext);
  const hasExt = ext.length > 0;
  if (hasExt && !extAllowed) {
    return { status: 415, error: `Unsupported file extension: ${ext}` };
  }

  if (!urlObj.hostname) {
    return { status: 400, error: 'URL has no hostname' };
  }

  // DNS lookup (re-done for every hop — guards against rebinding)
  let address, family;
  try {
    const { lookup } = await import('node:dns/promises');
    const hostname = urlObj.hostname.replace(/^\[|\]$/g, '');
    const result = await lookup(hostname, { verbatim: true });
    address = result?.address;
    family = result?.family;
  } catch (err) {
    return { status: 502, error: `DNS lookup failed for ${urlObj.hostname}: ${err.message}` };
  }
  if (typeof address !== 'string' || !address) {
    return { status: 502, error: `DNS lookup returned no address for ${urlObj.hostname}` };
  }
  const ipVersion = isIP(address);
  if (ipVersion === 0) {
    return { status: 502, error: `DNS lookup returned invalid IP for ${urlObj.hostname}: ${address}` };
  }
  // Trust isIP over the DNS-reported family — Node has surfaced family
  // values outside {4, 6} in rare environments, which breaks net.connect.
  const numericFamily = ipVersion === 6 ? 6 : 4;

  if (!allowPrivate && isPrivateAddress(address, numericFamily)) {
    return { status: 403, error: `Refusing to fetch private/loopback address (${address})` };
  }

  const lib = urlObj.protocol === 'https:' ? await import('node:https') : await import('node:http');
  // Connect directly to the resolved IP so Node skips its own DNS lookup —
  // this closes the rebinding window between our check and the connect call
  // without needing a custom `lookup` hook (which has been unreliable across
  // Node versions). The Host header keeps the origin server's virtual host
  // routing intact, and servername drives TLS SNI.
  const port = urlObj.port || (urlObj.protocol === 'https:' ? 443 : 80);
  const hostHeader = urlObj.port ? `${urlObj.hostname}:${urlObj.port}` : urlObj.hostname;

  return new Promise((resolve) => {
    const reqOptions = {
      method: 'GET',
      host: address,
      path: urlObj.pathname + urlObj.search,
      port,
      headers: {
        // Fresh request — no cookies / auth leakage
        'Host': hostHeader,
        'User-Agent': 'DocView-Remote/1.0',
        'Accept': '*/*',
        'Accept-Encoding': 'identity',
      },
      timeout: timeoutMs,
      servername: isIP(urlObj.hostname.replace(/^\[|\]$/g, '')) ? '' : urlObj.hostname, // TLS SNI is for DNS names
    };
    if (urlObj.protocol === 'https:' && insecureTls) {
      // User opted into skipping cert verification — common when operating
      // behind a corporate TLS-inspecting proxy. Scope is per-request only.
      reqOptions.rejectUnauthorized = false;
    }

    const req = lib.request(reqOptions, (remoteRes) => {
      const status = remoteRes.statusCode ?? 502;

      // Manual redirect handling — re-validate at every hop
      if (status >= 300 && status < 400 && remoteRes.headers.location) {
        remoteRes.resume();
        if (hopsLeft <= 0) {
          resolve({ status: 502, error: 'Too many redirects' });
          return;
        }
        let nextUrl;
        try { nextUrl = new URL(remoteRes.headers.location, rawUrl).href; }
        catch { resolve({ status: 502, error: 'Invalid redirect target' }); return; }
        resolve(fetchRemoteUrl(nextUrl, config, hopsLeft - 1));
        return;
      }

      if (status < 200 || status >= 300) {
        remoteRes.resume();
        resolve({ status: 502, error: `Remote returned ${status}` });
        return;
      }

      const ct = normalizeContentType(remoteRes.headers['content-type']);
      if (ct && REMOTE_MIME_DENY.has(ct)) {
        remoteRes.resume();
        resolve({ status: 415, error: `Content-Type ${ct} is not allowed` });
        return;
      }
      // If no extension signal, require MIME allow-list match
      if (!extAllowed) {
        if (!ct || !REMOTE_MIME_ALLOW.has(ct)) {
          remoteRes.resume();
          resolve({ status: 415, error: ct ? `Content-Type ${ct} is not in the allow list` : 'Missing Content-Type' });
          return;
        }
      }

      const lengthHeader = remoteRes.headers['content-length'];
      if (lengthHeader && Number(lengthHeader) > maxSize) {
        remoteRes.resume();
        resolve({ status: 413, error: `Remote content exceeds ${maxSize} bytes` });
        return;
      }

      const chunks = [];
      let total = 0;
      remoteRes.on('data', (chunk) => {
        total += chunk.length;
        if (total > maxSize) {
          remoteRes.destroy();
          resolve({ status: 413, error: `Remote content exceeds ${maxSize} bytes` });
          return;
        }
        chunks.push(chunk);
      });
      remoteRes.on('end', () => {
        resolve({
          status: 200,
          body: Buffer.concat(chunks),
          contentType: remoteRes.headers['content-type'] || 'application/octet-stream',
          sourceUrl: urlObj.href,
          lastModified: remoteRes.headers['last-modified'] || null,
        });
      });
      remoteRes.on('error', (err) => resolve({ status: 502, error: `Stream error: ${err.message}` }));
    });

    req.on('timeout', () => { req.destroy(); resolve({ status: 504, error: 'Remote request timed out' }); });
    req.on('error', (err) => resolve({ status: 502, error: `Request error: ${err.message}` }));
    req.end();
  });
}

const IMAGE_MIME = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.gif': 'image/gif', '.svg': 'image/svg+xml', '.webp': 'image/webp',
  '.bmp': 'image/bmp', '.ico': 'image/x-icon',
};

const VIDEO_MIME = {
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.webm': 'video/webm',
  '.ogv': 'video/ogg',
  '.mov': 'video/quicktime',
};

const OFFICE_MIME = {
  '.xls': 'application/vnd.ms-excel',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.ppt': 'application/vnd.ms-powerpoint',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.numbers': 'application/vnd.apple.numbers',
  '.pages': 'application/vnd.apple.pages',
  '.key': 'application/vnd.apple.keynote',
};

// Served files are untrusted. HTML and SVG opened directly in a tab (e.g.
// "open image in new tab") would otherwise run their scripts on the DocView
// origin and read every file through the API. A CSP sandbox gives them an
// opaque origin instead; <img>, fetch() and the srcdoc preview are unaffected.
const DOCUMENT_SANDBOX_CSP = {
  '.html': 'sandbox allow-scripts',
  '.htm': 'sandbox allow-scripts',
  '.svg': 'sandbox',
};

function documentSandboxHeaders(ext) {
  const csp = DOCUMENT_SANDBOX_CSP[ext];
  return csp ? { 'Content-Security-Policy': csp } : {};
}

const TEXT_MIME = {
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.svg': 'image/svg+xml',
};

// Stream a binary file with HTTP Range support (206 Partial Content).
// <video> seeking and the browser PDF viewer's incremental loading both depend
// on this — without it, seek bars are dead and large files lock up the browser.
function streamWithRange(req, res, resolved, fileStat, baseHeaders) {
  const total = fileStat.size;
  const rangeHeader = req.headers['range'];
  const headers = { ...baseHeaders, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store' };

  let start = 0;
  let end = total - 1;
  if (rangeHeader) {
    const range = parseRange(rangeHeader, total);
    if (!range) {
      res.writeHead(416, { ...headers, 'Content-Range': `bytes */${total}`, 'Content-Length': '0' });
      res.end();
      return;
    }
    ({ start, end } = range);
    res.writeHead(206, {
      ...headers,
      'Content-Range': `bytes ${start}-${end}/${total}`,
      'Content-Length': String(end - start + 1),
    });
  } else {
    res.writeHead(200, { ...headers, 'Content-Length': String(total) });
  }
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  const stream = createReadStream(resolved, rangeHeader ? { start, end } : undefined);
  stream.on('error', () => { try { res.destroy(); } catch { /* ignore */ } });
  res.on('close', () => stream.destroy());
  stream.pipe(res);
}

// PDF responses are framed by the SPA (<iframe src="/api/file?path=…pdf">), so the
// global X-Frame-Options: DENY must be relaxed to SAMEORIGIN. The CSP header is
// dropped because it only governs HTML documents and older Chrome builds refused
// to load the built-in PDF viewer under a restrictive object-src.
function pdfHeaders(res, mtime) {
  res.removeHeader('Content-Security-Policy');
  return { 'Content-Type': 'application/pdf', 'X-Frame-Options': 'SAMEORIGIN', 'X-File-Mtime': mtime };
}

async function serveRawFile(req, res, filePath) {
  const resolved = await safePath(filePath);
  if (!resolved) {
    res.writeHead(403, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Access denied' }));
    return;
  }

  try {
    const fileStat = await stat(resolved);
    const mtime = fileStat.mtime.toISOString();
    const ext = extname(resolved).toLowerCase();

    if (IMAGE_EXTENSIONS.has(ext)) {
      const content = await readFile(resolved);
      const mime = IMAGE_MIME[ext] || 'application/octet-stream';
      res.writeHead(200, { 'Content-Type': mime, 'Cache-Control': 'max-age=5', 'X-File-Mtime': mtime, ...documentSandboxHeaders(ext) });
      res.end(content);
      return;
    }

    if (VIDEO_EXTENSIONS.has(ext)) {
      const mime = VIDEO_MIME[ext] || 'application/octet-stream';
      streamWithRange(req, res, resolved, fileStat, { 'Content-Type': mime, 'X-File-Mtime': mtime });
      return;
    }

    if (PDF_EXTENSIONS.has(ext)) {
      streamWithRange(req, res, resolved, fileStat, pdfHeaders(res, mtime));
      return;
    }

    if (OFFICE_EXTENSIONS.has(ext)) {
      if (fileStat.isDirectory()) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: `Cannot stream package directory: ${filePath}` }));
        return;
      }
      const mime = OFFICE_MIME[ext] || 'application/octet-stream';
      res.writeHead(200, {
        'Content-Type': mime,
        'Content-Length': String(fileStat.size),
        'Cache-Control': 'no-store',
        'X-File-Mtime': mtime,
      });
      if (req.method === 'HEAD') {
        res.end();
        return;
      }
      const stream = createReadStream(resolved);
      stream.on('error', () => { try { res.destroy(); } catch { /* ignore */ } });
      res.on('close', () => stream.destroy());
      stream.pipe(res);
      return;
    }

    const content = await readFileText(resolved);
    res.writeHead(200, { 'Content-Type': TEXT_MIME[ext] || 'text/plain; charset=utf-8', 'X-File-Mtime': mtime, ...documentSandboxHeaders(ext) });
    res.end(content);
  } catch {
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'File not found' }));
  }
}

/**
 * Parse an HTTP Range header against a known total size.
 *
 * Supports:
 *   - bytes=START-END   inclusive byte range
 *   - bytes=START-      from START to end of file
 *   - bytes=-SUFFIX     last SUFFIX bytes of file
 *
 * Returns { start, end } (both inclusive) or null when the range is malformed
 * or unsatisfiable. Caller is responsible for emitting 416 vs 200 vs 206.
 */
function parseRange(header, total) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header || '');
  if (!m) return null;
  const startStr = m[1];
  const endStr = m[2];
  let start = startStr === '' ? null : parseInt(startStr, 10);
  let end = endStr === '' ? null : parseInt(endStr, 10);
  if (start === null && end === null) return null;
  if (start === null) {
    // Suffix length form: bytes=-SUFFIX
    if (end === 0) return null; // ambiguous — treat as unsatisfiable
    start = Math.max(0, total - end);
    end = total - 1;
  }
  if (end === null || end >= total) end = total - 1;
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  if (start < 0 || start > end || start >= total) return null;
  return { start, end };
}

async function readJsonRequestBody(req, maxBytes = 16 * 1024) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > maxBytes) {
      req.resume();
      const err = new Error('Request body too large');
      err.status = 413;
      throw err;
    }
    chunks.push(chunk);
  }
  try {
    // A UTF-8 character may cross TCP chunks. Decode only after joining the
    // bytes; converting each chunk separately corrupts non-ASCII filenames.
    return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
  } catch {
    const err = new Error('Invalid JSON');
    err.status = 400;
    throw err;
  }
}

function getOpenCommand(filePath) {
  if (process.platform === 'darwin') return { command: 'open', args: [filePath] };
  if (process.platform === 'win32') return { command: 'explorer.exe', args: [filePath] };
  if (process.platform === 'linux') return { command: 'xdg-open', args: [filePath] };
  return null;
}

async function launchDefaultApp(filePath) {
  const spec = getOpenCommand(filePath);
  if (!spec) {
    const err = new Error(`Opening files is not supported on ${process.platform}`);
    err.status = 501;
    throw err;
  }
  const child = spawn(spec.command, spec.args, {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  });
  // Spawn failures (for example a missing xdg-open) are asynchronous. Handle
  // them before reporting success instead of crashing the HTTP server later.
  await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('spawn', resolve);
  });
  child.unref();
  return spec;
}

function isTrustedLocalHostname(hostname) {
  const lower = (hostname || '').toLowerCase();
  return lower === 'localhost' || lower === '127.0.0.1' || lower === '::1' || lower === '[::1]';
}

/** Hostname part of a Host / URL authority, lower-cased, without port or IPv6 brackets. */
function hostnameOf(authority) {
  try {
    return new URL(`http://${authority}`).hostname.replace(/^\[|\]$/g, '').toLowerCase();
  } catch {
    return null;
  }
}

// DNS rebinding guard: a page on attacker.example can re-resolve its own name
// to 127.0.0.1 and then read every API response as "same-origin". The browser
// still sends `Host: attacker.example`, so only names that cannot be rebound
// (IP literals, localhost) plus the bind name and explicit --allowed-host
// entries are served.
function isAllowedHostHeader(hostHeader) {
  if (hostHeader === undefined) return true; // HTTP/1.0 clients; browsers always send Host
  const name = hostnameOf(hostHeader);
  if (!name) return false;
  if (isIP(name) || name === 'localhost' || name.endsWith('.localhost')) return true;
  return name === host.toLowerCase() || allowedHosts.has(name);
}

// CSRF guard for state-changing requests: a cross-site page can POST a
// text/plain "simple request" without a CORS preflight. Browsers attach Origin
// to every cross-origin POST, so require it (when present) to match Host.
function isCrossOriginWrite(req) {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return false;
  const fetchSite = String(req.headers['sec-fetch-site'] || '').toLowerCase();
  if (fetchSite === 'cross-site' || fetchSite === 'same-site') return true;
  const origin = req.headers.origin;
  if (!origin) return false;
  try {
    return new URL(origin).host !== req.headers.host;
  } catch {
    return true;
  }
}

function isTrustedOpenRequest(req) {
  const origin = req.headers.origin;
  if (!origin) return false;
  const host = req.headers.host;
  if (!host) return false;
  const fetchSite = String(req.headers['sec-fetch-site'] || '').toLowerCase();
  if (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none') return false;
  try {
    const originUrl = new URL(origin);
    return originUrl.host === host && isTrustedLocalHostname(originUrl.hostname);
  } catch {
    return false;
  }
}

// --- Minimal ZIP writer (STORE method, no external deps) ---
// Produces a standards-compliant .zip archive in memory from a list of
// { name: string, data: Buffer } entries. Uses method=0 (stored) so there
// is no deflate cost; image files are already compressed.

const CRC32_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    t[i] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i++) {
    c = (c >>> 8) ^ CRC32_TABLE[(c ^ buf[i]) & 0xFF];
  }
  return (c ^ 0xFFFFFFFF) >>> 0;
}

function buildZip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const data = entry.data;
    const crc = crc32(data);
    const size = data.length;

    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);      // local file header signature
    lfh.writeUInt16LE(20, 4);              // version needed
    lfh.writeUInt16LE(0x0800, 6);          // general purpose flag (UTF-8 name)
    lfh.writeUInt16LE(0, 8);               // method = store
    lfh.writeUInt16LE(0, 10);              // mod time
    lfh.writeUInt16LE(0x21, 12);           // mod date (1980-01-01)
    lfh.writeUInt32LE(crc, 14);
    lfh.writeUInt32LE(size, 18);           // compressed size
    lfh.writeUInt32LE(size, 22);           // uncompressed size
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(0, 28);              // extra field length
    locals.push(lfh, nameBuf, data);

    const cdh = Buffer.alloc(46);
    cdh.writeUInt32LE(0x02014b50, 0);      // central dir header signature
    cdh.writeUInt16LE(0x031E, 4);          // version made by (UNIX + 3.0)
    cdh.writeUInt16LE(20, 6);              // version needed
    cdh.writeUInt16LE(0x0800, 8);          // general purpose flag
    cdh.writeUInt16LE(0, 10);              // method
    cdh.writeUInt16LE(0, 12);              // mod time
    cdh.writeUInt16LE(0x21, 14);           // mod date
    cdh.writeUInt32LE(crc, 16);
    cdh.writeUInt32LE(size, 20);
    cdh.writeUInt32LE(size, 24);
    cdh.writeUInt16LE(nameBuf.length, 28);
    cdh.writeUInt16LE(0, 30);              // extra length
    cdh.writeUInt16LE(0, 32);              // comment length
    cdh.writeUInt16LE(0, 34);              // disk number start
    cdh.writeUInt16LE(0, 36);              // internal attrs
    cdh.writeUInt32LE(0, 38);              // external attrs
    cdh.writeUInt32LE(offset, 42);         // LFH offset
    centrals.push(cdh, nameBuf);

    offset += lfh.length + nameBuf.length + data.length;
  }

  const centralSize = centrals.reduce((s, b) => s + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);       // end of central dir signature
  eocd.writeUInt16LE(0, 4);                // disk number
  eocd.writeUInt16LE(0, 6);                // disk with central dir
  eocd.writeUInt16LE(entries.length, 8);   // entries on this disk
  eocd.writeUInt16LE(entries.length, 10);  // total entries
  eocd.writeUInt32LE(centralSize, 12);     // central dir size
  eocd.writeUInt32LE(offset, 16);          // central dir offset
  eocd.writeUInt16LE(0, 20);               // comment length

  return Buffer.concat([...locals, ...centrals, eocd]);
}

// SSE clients
const sseClients = new Set();

// File tree builder
// Per-entry checks and stats within a directory are independent, so a few
// run concurrently instead of one syscall round trip at a time.
// Subdirectories are still walked one at a time, which keeps the in-flight
// work (and memory) per request bounded. Results keep readdir order before
// sorting, so the output is unchanged.
const TREE_STAT_CONCURRENCY = 8;

/**
 * Directory entries visible to the tree, search and other scanners. With
 * --single only the served file is listed, and nothing below the root.
 */
async function listDir(dir) {
  if (!singleFile) return scanReaddir(dir, { withFileTypes: true });
  if (dir !== targetDir) return [];
  // lstat instead of readdir: Stats has the same isDirectory/isSymbolicLink
  // methods as a Dirent, and the sibling count no longer matters.
  try {
    return [Object.assign(await lstat(join(dir, initialFile)), { name: initialFile })];
  } catch {
    return [];
  }
}

/**
 * Absolute and served-root-relative ('/'-separated) paths of the readdir
 * entry `name` in `dir`, where `relDir` is `dir` relative to the root ('' for
 * the root). Identical to join(dir, name) and
 * relative(targetDir, …).replace(/\\/g, '/') — `dir` is already normalized
 * and entry names contain no path separator — without re-normalizing the
 * whole path for every entry of a large tree.
 */
function childPaths(dir, relDir, name) {
  const fullPath = dir.endsWith(sep) ? dir + name : dir + sep + name;
  const relName = name.includes('\\') ? name.replace(/\\/g, '/') : name;
  return { fullPath, relPath: relDir ? `${relDir}/${relName}` : relName };
}

/**
 * Every non-directory entry below `dir` that the full-text scanners consider
 * (symlinks escaping the root, ignored dirs and ignored files are skipped),
 * depth-first in readdir order. Lazy: directories are listed only as the
 * consumer gets to them, so an early stop also stops the walk.
 */
async function* walkServedFiles(dir, relDir = '') {
  const entries = await listDir(dir);
  for (const entry of entries) {
    const { fullPath, relPath } = childPaths(dir, relDir, entry.name);
    if (entry.isSymbolicLink() && !await safePath(relPath)) continue;
    if (entry.isDirectory()) {
      if (shouldSkipDir(entry.name, relPath)) continue;
      yield* walkServedFiles(fullPath, relPath);
    } else {
      if (shouldSkipFile(entry.name, relPath)) continue;
      yield { name: entry.name, fullPath, relPath };
    }
  }
}

/** Tree of `dir` (the served root, or a directory at root-relative `relDir`). */
async function buildTree(dir, relDir = '') {
  const entries = await listDir(dir);
  const items = await mapWithConcurrency(entries, TREE_STAT_CONCURRENCY, (entry) => buildTreeEntry(entry, dir, relDir));
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (item && item.type === 'dir') {
      const children = await buildTree(childPaths(dir, relDir, entries[i].name).fullPath, item.path);
      if (children.length > 0) item.children = children;
      else items[i] = null;
    }
  }
  const kept = items.filter(Boolean);

  // Sort: dirs first, then files, alphabetically
  kept.sort((a, b) => {
    if (a.type !== b.type) return a.type === 'dir' ? -1 : 1;
    return a.name.localeCompare(b.name);
  });

  return kept;
}

/**
 * Tree item for one directory entry, or null when it is not listed.
 * Directories come back without `children`; buildTree walks them afterwards.
 */
async function buildTreeEntry(entry, dir, relDir) {
  const { fullPath, relPath } = childPaths(dir, relDir, entry.name);
  if (entry.isSymbolicLink() && !await safePath(relPath)) return null;

  if (entry.isDirectory()) {
    if (isSupportedFilename(entry.name) && OFFICE_EXTENSIONS.has(extname(entry.name).toLowerCase())) {
      if (shouldSkipFile(entry.name, relPath)) return null;
      let size;
      let mtime;
      try {
        const st = await scanStat(fullPath);
        size = st.size;
        mtime = st.mtime.toISOString();
      } catch {
        // Directory package disappeared between readdir and stat — skip metadata
      }
      return { name: entry.name, path: relPath, type: 'file', size, mtime };
    }
    // Skip built-in/ignored/hidden dirs but allow hidden files (e.g. .env).
    if (shouldSkipDir(entry.name, relPath)) return null;
    return { name: entry.name, path: relPath, type: 'dir', children: null };
  }
  if (isSupportedFilename(entry.name)) {
    if (shouldSkipFile(entry.name, relPath)) return null;
    let size;
    let mtime;
    try {
      const st = await scanStat(fullPath);
      size = st.size;
      mtime = st.mtime.toISOString();
    } catch {
      // File disappeared between readdir and stat — skip metadata
    }
    return { name: entry.name, path: relPath, type: 'file', size, mtime };
  }
  return null;
}

// Safe path resolution (prevent traversal + symlink bypass)
async function safePath(reqPath) {
  const resolved = resolve(targetDir, reqPath);
  // Check string prefix with trailing separator to prevent /docs-secret bypass
  const safePrefix = targetDir.endsWith(sep) ? targetDir : targetDir + sep;
  if (resolved !== targetDir && !resolved.startsWith(safePrefix)) return null;
  try {
    // Resolve symlinks to real path and re-check
    const real = await realpath(resolved);
    const realBase = await realpath(targetDir);
    const realPrefix = realBase.endsWith(sep) ? realBase : realBase + sep;
    if (real !== realBase && !real.startsWith(realPrefix)) return null;
    return real;
  } catch (err) {
    // Path is inside the boundary but missing — return it so the caller's
    // stat/read fails with ENOENT and surfaces 404 instead of 403.
    if (err && err.code === 'ENOENT') return resolved;
    return null;
  }
}

/**
 * Resolve one link for /api/backlinks, mirroring the viewer: Markdown
 * destinations resolve like URLs against the source file and are
 * percent-decoded (resolveDocumentResource), and wiki links default to `.md`.
 * Only unqualified wiki links also match by name in any folder (`byName`).
 * Null for external links and destinations that cannot be resolved.
 */
function resolveBacklinkCandidate(link, sourcePath, isWiki) {
  let dest = link.trim();
  if (isWiki) {
    dest = dest.split(/[?#]/)[0].trim();
    if (dest && !(dest.split('/').pop() || '').includes('.')) dest += '.md';
  } else if (dest.startsWith('<')) {
    const close = dest.indexOf('>');
    dest = dest.slice(1, close === -1 ? undefined : close);
  } else {
    dest = dest.split(/\s/)[0]; // drop an optional "title"
  }
  if (!dest || /^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(dest)) return null;
  try {
    const base = sourcePath.split('/').map(encodeURIComponent).join('/');
    const resolved = decodeURIComponent(new URL(dest, `https://docview.invalid/${base}`).pathname.slice(1));
    // `sub%2Fnotes` names a folder just like `sub/notes` once decoded.
    const qualified = decodeURIComponent(dest).includes('/');
    return { resolved, name: basename(resolved), byName: isWiki && !qualified };
  } catch {
    return null;
  }
}

/**
 * Every inline Markdown link and wiki link in `content` (a file at
 * `sourcePath`) that resolves inside the served tree, in source order, with
 * its 1-based line — what /api/backlinks matches against a target. Depends
 * only on the file, so it is cached per file version.
 */
function extractBacklinkCandidates(content, sourcePath) {
  const linkRegex = /\[(?:[^\]]*)\]\(([^)]+)\)|\[\[([^\]|]+)(?:\|[^\]]*?)?\]\]/g;
  const out = [];
  let line = 1;
  let counted = 0;
  let match;
  while ((match = linkRegex.exec(content)) !== null) {
    const isWiki = match[1] === undefined;
    const candidate = resolveBacklinkCandidate(isWiki ? match[2] : match[1], sourcePath, isWiki);
    if (!candidate) continue;
    for (let i = content.indexOf('\n', counted); i !== -1 && i < match.index; i = content.indexOf('\n', i + 1)) line++;
    counted = match.index;
    candidate.line = line;
    out.push(candidate);
  }
  return out;
}

// --- Link check ---
// Finds relative links in Markdown documents whose target does not exist,
// resolving them exactly like the viewer does (URL resolution against the
// source file; wiki links default to `.md` and are relative to the source).

const LINK_CHECK_EXT = new Set(['.md', '.markdown', '.mdx']);
const LINK_CHECK_MAX_FILES = 5000;
const LINK_CHECK_MAX_BROKEN = 1000;

/** Blank out code spans/blocks (keeping newlines) so links inside code are ignored. */
function stripMarkdownCode(text) {
  const blank = (m) => m.replace(/[^\n]/g, ' ');
  return text
    .replace(/^( {0,3})(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^\1?\2[`~]*[ \t]*$|(?![\s\S]))/gm, blank)
    .replace(/(`+)(?!`)[\s\S]*?[^`]\1(?!`)/g, blank)
    .replace(/<!--[\s\S]*?-->/g, blank);
}

/** Extract { raw, dest, kind, index } for every inline, image, reference and wiki link. */
function extractMarkdownLinks(text) {
  const links = [];
  const inline = /(!?)\[(?:[^\]\\]|\\.)*\]\(\s*(<[^>\n]*>|[^\s)]+)(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\s*\)/g;
  let m;
  while ((m = inline.exec(text)) !== null) {
    let dest = m[2];
    if (dest.startsWith('<')) dest = dest.slice(1, -1);
    links.push({ raw: m[0], dest, kind: m[1] ? 'image' : 'link', index: m.index });
  }
  const reference = /^ {0,3}\[[^\]\n]+\]:\s*(<[^>\n]*>|\S+)/gm;
  while ((m = reference.exec(text)) !== null) {
    let dest = m[1];
    if (dest.startsWith('<')) dest = dest.slice(1, -1);
    links.push({ raw: m[0].trim(), dest, kind: 'reference', index: m.index });
  }
  const wiki = /\[\[([^[\]\n|]+)(?:\|[^[\]\n]*)?\]\]/g;
  while ((m = wiki.exec(text)) !== null) {
    const target = m[1].trim();
    const suffixStart = target.search(/[?#]/);
    const path = suffixStart < 0 ? target : target.slice(0, suffixStart);
    const filename = path.split('/').pop() || '';
    const dest = path && !filename.includes('.') ? `${path}.md${suffixStart < 0 ? '' : target.slice(suffixStart)}` : target;
    links.push({ raw: m[0], dest, kind: 'wiki', index: m.index });
  }
  return links.sort((a, b) => a.index - b.index);
}

/** Resolve a link destination against its source file; null for external/in-page links. */
function resolveLinkTarget(dest, sourcePath) {
  const d = dest.trim();
  if (!d || d.startsWith('#') || /^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(d)) return null;
  try {
    const base = sourcePath.split('/').map(encodeURIComponent).join('/');
    const resolvedUrl = new URL(d, `https://docview.invalid/${base}`);
    return decodeURIComponent(resolvedUrl.pathname.slice(1));
  } catch {
    return undefined; // malformed — reported as broken
  }
}

/** Links of a Markdown document (code blanked out) with their 1-based line. */
function extractMarkdownLinksWithLines(content) {
  const text = stripMarkdownCode(content.replace(/\r\n?/g, '\n'));
  const lineStarts = [0];
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) lineStarts.push(i + 1);
  const lineOf = (index) => {
    let lo = 0;
    let hi = lineStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (lineStarts[mid] <= index) lo = mid; else hi = mid - 1;
    }
    return lo + 1;
  };
  return extractMarkdownLinks(text).map((l) => ({ raw: l.raw, dest: l.dest, kind: l.kind, line: lineOf(l.index) }));
}

async function checkLinks(scope) {
  refreshDocviewIgnore();
  const docs = [];
  const nameIndex = new Map(); // basename -> [relPath]
  let truncated = false;

  async function walk(dir, relDir) {
    let entries;
    try { entries = await listDir(dir); } catch { return; }
    for (const entry of entries) {
      const { fullPath, relPath: rel } = childPaths(dir, relDir, entry.name);
      if (entry.isSymbolicLink() && !await safePath(rel)) continue;
      let isDir = entry.isDirectory();
      if (entry.isSymbolicLink()) {
        try { isDir = (await scanStat(fullPath)).isDirectory(); } catch { continue; }
      }
      if (isDir) {
        if (shouldSkipDir(entry.name, rel)) continue;
        await walk(fullPath, rel);
      } else {
        if (shouldSkipFile(entry.name, rel)) continue;
        const list = nameIndex.get(entry.name) || [];
        list.push(rel);
        nameIndex.set(entry.name, list);
        if (!LINK_CHECK_EXT.has(extname(entry.name).toLowerCase())) continue;
        if (scope && rel !== scope && !rel.startsWith(`${scope}/`)) continue;
        if (docs.length >= LINK_CHECK_MAX_FILES) { truncated = true; continue; }
        docs.push({ rel, fullPath });
      }
    }
  }
  await walk(targetDir, '');

  const existsCache = new Map();
  async function exists(relPath) {
    if (existsCache.has(relPath)) return existsCache.get(relPath);
    let ok = false;
    const resolved = await safePath(relPath);
    if (resolved) {
      try { await scanStat(resolved); ok = true; } catch { ok = false; }
    }
    existsCache.set(relPath, ok);
    return ok;
  }

  const broken = [];
  let totalLinks = 0;
  docs.sort((a, b) => a.rel.localeCompare(b.rel));
  // Documents load (and parse) concurrently; broken links are still checked
  // and collected in sorted document order, so the cap cuts at the same place.
  async function loadDocLinks(doc) {
    try {
      const st = await scanStat(doc.fullPath, { bigint: true });
      if (st.size > MAX_SEARCH_FILE_BYTES_BIG) return null;
      const cached = fileCache.get(doc.fullPath, st, 'checkLinks');
      if (cached !== undefined) return cached;
      const links = extractMarkdownLinksWithLines(await scanReadFileText(doc.fullPath));
      let size = 64;
      for (const l of links) size += 64 + (l.raw.length + l.dest.length) * 2;
      fileCache.set(doc.fullPath, st, 'checkLinks', links, size);
      return links;
    } catch {
      return null;
    }
  }

  async function checkDoc(links, doc) {
    if (!links) return true;
    for (const link of links) {
      const target = resolveLinkTarget(link.dest, doc.rel);
      if (target === null) continue;
      totalLinks++;
      let reason = null;
      if (target === undefined) reason = 'invalid';
      else if (target !== '' && !await exists(target)) reason = 'missing'; // '' is the served root
      if (!reason) continue;
      const item = {
        source: doc.rel,
        line: link.line,
        kind: link.kind,
        link: link.kind === 'wiki' ? link.raw : link.dest,
        target: target ?? null,
        reason,
        suggestions: [],
      };
      if (target) {
        const candidates = nameIndex.get(basename(target)) || [];
        item.suggestions = candidates.filter((c) => c !== target).slice(0, 3);
      }
      broken.push(item);
      if (broken.length >= LINK_CHECK_MAX_BROKEN) { truncated = true; return false; }
    }
    return true;
  }

  await forEachOrdered(docs, SCAN_CONCURRENCY, loadDocLinks, checkDoc);
  return { scope: scope || '', scannedFiles: docs.length, totalLinks, broken, truncated };
}

// --- Git history (read-only) ---
// Only `git log` / `git show <rev>:<file>` are run, via execFile (no shell),
// with a validated revision, a timeout and an output cap. Paths go through
// safePath first, so history is limited to files inside the served root.

const GIT_REV_RE = /^(?:HEAD(?:~\d{1,4})?|[0-9a-f]{7,40})$/;
const GIT_MAX_SHOW_BYTES = 8 * 1024 * 1024;

function runGit(cwd, gitArgs, { maxBuffer = 1024 * 1024, encoding = 'utf8' } = {}) {
  return new Promise((resolvePromise, rejectPromise) => {
    execFile('git', [
      // Never run repo-configured helpers for these read-only queries.
      '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null',
      '--no-pager', ...gitArgs,
    ], {
      cwd,
      encoding,
      maxBuffer,
      timeout: 5000,
      windowsHide: true,
      env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' },
    }, (err, stdout, stderr) => {
      if (err) {
        const e = new Error(String(stderr || err.message || 'git failed').trim().split('\n')[0]);
        e.code = err.code;
        rejectPromise(e);
        return;
      }
      resolvePromise(stdout);
    });
  });
}

/** Resolve a request path to an existing regular file inside the root, or send an error. */
async function resolveGitTarget(res, reqPath) {
  if (!reqPath) {
    sendJson(res, 400, { error: 'Missing path parameter' });
    return null;
  }
  const resolved = await safePath(reqPath);
  if (!resolved) {
    sendJson(res, 403, { error: 'Access denied' });
    return null;
  }
  try {
    const s = await stat(resolved);
    if (!s.isFile()) {
      sendJson(res, 400, { error: `Not a file: ${reqPath}` });
      return null;
    }
  } catch {
    sendJson(res, 404, { error: 'File not found' });
    return null;
  }
  return resolved;
}

function sendJson(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

const GIT_STATUS_MAX_ENTRIES = 5000;

/**
 * Working-tree status of files under the served root, keyed by root-relative
 * path: modified | added | untracked | deleted | renamed. Null outside a repo.
 */
async function gitWorkingTreeStatus() {
  refreshDocviewIgnore();
  const realRoot = await realpath(targetDir);
  let toplevel;
  try {
    toplevel = (await runGit(realRoot, ['rev-parse', '--show-toplevel'])).trim();
  } catch {
    return null;
  }
  const out = await runGit(realRoot, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--', singleFile ? `:(literal)${initialFile}` : '.'], { maxBuffer: 8 * 1024 * 1024 });
  const files = {};
  let count = 0;
  let truncated = false;
  const parts = out.split('\0');
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i];
    if (entry.length < 4) continue;
    const code = entry.slice(0, 2);
    const repoPath = entry.slice(3);
    // Renames/copies are followed by the original path as a separate field.
    if (code[0] === 'R' || code[0] === 'C') i++;
    if (code === '!!') continue;
    const rel = relative(realRoot, join(toplevel, repoPath)).replace(/\\/g, '/');
    if (!rel || rel.startsWith('../') || rel === '..') continue;
    // Match the tree: skipped / .docviewignore'd paths are not reported.
    const segments = rel.split('/');
    let hidden = shouldSkipFile(segments[segments.length - 1], rel);
    for (let j = 1; j < segments.length && !hidden; j++) {
      hidden = shouldSkipDir(segments[j - 1], segments.slice(0, j).join('/'));
    }
    if (hidden) continue;
    let state = 'modified';
    if (code === '??') state = 'untracked';
    else if (code[0] === 'A' || code[1] === 'A') state = 'added';
    else if (code[0] === 'D' || code[1] === 'D') state = 'deleted';
    else if (code[0] === 'R' || code[0] === 'C') state = 'renamed';
    files[rel] = state;
    if (++count >= GIT_STATUS_MAX_ENTRIES) { truncated = true; break; }
  }
  return { files, truncated };
}

async function gitFileLog(resolved, limit) {
  const cwd = dirname(resolved);
  const out = await runGit(cwd, [
    'log', '--follow', `--max-count=${limit}`, '--date=iso-strict',
    '--format=%H%x1f%h%x1f%aI%x1f%an%x1f%s%x1e', '--', `./${basename(resolved)}`,
  ]);
  return out.split('\x1e').map((rec) => rec.trim()).filter(Boolean).map((rec) => {
    const [hash, short, date, author, subject] = rec.split('\x1f');
    return { hash, short, date, author, subject };
  });
}

async function gitFileStatus(resolved) {
  const cwd = dirname(resolved);
  const out = await runGit(cwd, ['status', '--porcelain=v1', '--untracked-files=all', '--', `./${basename(resolved)}`]);
  const line = out.split('\n').find(Boolean);
  if (!line) return 'clean';
  const code = line.slice(0, 2);
  if (code === '??') return 'untracked';
  if (code === '!!') return 'ignored';
  return 'modified';
}

// MIME types for static files
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

// Serve static file from dist
// Vite emits everything under dist/assets/ with a content hash in the file
// name, so a given URL never changes content: let the browser keep it instead
// of re-downloading several MB of JS/CSS on every page load. index.html and
// the unhashed public files (e.g. /highlight-api.css) are left uncached.
const HASHED_ASSET_CACHE_CONTROL = 'public, max-age=31536000, immutable';

async function serveStatic(res, urlPath) {
  let filePath = join(distDir, urlPath === '/' ? 'index.html' : urlPath);
  let hashedAsset = false;

  try {
    const s = await stat(filePath);
    if (s.isDirectory()) filePath = join(filePath, 'index.html');
    else hashedAsset = urlPath.startsWith('/assets/');
  } catch {
    // SPA fallback — never cacheable: the URL may later name a real asset.
    filePath = join(distDir, 'index.html');
  }

  try {
    const content = await readFile(filePath);
    const ext = extname(filePath);
    const headers = { 'Content-Type': MIME[ext] || 'application/octet-stream' };
    if (hashedAsset) headers['Cache-Control'] = HASHED_ASSET_CACHE_CONTROL;
    res.writeHead(200, headers);
    res.end(content);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Not found');
  }
}

// --- Line-range reading helpers ---

/**
 * Read a range of lines from a file using streams (never loads full file).
 * Returns the requested lines and the total line count.
 */
async function readLineRange(filePath, offset, limit) {
  const inputStream = await createTextReadStream(filePath);
  return new Promise((resolve, reject) => {
    const lines = [];
    let lineNum = 0;
    const rl = createInterface({
      input: inputStream,
      crlfDelay: Infinity,
    });
    rl.on('line', (line) => {
      if (lineNum >= offset && lines.length < limit) {
        lines.push(line);
      }
      lineNum++;
      // Optimisation: once we have our lines, we still need total count,
      // so we keep counting but skip storing.
    });
    rl.on('close', () => resolve({ lines, totalLines: lineNum }));
    rl.on('error', reject);
  });
}

/**
 * Paginate delimited files by complete records. Physical newlines can occur
 * inside quoted fields, so the CSV table explicitly opts into this mode.
 */
async function readCsvRecords(filePath, offset, limit, query = null) {
  const delimiter = extname(filePath).toLowerCase() === '.tsv' ? '\t' : '';
  const input = await createTextReadStream(filePath);
  const lowerQuery = query?.toLowerCase();
  return new Promise((resolve, reject) => {
    const lines = [];
    const matches = [];
    let totalLines = 0;
    let totalMatches = 0;
    let headerLine = null;
    Papa.parse(input, {
      delimiter,
      skipEmptyLines: true,
      step({ data, meta }) {
        const text = Papa.unparse([data], { delimiter: meta.delimiter, newline: '\n' });
        if (totalLines === 0) headerLine = text;
        if (lowerQuery !== null && lowerQuery !== undefined) {
          if (totalLines > 0 && text.toLowerCase().includes(lowerQuery)) {
            if (totalMatches >= offset && matches.length < limit) matches.push({ lineNum: totalLines, text });
            totalMatches++;
          }
        } else if (totalLines >= offset && lines.length < limit) {
          lines.push(text);
        }
        totalLines++;
      },
      complete: () => resolve({ lines, matches, totalLines, totalMatches, headerLine }),
      error: reject,
    });
  });
}

/**
 * Estimate total line count. For small files (< 1 MB) count exactly.
 * For larger files, sample the first 8 KB and extrapolate.
 */
async function estimateLineCount(filePath, fileSize) {
  const EXACT_THRESHOLD = 1024 * 1024; // 1 MB
  if (fileSize <= EXACT_THRESHOLD) {
    const inputStream = await createTextReadStream(filePath);
    return new Promise((resolve, reject) => {
      let count = 0;
      const rl = createInterface({
        input: inputStream,
        crlfDelay: Infinity,
      });
      rl.on('line', () => count++);
      rl.on('close', () => resolve(count));
      rl.on('error', reject);
    });
  }
  // Sample first 8 KB
  const SAMPLE = 8192;
  const buf = Buffer.alloc(SAMPLE);
  const { open } = await import('node:fs/promises');
  const fh = await open(filePath, 'r');
  try {
    const { bytesRead } = await fh.read(buf, 0, SAMPLE, 0);
    const encoding = detectEncoding(buf.subarray(0, bytesRead));
    const sample = encoding === 'utf-8'
      ? buf.toString('utf-8', 0, bytesRead)
      : new TextDecoder(encoding).decode(buf.subarray(0, bytesRead));
    const newlines = (sample.match(/\n/g) || []).length;
    if (newlines === 0) return 1;
    const avgLineBytes = bytesRead / newlines;
    return Math.round(fileSize / avgLineBytes);
  } finally {
    await fh.close();
  }
}

/**
 * Search lines in a file matching a query string (case-insensitive).
 * Streams through the file and collects matching lines with pagination.
 * For CSV, always includes the header (line 0) in the response metadata.
 */
async function searchFileLines(filePath, query, offset, limit) {
  const lowerQuery = query.toLowerCase();
  const hasHeader = ['.csv', '.tsv'].includes(extname(filePath).toLowerCase());
  const inputStream = await createTextReadStream(filePath);
  return new Promise((resolve, reject) => {
    const matches = [];
    let lineNum = 0;
    let totalMatches = 0;
    let headerLine = null;

    const rl = createInterface({
      input: inputStream,
      crlfDelay: Infinity,
    });

    rl.on('line', (line) => {
      // Capture header (line 0) for CSV
      if (lineNum === 0) {
        headerLine = line;
      }

      if ((!hasHeader || lineNum > 0) && line.toLowerCase().includes(lowerQuery)) {
        if (totalMatches >= offset && matches.length < limit) {
          matches.push({ lineNum, text: line });
        }
        totalMatches++;
      }
      lineNum++;
    });

    rl.on('close', () => resolve({ matches, totalMatches, totalLines: lineNum, headerLine }));
    rl.on('error', reject);
  });
}

// HTTP server
const server = createServer(async (req, res) => {
  // Client disconnects (ECONNRESET etc.) must not bubble up to
  // uncaughtException, which would exit the whole process.
  req.on('error', () => { res.destroy(); });
  res.on('error', () => {});

  // A malformed request line (e.g. an absolute-form URL with a bad host)
  // makes new URL() throw. Unhandled, that reject would exit the whole
  // process — reply 400 and keep serving instead.
  let url;
  try {
    url = new URL(req.url, `http://localhost:${port}`);
  } catch {
    res.writeHead(400, { 'Content-Type': 'text/plain' });
    res.end('Bad Request');
    return;
  }

  // Security headers
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval' https: http:; style-src 'self' 'unsafe-inline' https: http:; font-src 'self' data: https: http:; img-src 'self' data: blob: https: http:; connect-src 'self'; frame-src 'self' blob:");
  // CORS restricted to same origin (no external access)
  const origin = req.headers.origin;
  if (origin && (origin === `http://localhost:${port}` || origin === `http://127.0.0.1:${port}`)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  }

  if (!isAllowedHostHeader(req.headers.host)) {
    res.writeHead(403, { 'Content-Type': 'text/plain' });
    res.end('Forbidden: unrecognized Host header (use --allowed-host to permit it)');
    return;
  }

  if (isCrossOriginWrite(req)) {
    res.writeHead(403, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Cross-origin requests are not allowed' }));
    return;
  }

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  // API routes
  if (url.pathname === '/api/tree') {
    try {
      refreshDocviewIgnore();
      const tree = await buildTree(targetDir);
      const rootName = basename(targetDir);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ root: rootName, tree }));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Internal server error' }));
    }
    return;
  }

  // File metadata (size, line count) — lightweight, no full read
  if (url.pathname === '/api/file/meta') {
    const filePath = url.searchParams.get('path');
    if (!filePath) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Missing path parameter' }));
      return;
    }
    const resolved = await safePath(filePath);
    if (!resolved) {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Access denied' }));
      return;
    }
    try {
      const fileStat = await stat(resolved);
      const ext = extname(resolved).toLowerCase();
      const meta = {
        size: fileStat.size,
        mtime: fileStat.mtime.toISOString(),
        ext,
        isDirectory: fileStat.isDirectory(),
      };
      // For text files > 0 bytes, estimate line count from a sample
      if (fileStat.isFile() && !isBinaryExt(ext) && fileStat.size > 0) {
        meta.lines = await estimateLineCount(resolved, fileStat.size);
      }
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(meta));
    } catch {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'File not found' }));
    }
    return;
  }

  // Image metadata endpoint — FR-1,2,5,6,7,8,9,10,11
  if (url.pathname === '/api/image/meta') {
    const filePath = url.searchParams.get('path');
    if (!filePath) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Missing path parameter' }));
      return;
    }
    const resolved = await safePath(filePath);
    if (!resolved) {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Access denied' }));
      return;
    }
    const ext = extname(resolved).toLowerCase();
    if (!IMAGE_EXTENSIONS.has(ext)) {
      res.writeHead(415, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Not an image file' }));
      return;
    }
    let fileStat;
    try {
      fileStat = await stat(resolved);
    } catch {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'File not found' }));
      return;
    }

    // NFR-2: ヘッダスライスのみメモリに読む（寸法/色は先頭で足りる）。全文は読まない。
    // 大画像でもメモリ使用は HEADER_BYTES + 最大 PNG text チャンク程度に収まる。
    const HEADER_BYTES = 256 * 1024;
    let headerBuf = Buffer.alloc(0);
    try {
      const fh = await open(resolved, 'r');
      try {
        const want = Math.min(HEADER_BYTES, fileStat.size);
        const tmp = Buffer.alloc(want);
        const { bytesRead } = await fh.read(tmp, 0, want, 0);
        headerBuf = tmp.subarray(0, bytesRead);
      } finally {
        await fh.close();
      }
    } catch { headerBuf = Buffer.alloc(0); }

    const mime = IMAGE_MIME[ext] || 'application/octet-stream';

    // dimensions (FR-5) — ヘッダスライスで判定
    let dimensions = null;
    try {
      const rawDim = parseDimensions(headerBuf, ext);
      dimensions = buildDimensions(rawDim, ext);
    } catch { /* best-effort */ }

    // PNG text chunks (FR-9a) — ストリーム走査（NFR-2 / AC-9: IDAT 後の text も捕捉）
    let pngChunks = {};
    if (ext === '.png') {
      try { pngChunks = await parsePngTextChunksFromFile(resolved); } catch { /* best-effort */ }
    }

    // EXIF / color / GPS (FR-6,7,8) — exifr にパスを渡し範囲読み（NFR-2）
    let exif = null, color = null, gps = null, rawExif = {};
    try {
      const exifResult = await extractExif(resolved, ext);
      exif   = exifResult.exif;
      color  = exifResult.color;
      gps    = exifResult.gps;
      rawExif = exifResult.raw ?? {};
    } catch { /* best-effort */ }

    // PNG color info from IHDR (FR-7) — ヘッダスライスで足りる
    if (ext === '.png') {
      try {
        const rawDim = parseDimensions(headerBuf, ext);
        const pngColor = extractPngColorInfo(headerBuf, rawDim);
        if (pngColor) color = pngColor;
      } catch { /* best-effort */ }
    }

    // C2PA (FR-9c, NFR-5) — 存在/AI由来はバイト走査で確実に検出（c2pa-nodeの完全パースは
    // 実画像でよく失敗するため）、暗号検証は readC2pa が成功した時のみ best-effort で付与。
    let c2paResult = null;
    try {
      c2paResult = await readC2pa(resolved, mime);
    } catch { /* best-effort — c2pa縮退 */ }
    let c2paBytes = null;
    try {
      c2paBytes = await detectC2paFromBytes(resolved);
    } catch { /* best-effort */ }

    // AI provenance (FR-9)
    let ai = null;
    try {
      ai = detectAiProvenance(pngChunks, rawExif, c2paResult, c2paBytes);
    } catch { /* best-effort */ }

    // raw (FR-10) — merge PNG text chunks + EXIF tags
    const raw = { ...rawExif, ...pngChunks };

    const result = {
      path: filePath,
      basic: {
        size:      fileStat.size,
        sizeHuman: humanSize(fileStat.size),
        mtime:     fileStat.mtime.toISOString(),
        ext,
        mime,
      },
      dimensions,
      exif,
      color,
      gps,
      ai,
      raw,
    };

    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'max-age=5',
    });
    res.end(JSON.stringify(result));
    return;
  }

  if (url.pathname.startsWith('/api/raw/')) {
    let rawPath;
    try {
      rawPath = decodeURIComponent(url.pathname.slice('/api/raw/'.length));
    } catch {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Invalid path encoding' }));
      return;
    }
    await serveRawFile(req, res, rawPath);
    return;
  }

  if (url.pathname === '/api/file') {
    const filePath = url.searchParams.get('path');
    if (!filePath) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Missing path parameter' }));
      return;
    }

    const resolved = await safePath(filePath);
    if (!resolved) {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Access denied' }));
      return;
    }

    // Line-range parameters (optional — omit for full file)
    const offsetParam = url.searchParams.get('offset');
    const limitParam = url.searchParams.get('limit');
    const hasRange = offsetParam !== null || limitParam !== null;

    try {
      const fileStat = await stat(resolved);
      const mtime = fileStat.mtime.toISOString();
      const ext = extname(resolved).toLowerCase();

      if (IMAGE_EXTENSIONS.has(ext)) {
        const content = await readFile(resolved);
        const mime = IMAGE_MIME[ext] || 'application/octet-stream';
        res.writeHead(200, { 'Content-Type': mime, 'Cache-Control': 'max-age=5', 'X-File-Mtime': mtime, ...documentSandboxHeaders(ext) });
        res.end(content);
      } else if (VIDEO_EXTENSIONS.has(ext)) {
        const mime = VIDEO_MIME[ext] || 'application/octet-stream';
        streamWithRange(req, res, resolved, fileStat, { 'Content-Type': mime, 'X-File-Mtime': mtime });
      } else if (PDF_EXTENSIONS.has(ext)) {
        streamWithRange(req, res, resolved, fileStat, pdfHeaders(res, mtime));
      } else if (OFFICE_EXTENSIONS.has(ext)) {
        if (fileStat.isDirectory()) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: `Cannot stream package directory: ${filePath}` }));
          return;
        }
        const mime = OFFICE_MIME[ext] || 'application/octet-stream';
        res.writeHead(200, {
          'Content-Type': mime,
          'Content-Length': String(fileStat.size),
          'Cache-Control': 'no-store',
          'X-File-Mtime': mtime,
        });
        if (req.method === 'HEAD') {
          res.end();
          return;
        }
        const stream = createReadStream(resolved);
        stream.on('error', () => { try { res.destroy(); } catch { /* ignore */ } });
        res.on('close', () => stream.destroy());
        stream.pipe(res);
      } else if (hasRange) {
        // Streaming line-range read — never loads the full file into memory
        const offset = Math.max(0, parseInt(offsetParam || '0', 10) || 0);
        const limit = Math.max(1, parseInt(limitParam || '1000', 10) || 1000);
        const records = url.searchParams.get('records') === '1' && ['.csv', '.tsv'].includes(ext);
        const { lines, totalLines } = records
          ? await readCsvRecords(resolved, offset, limit)
          : await readLineRange(resolved, offset, limit);

        const headers = {
          'Content-Type': 'text/plain; charset=utf-8',
          'X-File-Mtime': mtime,
          'X-Total-Lines': String(totalLines),
          'X-Chunk-Offset': String(offset),
          'X-Chunk-Limit': String(limit),
          'X-Has-More': String(offset + lines.length < totalLines),
          'Access-Control-Expose-Headers': 'X-File-Mtime, X-Total-Lines, X-Chunk-Offset, X-Chunk-Limit, X-Has-More',
        };
        res.writeHead(200, headers);
        res.end(lines.join('\n'));
      } else {
        const content = await readFileText(resolved);
        res.writeHead(200, { 'Content-Type': TEXT_MIME[ext] || 'text/plain; charset=utf-8', 'X-File-Mtime': mtime, ...documentSandboxHeaders(ext) });
        res.end(content);
      }
    } catch {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'File not found' }));
    }
    return;
  }

  // In-file search — stream grep with pagination (for chunked mode)
  if (url.pathname === '/api/file/search') {
    const filePath = url.searchParams.get('path');
    const query = url.searchParams.get('q');
    if (!filePath || !query) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Missing path or q parameter' }));
      return;
    }
    const resolved = await safePath(filePath);
    if (!resolved) {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Access denied' }));
      return;
    }
    const ext = extname(resolved).toLowerCase();
    if (isBinaryExt(ext)) {
      res.writeHead(415, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: `Search is not supported for binary file type: ${ext}` }));
      return;
    }
    try {
      const offset = Math.max(0, parseInt(url.searchParams.get('offset') || '0', 10) || 0);
      const limit = Math.max(1, parseInt(url.searchParams.get('limit') || '1000', 10) || 1000);
      const records = url.searchParams.get('records') === '1' && ['.csv', '.tsv'].includes(ext);
      const { matches, totalMatches, totalLines, headerLine } = records
        ? await readCsvRecords(resolved, offset, limit, query)
        : await searchFileLines(resolved, query, offset, limit);

      const body = JSON.stringify({ matches, totalMatches, totalLines, headerLine });
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'X-Total-Matches': String(totalMatches),
        'X-Total-Lines': String(totalLines),
      });
      res.end(body);
    } catch {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Search failed' }));
    }
    return;
  }

  if (url.pathname === '/api/watch') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
    });
    res.write('data: connected\n\n');

    sseClients.add(res);
    req.on('close', () => sseClients.delete(res));
    res.on('error', () => sseClients.delete(res));
    return;
  }

  if (url.pathname === '/api/info') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({
      root: basename(targetDir),
      rootPath: targetDir,
      initialFile,
      remote: {
        enabled: remoteEnabled,
        allowPrivate: allowPrivateRemote,
        maxSizeBytes: remoteMaxSize,
        insecureTls: remoteInsecureTls,
      },
    }));
    return;
  }

  // Broken relative links across Markdown documents (optionally scoped to a folder or file).
  if (url.pathname === '/api/links/check') {
    const rawScope = (url.searchParams.get('path') || '').replace(/^\/+|\/+$/g, '');
    if (rawScope) {
      const resolved = await safePath(rawScope);
      if (!resolved) {
        sendJson(res, 403, { error: 'Access denied' });
        return;
      }
      try { await stat(resolved); } catch {
        sendJson(res, 404, { error: 'Not found' });
        return;
      }
    }
    try {
      sendJson(res, 200, await checkLinks(rawScope));
    } catch {
      sendJson(res, 500, { error: 'Internal server error' });
    }
    return;
  }

  // Changed files (vs HEAD and untracked) under the served root.
  if (url.pathname === '/api/git/status') {
    try {
      const status = await gitWorkingTreeStatus();
      sendJson(res, 200, status ? { git: true, ...status } : { git: false, files: {}, truncated: false });
    } catch {
      sendJson(res, 200, { git: false, files: {}, truncated: false });
    }
    return;
  }

  // Git history of a single served file: recent commits + working-tree status.
  if (url.pathname === '/api/git/log') {
    const resolved = await resolveGitTarget(res, url.searchParams.get('path'));
    if (!resolved) return;
    const limitParam = Number.parseInt(url.searchParams.get('limit') || '30', 10);
    const limit = Number.isSafeInteger(limitParam) ? Math.min(Math.max(limitParam, 1), 200) : 30;
    try {
      const status = await gitFileStatus(resolved);
      const commits = status === 'untracked' || status === 'ignored' ? [] : await gitFileLog(resolved, limit);
      sendJson(res, 200, { git: true, status, commits });
    } catch {
      // Not a repository, git missing, or a timeout — history is simply unavailable.
      sendJson(res, 200, { git: false, status: null, commits: [] });
    }
    return;
  }

  // File content at a past revision (HEAD, HEAD~N or a commit hash).
  if (url.pathname === '/api/git/show') {
    const rev = url.searchParams.get('rev') || 'HEAD';
    if (!GIT_REV_RE.test(rev)) {
      sendJson(res, 400, { error: 'Invalid revision' });
      return;
    }
    const resolved = await resolveGitTarget(res, url.searchParams.get('path'));
    if (!resolved) return;
    try {
      const buf = await runGit(dirname(resolved), ['show', `${rev}:./${basename(resolved)}`], {
        encoding: 'buffer',
        maxBuffer: GIT_MAX_SHOW_BYTES,
      });
      res.writeHead(200, {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': 'sandbox',
      });
      res.end(decodeTextBuffer(buf));
    } catch (err) {
      sendJson(res, 404, { error: `Not available at ${rev}: ${err.message}` });
    }
    return;
  }

  if (url.pathname === '/api/remote') {
    if (!remoteEnabled) {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Remote URLs are disabled on this server (--no-remote)' }));
      return;
    }
    const rawUrl = url.searchParams.get('url');
    if (!rawUrl) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Missing url parameter' }));
      return;
    }

    const result = await fetchRemoteUrl(rawUrl, {
      maxSize: remoteMaxSize,
      allowPrivate: allowPrivateRemote,
      insecureTls: remoteInsecureTls,
    });

    if (result.status !== 200) {
      res.writeHead(result.status, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: result.error }));
      return;
    }

    const headers = {
      'Content-Type': result.contentType,
      'X-Source-Url': result.sourceUrl,
      'Access-Control-Expose-Headers': 'X-Source-Url, X-File-Mtime',
    };
    // The remote body and Content-Type are attacker-chosen (SVG, text/xml, ...)
    // and any site can navigate the user here, so never let it run as a
    // document on this origin. PDFs keep the default policy: the browser's
    // PDF viewer refuses sandboxed documents and cannot script the origin.
    const mediaType = String(result.contentType).split(';')[0].trim().toLowerCase();
    if (mediaType !== 'application/pdf') headers['Content-Security-Policy'] = 'sandbox';
    if (result.lastModified) headers['X-File-Mtime'] = result.lastModified;
    res.writeHead(200, headers);
    res.end(result.body);
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/open') {
    if (!isTrustedOpenRequest(req)) {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Only same-origin localhost open requests are allowed' }));
      return;
    }

    let data;
    try {
      data = await readJsonRequestBody(req);
    } catch (err) {
      res.writeHead(err.status || 400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err.message || 'Invalid request body' }));
      return;
    }

    const reqPath = typeof data?.path === 'string' ? data.path : '';
    if (!reqPath) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Missing path' }));
      return;
    }

    const resolved = await safePath(reqPath);
    if (!resolved) {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Access denied' }));
      return;
    }

    try {
      const s = await stat(resolved);
      const ext = extname(resolved).toLowerCase();
      const isSupportedPackageDir = s.isDirectory() && OFFICE_EXTENSIONS.has(ext);
      if (!s.isFile() && !isSupportedPackageDir) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: `Not a file: ${reqPath}` }));
        return;
      }
      if (!isSupportedFilename(basename(resolved))) {
        res.writeHead(415, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: `Unsupported file type: ${reqPath}` }));
        return;
      }

      const spec = getOpenCommand(resolved);
      if (!spec) {
        res.writeHead(501, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: `Opening files is not supported on ${process.platform}` }));
        return;
      }

      if (!data?.dryRun) await launchDefaultApp(resolved);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({
        ok: true,
        path: reqPath,
        platform: process.platform,
        opener: spec.command,
        dryRun: Boolean(data?.dryRun),
      }));
    } catch (err) {
      res.writeHead(err.status || 500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err.message || 'Failed to open file' }));
    }
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/reveal') {
    if (!isTrustedOpenRequest(req)) {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Only same-origin localhost reveal requests are allowed' }));
      return;
    }

    let data;
    try {
      data = await readJsonRequestBody(req);
    } catch (err) {
      res.writeHead(err.status || 400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err.message || 'Invalid request body' }));
      return;
    }

    // `path` is a directory relative to the served root; '' means the root itself.
    const reqPath = typeof data?.path === 'string' ? data.path : '';
    const resolved = await safePath(reqPath);
    if (!resolved) {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Access denied' }));
      return;
    }

    try {
      const s = await stat(resolved);
      if (!s.isDirectory()) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: `Not a directory: ${reqPath}` }));
        return;
      }

      const spec = getOpenCommand(resolved);
      if (!spec) {
        res.writeHead(501, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: `Opening folders is not supported on ${process.platform}` }));
        return;
      }

      if (!data?.dryRun) await launchDefaultApp(resolved);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({
        ok: true,
        path: reqPath,
        platform: process.platform,
        opener: spec.command,
        dryRun: Boolean(data?.dryRun),
      }));
    } catch (err) {
      res.writeHead(err.status || 500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err.message || 'Failed to open folder' }));
    }
    return;
  }

  if (url.pathname === '/api/search') {
    const query = url.searchParams.get('q');
    if (!query) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Missing q parameter' }));
      return;
    }

    refreshDocviewIgnore();
    const results = [];
    const useRegex = url.searchParams.get('regex') === '1';
    const secretSafe = url.searchParams.get('secretSafe') === '1';
    const contextParam = Number.parseInt(url.searchParams.get('context') || '', 10);
    const contextLines = Number.isFinite(contextParam)
      ? Math.max(0, Math.min(contextParam, 50))
      : SEARCH_CONTEXT_LINES;
    let matcher;
    if (useRegex) {
      // Reject patterns likely to cause catastrophic backtracking (ReDoS).
      // A quantifier applied to a group that itself contains an alternation or
      // a quantifier is the classic exponential family — (a|a)+, (a+)+, (a*)* —
      // which the old (.*){3,} heuristic missed. Erring toward rejection is
      // acceptable for a local search box; simple groups like (abc)+ still pass.
      const redosProne = /(\.\*){3,}/.test(query)
        || /\([^)]*[|*+][^)]*\)\s*[*+{]/.test(query);
      if (query.length > 200 || redosProne) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Regex pattern too complex' }));
        return;
      }
      try {
        matcher = new RegExp(query, 'i');
      } catch {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Invalid regex pattern' }));
        return;
      }
    } else {
      const lowerQuery = query.toLowerCase();
      matcher = { test: (s) => s.toLowerCase().includes(lowerQuery) };
    }
    // Plain search: a line can only match if the whole lowercased file
    // contains the query (lowercasing is per character, and line breaks are
    // not cased), so files without it skip the per-line split and scan.
    const plainQuery = useRegex ? null : query.toLowerCase();
    // UTF-8 is self-synchronising, so for a well-formed query a byte match in
    // the UTF-8 of the lowercased text exists exactly when the string match
    // does (a lone surrogate in the file encodes as U+FFFD and can only cause
    // a false positive, which the full check below then rejects).
    const plainQueryBytes = plainQuery !== null && plainQuery.isWellFormed() ? Buffer.from(plainQuery, 'utf8') : null;
    const regexSearch = useRegex ? createRegexSearch(query) : null;

    // A response closing before it was sent means the client aborted (e.g. a
    // newer query superseded this one): stop scanning for nobody.
    let clientGone = false;
    res.on('close', () => { clientGone = true; });

    // Files are read SCAN_CONCURRENCY at a time but matched strictly in walk
    // order, so results (and where the 100-result cap cuts) are unchanged.
    async function loadSearchFile({ name, fullPath }) {
      const ext = extname(name).toLowerCase();
      if (!isSupportedFilename(name) || isBinaryExt(ext)) return null;
      try {
        // Full-text search reads the whole file and splits it in memory.
        // A multi-hundred-MB file (e.g. a benchmark fixture) would block
        // the single-threaded event loop for seconds and freeze every
        // other request — skip anything above the cap.
        const st = await scanStat(fullPath, { bigint: true });
        if (st.size > MAX_SEARCH_FILE_BYTES_BIG) return null;
        if (plainQueryBytes !== null) {
          // Unchanged file whose lowercased text is known not to contain the
          // query: the read below would be skipped anyway.
          const cached = fileCache.get(fullPath, st, 'lowerUtf8');
          if (cached !== undefined && cached.indexOf(plainQueryBytes) === -1) return null;
        }
        const content = await scanReadFileText(fullPath);
        if (plainQuery !== null) {
          const lower = content.toLowerCase();
          if (plainQueryBytes !== null) {
            // Kept as UTF-8 in an exact-size buffer: ~25% less memory than
            // the string for mixed ASCII/CJK text. (Buffer.from(string) would
            // carve small buffers out of a shared 8 KB pool, and each cached
            // entry would then pin its whole slab.)
            const encoded = utf8Encoder.encode(lower);
            const bytes = Buffer.from(encoded.buffer, encoded.byteOffset, encoded.byteLength);
            fileCache.set(fullPath, st, 'lowerUtf8', bytes, bytes.length + 64);
          }
          if (!lower.includes(plainQuery)) return null;
        }
        return content;
      } catch {
        return null; // Skip unreadable files
      }
    }

    function addResults(lines, fullPath, isMatch) {
      for (let i = 0; i < lines.length && results.length < 100; i++) {
        if (isMatch(i, lines)) {
          const start = Math.max(0, i - contextLines);
          const end = Math.min(lines.length, i + contextLines + 1);
          results.push({
            path: relative(targetDir, fullPath).replace(/\\/g, '/'),
            line: i + 1,
            text: secretSafe ? maskSecrets(lines[i]) : lines[i],
            contextStartLine: start + 1,
            contextLines: secretSafe ? lines.slice(start, end).map(maskSecrets) : lines.slice(start, end),
          });
        }
      }
    }

    // Regex mode: files go to the worker in batches — one round trip per
    // batch instead of per file — with the remaining result limit shared
    // across the batch, which yields the same results as file-by-file calls.
    let regexBatch = [];
    let regexBatchChars = 0;
    async function flushRegexBatch() {
      if (regexBatch.length === 0) return;
      const files = regexBatch;
      regexBatch = [];
      regexBatchChars = 0;
      const perFile = await regexSearch.findMatchesInTexts(files.map((f) => f.content), 100 - results.length);
      for (let f = 0; f < files.length && results.length < 100; f++) {
        if (perFile[f].length === 0) continue;
        const matching = new Set(perFile[f]);
        addResults(files[f].content.split(/\r?\n/), files[f].fullPath, (i) => matching.has(i));
      }
    }

    async function matchSearchFile(content, { fullPath }) {
      if (content !== null) {
        if (regexSearch) {
          regexBatch.push({ content, fullPath });
          regexBatchChars += content.length;
          if (regexBatch.length >= REGEX_BATCH_FILES || regexBatchChars >= REGEX_BATCH_CHARS) await flushRegexBatch();
        } else {
          // CRLF files would otherwise keep a trailing \r on every line,
          // which breaks `$` anchors and leaks into the result text.
          addResults(content.split(/\r?\n/), fullPath, (i, lines) => matcher.test(lines[i]));
        }
      }
      // Stop once full, or when the client has gone away.
      return results.length < 100 && !clientGone;
    }

    try {
      await forEachOrdered(walkServedFiles(targetDir), SCAN_CONCURRENCY, loadSearchFile, matchSearchFile);
      if (results.length < 100 && !clientGone) await flushRegexBatch();
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(results));
    } catch (err) {
      res.writeHead(err.status || 500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err.status ? err.message : 'Internal server error' }));
    } finally {
      await regexSearch?.close();
    }
    return;
  }

  if (url.pathname === '/api/album' || url.pathname === '/api/gallery') {
    const dirParam = url.searchParams.get('path');
    if (!dirParam) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Missing path parameter' }));
      return;
    }
    refreshDocviewIgnore();
    const recursive = url.searchParams.get('recursive') === '1';
    const limitParam = url.searchParams.get('limit');
    const limitNum = limitParam ? Math.min(Math.max(1, parseInt(limitParam, 10) || 2000), 10000) : 2000;

    // /api/album is the legacy image-only endpoint. /api/gallery accepts
    // ?kind=image|video|all (default: all). The two endpoints share a single
    // collector but differ in response shape so existing /api/album clients
    // do not see a `kind` field appear unexpectedly.
    const isGallery = url.pathname === '/api/gallery';
    const kindParam = (url.searchParams.get('kind') || 'all').toLowerCase();
    let wantImage = true;
    let wantVideo = true;
    if (isGallery) {
      if (kindParam === 'image') { wantVideo = false; }
      else if (kindParam === 'video') { wantImage = false; }
      else if (kindParam !== 'all') {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: `Invalid kind: ${kindParam} (expected image|video|all)` }));
        return;
      }
    } else {
      // /api/album always returns images only (legacy contract).
      wantVideo = false;
    }

    const resolved = await safePath(dirParam);
    if (!resolved) {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Access denied' }));
      return;
    }

    try {
      const dirStat = await stat(resolved);
      if (!dirStat.isDirectory()) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Path is not a directory' }));
        return;
      }
    } catch {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Directory not found' }));
      return;
    }

    /** Collect media files (image and/or video) recursively or non-recursively. Returns true if the limit was hit. */
    async function collectMedia(dir, items) {
      if (items.length >= limitNum) return true;
      let entries;
      try { entries = await listDir(dir); }
      catch { return false; }

      for (const entry of entries) {
        if (items.length >= limitNum) return true;
        const fullPath = join(dir, entry.name);
        const mediaRel = relative(targetDir, fullPath).replace(/\\/g, '/');
        if (entry.isSymbolicLink() && !await safePath(mediaRel)) continue;
        if (entry.isDirectory()) {
          if (shouldSkipDir(entry.name, mediaRel)) continue;
          if (recursive) {
            const truncated = await collectMedia(fullPath, items);
            if (truncated) return true;
          }
        } else {
          // Galleries never list hidden files (e.g. thumbnails, .DS_Store).
          if (entry.name.startsWith('.')) continue;
          if (shouldSkipFile(entry.name, mediaRel)) continue;
          const ext = extname(entry.name).toLowerCase();
          const isImage = IMAGE_EXTENSIONS.has(ext);
          const isVideo = VIDEO_EXTENSIONS.has(ext);
          if ((wantImage && isImage) || (wantVideo && isVideo)) {
            const relPath = relative(targetDir, fullPath).replace(/\\/g, '/');
            try {
              const s = await stat(fullPath);
              items.push({
                path: relPath,
                name: entry.name,
                size: s.size,
                mtime: s.mtime.toISOString(),
                ext,
                kind: isImage ? 'image' : 'video',
              });
            } catch { /* skip inaccessible */ }
          }
        }
      }
      return false;
    }

    try {
      const items = [];
      const truncated = await collectMedia(resolved, items);
      const relDir = relative(targetDir, resolved).replace(/\\/g, '/') || '.';
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      if (isGallery) {
        res.end(JSON.stringify({ root: relDir, dir: relDir, total: items.length, truncated, items }));
      } else {
        // Legacy /api/album shape — strip `kind` from each entry so existing
        // clients see the exact same payload they did before video support.
        const images = items.map(({ kind: _kind, ...rest }) => rest);
        res.end(JSON.stringify({ dir: relDir, total: images.length, truncated, images }));
      }
    } catch {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Internal server error' }));
    }
    return;
  }

  if (url.pathname === '/api/shutdown') {
    // CSRF guard: without it any page could shut the server down via a
    // cross-site GET (<img src=".../api/shutdown">). Require a POST carrying a
    // custom header — a browser cannot set custom headers on a cross-origin
    // request without a CORS preflight this server never approves. The only
    // legitimate caller is killExistingDocview (server-to-server).
    if (req.method !== 'POST' || req.headers['x-docview-shutdown'] !== '1') {
      res.writeHead(403, { 'Content-Type': 'text/plain' });
      res.end('Forbidden');
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('ok');
    watcher.close();
    // Live SSE connections (/api/watch) keep the socket open, so server.close()
    // would never fire its callback. End them explicitly first.
    for (const client of sseClients) {
      try { client.end(); } catch { /* already closed */ }
    }
    sseClients.clear();
    server.close(() => process.exit(0));
    return;
  }

  if (url.pathname === '/api/custom-css') {
    const cssPath = await safePath('.docview.css');
    if (!cssPath) {
      res.writeHead(403, { 'Content-Type': 'text/plain' });
      res.end('Access denied');
      return;
    }
    try {
      const content = await readFile(cssPath, 'utf-8');
      res.writeHead(200, { 'Content-Type': 'text/css; charset=utf-8' });
      res.end(content);
    } catch {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not found');
    }
    return;
  }

  if (url.pathname === '/api/backlinks') {
    const targetPath = url.searchParams.get('path');
    if (!targetPath) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Missing path parameter' }));
      return;
    }

    refreshDocviewIgnore();
    const MARKDOWN_LIKE = new Set(['.md', '.markdown', '.mdx', '.txt']);
    const targetName = basename(targetPath);
    const backlinks = [];

    // Link destinations (with their line) per file, cached against the
    // file's identity; matching against this target stays per request.
    async function loadLinks({ name, fullPath, relPath }) {
      if (!MARKDOWN_LIKE.has(extname(name).toLowerCase())) return null;
      if (relPath === targetPath) return null;
      try {
        // Same guard as /api/search: running the link regex over a
        // multi-hundred-MB file blocks the event loop and freezes the
        // server for every client. Backlinks from such files aren't
        // worth that; skip them.
        const st = await scanStat(fullPath, { bigint: true });
        if (st.size > MAX_SEARCH_FILE_BYTES_BIG) return null;
        const cached = fileCache.get(fullPath, st, 'backlinkLinks');
        if (cached !== undefined) return cached;
        const links = extractBacklinkCandidates(await scanReadFileText(fullPath), relPath);
        let size = 64;
        for (const l of links) size += 64 + l.resolved.length * 4;
        fileCache.set(fullPath, st, 'backlinkLinks', links, size);
        return links;
      } catch {
        return null;
      }
    }

    function collectBacklink(links, { relPath }) {
      if (links) {
        for (const { resolved, name: linkName, byName, line } of links) {
          if (resolved === targetPath || (byName && linkName === targetName)) {
            backlinks.push({ path: relPath, line });
            break;
          }
        }
      }
      return backlinks.length < 50;
    }

    try {
      await forEachOrdered(walkServedFiles(targetDir), SCAN_CONCURRENCY, loadLinks, collectBacklink);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(backlinks));
    } catch {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Internal server error' }));
    }
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/download-zip') {
    const MAX_BODY = 256 * 1024;        // request body (JSON of paths)
    const MAX_FILES = 500;
    const MAX_TOTAL_BYTES = 500 * 1024 * 1024;

    let data;
    try {
      data = await readJsonRequestBody(req, MAX_BODY);
    } catch (err) {
      if (req.aborted) { res.destroy(); return; }
      res.writeHead(err.status || 400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err.message || 'Invalid JSON' }));
      return;
    }

    const paths = Array.isArray(data?.paths) ? data.paths : null;
    if (!paths || paths.length === 0) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Missing paths' }));
      return;
    }
    if (paths.length > MAX_FILES) {
      res.writeHead(413, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: `Too many files (max ${MAX_FILES})` }));
      return;
    }

    const entries = [];
    const usedNames = new Set();
    let totalBytes = 0;

    for (const reqPath of paths) {
      if (typeof reqPath !== 'string' || !reqPath) continue;
      const resolved = await safePath(reqPath);
      if (!resolved) {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: `Access denied: ${reqPath}` }));
        return;
      }
      const ext = extname(resolved).toLowerCase();
      if (!IMAGE_EXTENSIONS.has(ext) && !VIDEO_EXTENSIONS.has(ext)) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: `Unsupported file type: ${reqPath}` }));
        return;
      }
      try {
        const s = await stat(resolved);
        if (!s.isFile()) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: `Not a file: ${reqPath}` }));
          return;
        }
        totalBytes += s.size;
        if (totalBytes > MAX_TOTAL_BYTES) {
          res.writeHead(413, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: `Total size exceeds ${MAX_TOTAL_BYTES} bytes` }));
          return;
        }
        const content = await readFile(resolved);

        const originalName = basename(resolved);
        let name = originalName;
        let n = 0;
        while (usedNames.has(name)) {
          n++;
          const dot = originalName.lastIndexOf('.');
          name = dot > 0
            ? `${originalName.slice(0, dot)} (${n})${originalName.slice(dot)}`
            : `${originalName} (${n})`;
        }
        usedNames.add(name);
        entries.push({ name, data: content });
      } catch {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: `File not found: ${reqPath}` }));
        return;
      }
    }

    if (entries.length === 0) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'No valid files to archive' }));
      return;
    }

    const zip = buildZip(entries);
    const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const filename = `docview-${ts}.zip`;
    res.writeHead(200, {
      'Content-Type': 'application/zip',
      'Content-Length': String(zip.length),
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Cache-Control': 'no-store',
    });
    res.end(zip);
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/diagram') {
    // Body size limit (1 MB) to prevent memory exhaustion
    const MAX_BODY = 1024 * 1024;
    let data;
    try {
      data = await readJsonRequestBody(req, MAX_BODY);
    } catch (err) {
      if (req.aborted) { res.destroy(); return; }
      res.writeHead(err.status || 400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err.message || 'Invalid JSON' }));
      return;
    }

    const { type, source } = data ?? {};
    if (typeof type !== 'string' || typeof source !== 'string' || !type || !source) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Missing type or source' }));
      return;
    }

    // Whitelist diagram types to prevent SSRF via URL path injection.
    // Each entry maps to a Kroki path; the local CLI fallback handles a subset.
    const ALLOWED_DIAGRAM_TYPES = new Set([
      'd2',
      'plantuml',
      'ditaa',
      'graphviz',
      'bpmn',
      'wavedrom',
      'nomnoml',
      'excalidraw',
      'pikchr',
      'svgbob',
    ]);
    if (!ALLOWED_DIAGRAM_TYPES.has(type)) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: `Unsupported diagram type: ${type}` }));
      return;
    }

    // Try local CLI first
    const localSvg = await tryLocalDiagramCLI(type, source);
    if (localSvg) {
      res.writeHead(200, { 'Content-Type': 'image/svg+xml' });
      res.end(localSvg);
      return;
    }

    // Fallback to Kroki
    const krokiUrl = process.env.KROKI_URL || 'https://kroki.io';
    try {
      const krokiRes = await fetch(`${krokiUrl}/${type}/svg`, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain' },
        body: source,
        signal: AbortSignal.timeout(15000),
      });
      if (krokiRes.ok) {
        const svg = await krokiRes.text();
        res.writeHead(200, { 'Content-Type': 'image/svg+xml' });
        res.end(svg);
      } else {
        res.writeHead(502, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Diagram rendering failed' }));
      }
    } catch {
      res.writeHead(503, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Diagram service unavailable' }));
    }
    return;
  }

  // Static files
  await serveStatic(res, url.pathname);
});

// Diagram CLI helper
function tryLocalDiagramCLI(type, source) {
  const commands = {
    d2: ['d2', ['-', '-']],
    plantuml: ['plantuml', ['-tsvg', '-pipe']],
    graphviz: ['dot', ['-Tsvg']],
  };
  const cmd = commands[type];
  if (!cmd) return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const proc = spawn(cmd[0], cmd[1], { timeout: 15000 });
      let out = '';
      proc.stdout.on('data', (d) => { out += d; });
      proc.stderr.resume();
      proc.on('close', (code) => { resolve(code === 0 && out ? out : null); });
      proc.on('error', () => resolve(null));
      proc.stdin.on('error', () => resolve(null));
      proc.stdin.write(source);
      proc.stdin.end();
    } catch { resolve(null); }
  });
}

/** Same boundary as safePath(), synchronously, for Chokidar's ignore hook. */
function resolvesOutsideRoot(path) {
  let real;
  try {
    real = realpathSync.native(resolve(targetDir, path));
  } catch {
    return false; // Missing paths are reported as unlink events.
  }
  const prefix = targetDir.endsWith(sep) ? targetDir : targetDir + sep;
  return real !== targetDir && !real.startsWith(prefix);
}

// File watcher — chokidar v5 has no glob support, so watch the directory
// itself, prune ignored paths via the `ignored` function, and filter events
// by extension before broadcasting.
function isWatchIgnored(path, stats) {
  const rel = relative(targetDir, resolve(targetDir, path));
  if (!rel || rel.startsWith('..')) return false;
  // Chokidar follows symlinks, so a link to /, $HOME, etc. would watch (and
  // broadcast names from) a tree every other API refuses to expose. Stat-less
  // calls cover event paths beneath a link; real files and dirs need no check.
  if ((!stats || stats.isSymbolicLink()) && resolvesOutsideRoot(path)) return true;
  const segments = rel.split(sep);
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    const isDirectory = i < segments.length - 1 || stats?.isDirectory();
    if (isDirectory && (seg.startsWith('.') || DEFAULT_IGNORED_DIRS.has(seg))) return true;
  }
  return matchesIgnorePattern(basename(rel), rel);
}

function isWatchTarget(relPath) {
  const name = basename(relPath).toLowerCase();
  return isSupportedFilename(name);
}

const watcher = chokidar.watch(singleFile ? join(targetDir, initialFile) : targetDir, {
  cwd: targetDir,
  ignoreInitial: true,
  ignored: (path, stats) => isWatchIgnored(path, stats),
});

function broadcast(event, filePath) {
  const data = JSON.stringify({ event, path: filePath });
  for (const client of sseClients) {
    try {
      client.write(`data: ${data}\n\n`);
    } catch {
      sseClients.delete(client);
    }
  }
}

watcher.on('change', (path) => { if (isWatchTarget(path)) broadcast('change', path.replace(/\\/g, '/')); });
watcher.on('add', (path) => { if (isWatchTarget(path)) broadcast('add', path.replace(/\\/g, '/')); });
watcher.on('unlink', (path) => {
  fileCache.delete(join(targetDir, path));
  if (isWatchTarget(path)) broadcast('unlink', path.replace(/\\/g, '/'));
});
watcher.on('error', (err) => {
  // Non-fatal: continue running but inform the user
  process.stderr.write(formatFriendlyError(err));
});

async function killExistingDocview(p) {
  try {
    const res = await fetch(`http://localhost:${p}/api/tree`);
    if (res.ok) {
      console.log(`  Stopping existing DocView on port ${p}...`);
      await fetch(`http://localhost:${p}/api/shutdown`, {
        method: 'POST',
        headers: { 'x-docview-shutdown': '1' },
      }).catch(() => {});
      await new Promise((r) => setTimeout(r, 500));
    }
  } catch {
    // No server running — good
  }
}

await killExistingDocview(port);

server.on('error', (err) => reportAndExit(err));

const BANNER = [
  '       _                     _',
  '    __| |  ___    ___ __   _(_)  ___ __      __',
  '   / _` | / _ \\  / __|\\ \\ / / | / _ \\\\ \\ /\\ / /',
  '  | (_| || (_) || (__  \\ V /| ||  __/ \\ V  V /',
  '   \\__,_| \\___/  \\___|  \\_/ |_| \\___|  \\_/\\_/',
].join('\n');

const TIPS = [
  'Press "?" in the browser to see all keyboard shortcuts.',
  'Cmd+P opens the file search — type to fuzzy-match any file.',
  'Cmd+Shift+F runs full-text search across every served file.',
  'Cmd+E shows recent files — jump back without re-navigating.',
  'Cmd+B toggles the sidebar. Cmd+\\ opens a split view.',
  '"/" inside a document starts vim-style find (n / N to navigate).',
  'Cmd+Shift+S turns Markdown "---" sections into a slide deck.',
  'Cmd+Shift+E exports the current view to a standalone HTML file.',
  'Share a specific line: append "&line=N" (or "&line=10-20") to the URL hash.',
  'Click any line number in code / log views to copy a link to that exact line.',
  'Drop a ".docview.css" in the served directory to inject custom styles.',
  'Drop a ".docviewignore" (gitignore-style) to hide files; build dirs are skipped automatically.',
  'HTML files render in a sandboxed iframe — toggle "スクリプト" to allow their JS.',
  'Right-click a file in the tree to copy its path / name, open it in split view, or reveal its parent folder.',
  'Large CSV / JSONL / log files stream in chunks — search still hits every row.',
  'Mermaid, KaTeX math, footnotes, and GitHub Alerts all render inline in Markdown.',
  'JSON / YAML files show as an interactive tree — toggle Source to see the raw text.',
  'Alt+Z toggles word wrap in code views. Cmd+= / Cmd+- zooms text.',
];

function pickTip() {
  return TIPS[Math.floor(Math.random() * TIPS.length)];
}

server.listen(port, host, () => {
  // Preserve the default localhost origin so saved tabs/preferences survive an
  // upgrade, while custom bind addresses and IPv6 get a reachable URL.
  const browserHost = host === '127.0.0.1' || host === '0.0.0.0' ? 'localhost' : host === '::' ? '::1' : host;
  const browserUrl = `http://${isIP(browserHost) === 6 ? `[${browserHost}]` : browserHost}:${port}/`;
  console.log('');
  console.log(BANNER);
  console.log(`  ─────────────────────────────────────────────`);
  console.log(`  Watching:  ${targetDir}`);
  if (initialFile) console.log(`  File:      ${initialFile}${singleFile ? ' (single)' : ''}`);
  console.log(`  Server:    ${browserUrl}`);
  if (remoteEnabled) {
    const priv = allowPrivateRemote ? ' (incl. private IPs)' : '';
    const tls = remoteInsecureTls ? ' · TLS verify off' : ' · TLS strict';
    console.log(`  Remote:    on${priv} · max ${(remoteMaxSize / 1024 / 1024).toFixed(1)} MB${tls}`);
  } else {
    console.log(`  Remote:    off (--no-remote)`);
  }
  console.log(`  ─────────────────────────────────────────────`);
  console.log(`  Tip:       ${pickTip()}`);
  console.log('');
  if (process.send) process.send({ type: 'listening', port, url: browserUrl });
});
