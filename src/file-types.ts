// File-type classification for the viewer. The extension table itself lives in
// lib/file-types.mjs, shared with the server's listing and the CLI help.
import { EXTENSIONS_BY_TYPE, CRON_FILENAMES, BINARY_TYPES, SUPPORTED_EXTENSIONS, type FileTypeName } from '../lib/file-types.mjs';

export type FileType = FileTypeName | 'unknown';

const TYPE_BY_EXTENSION = new Map<string, FileTypeName>(
  (Object.entries(EXTENSIONS_BY_TYPE) as [FileTypeName, readonly string[]][])
    .flatMap(([type, exts]) => exts.map((ext) => [ext, type] as const)),
);
const BINARY_TYPE_SET = new Set<FileType>(BINARY_TYPES);

/**
 * Lowercased text after the last `.` of `path`, with the dot — or the whole
 * lowercased path after a dot when it has none (`crontab` → `.crontab`).
 */
export function getExt(path: string): string {
  return '.' + (path.split('.').pop()?.toLowerCase() || '');
}

// crontab ファイルは拡張子を持たないことが多い (例: crontab, /etc/crontab, cron.d/*)。
// cron.d/ 配下は開いたときに crontab として表示するが、拡張子がないため
// サーバーのファイル一覧には載らない (URL バーやリンクから開く)。
function isCrontabFile(path: string): boolean {
  const base = (path.split('/').pop() || '').toLowerCase();
  if (CRON_FILENAMES.includes(base)) return true;
  return /(^|\/)cron\.d\//.test(path);
}

/** The viewer that renders `path`, chosen by extension (case-insensitive). */
export function detectFileType(path: string): FileType {
  const type = TYPE_BY_EXTENSION.get(getExt(path));
  if (type) return type;
  return isCrontabFile(path) ? 'cron' : 'unknown';
}

/** Image or video by extension, else null (gallery tiles, tree badges). */
export function mediaKind(path: string): 'image' | 'video' | null {
  const type = detectFileType(path);
  return type === 'image' || type === 'video' ? type : null;
}

/** True when the file can be read and compared as text. */
export function isTextPath(path: string): boolean {
  return !BINARY_TYPE_SET.has(detectFileType(path));
}

/** `accept` list for the "open local file" picker: every supported extension. */
export const FILE_PICKER_ACCEPT = SUPPORTED_EXTENSIONS.join(',');
