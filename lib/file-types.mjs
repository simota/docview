// Which files DocView shows, and as what. This table is the single source for
// the server (listing, watching, remote extension gate, binary handling), the
// CLI --help format list and the browser viewer (src/file-types.ts).
// Extensions are lowercase and include the dot. The categories are disjoint.

/** @type {Readonly<Record<string, readonly string[]>>} */
export const EXTENSIONS_BY_TYPE = Object.freeze({
  markdown: ['.md', '.markdown', '.mdx', '.txt'],
  // Rendered in a sandboxed iframe by the viewer.
  html: ['.html', '.htm'],
  mermaid: ['.mmd', '.mermaid'],
  // JSON / YAML tree views.
  data: ['.json', '.yaml', '.yml'],
  csv: ['.csv', '.tsv'],
  jsonl: ['.jsonl', '.ndjson'],
  config: ['.toml', '.ini', '.conf', '.env', '.cfg', '.properties'],
  log: ['.log'],
  cron: ['.cron', '.crontab'],
  image: ['.png', '.jpg', '.jpeg', '.gif', '.svg', '.webp', '.bmp', '.ico'],
  // See docs/design/video-support.md (.mkv is intentionally unsupported).
  video: ['.mp4', '.m4v', '.webm', '.ogv', '.mov'],
  // Listed and served as binary; opened in the OS app or downloaded.
  office: ['.xls', '.xlsx', '.ppt', '.pptx', '.numbers', '.pages', '.key'],
  // Streamed with Range support to the browser's built-in viewer.
  pdf: ['.pdf'],
});

/** Extension-less file names that are crontabs. */
export const CRON_FILENAMES = Object.freeze(['crontab']);

/** Types that are never decoded as text (no search, line counts or diff). */
export const BINARY_TYPES = Object.freeze(['image', 'video', 'office', 'pdf']);

/** Every listed extension. */
export const SUPPORTED_EXTENSIONS = Object.freeze(Object.values(EXTENSIONS_BY_TYPE).flat());
