// Cache of values derived from file contents (lowercased text, extracted
// links, ...), validated against a fresh stat on every use so results stay
// exactly as fresh as reading the file.
//
// A file's identity is (dev, ino, size, mtimeNs, ctimeNs). Any write updates
// mtime and ctime, and an atomic-rename save changes the inode. Filesystems
// with coarse timestamps (FAT: 2 s, HFS+: 1 s) could hide a same-size rewrite
// within the same tick, so — like Git's "racily clean" rule — entries are
// not stored while the file was modified within RACY_WINDOW_MS of the stat:
// files that are being edited are simply re-read every time.

export const RACY_WINDOW_MS = 3000;

export function fileIdentity(st) {
  return `${st.dev}:${st.ino}:${st.size}:${st.mtimeNs}:${st.ctimeNs}`;
}

/** True when a cached value for this bigint stat may be trusted later. */
export function isStableStat(st, nowMs = Date.now()) {
  const mtimeMs = Number(st.mtimeNs / 1000000n);
  const ctimeMs = Number(st.ctimeNs / 1000000n);
  return nowMs - mtimeMs >= RACY_WINDOW_MS && nowMs - ctimeMs >= RACY_WINDOW_MS;
}

export class FileDerivedCache {
  /** @param {number} maxBytes approximate memory budget for cached values */
  constructor(maxBytes) {
    this.maxBytes = maxBytes;
    this.bytes = 0;
    this.entries = new Map(); // path -> { id, values: Map<field, { value, size }> }
  }

  /** Cached `field` for `path` when `st` (bigint stat) still matches, else undefined. */
  get(path, st, field) {
    const entry = this.entries.get(path);
    if (!entry) return undefined;
    if (entry.id !== fileIdentity(st)) {
      this.delete(path);
      return undefined;
    }
    return entry.values.get(field)?.value;
  }

  /**
   * Store `value` (approx. `size` bytes) for `path` as derived from the file
   * version described by `st`, which must have been taken *before* the file
   * was read. Unstable (recently modified) files and values that would exceed
   * the budget are not stored; once full, the cache keeps what it has rather
   * than thrashing on scans larger than the budget.
   */
  set(path, st, field, value, size, nowMs = Date.now()) {
    if (!isStableStat(st, nowMs)) return false;
    const id = fileIdentity(st);
    let entry = this.entries.get(path);
    if (entry && entry.id !== id) { this.delete(path); entry = undefined; }
    const old = entry?.values.get(field);
    const delta = size - (old?.size ?? 0);
    if (this.bytes + delta > this.maxBytes) return false;
    if (!entry) { entry = { id, values: new Map() }; this.entries.set(path, entry); }
    entry.values.set(field, { value, size });
    this.bytes += delta;
    return true;
  }

  delete(path) {
    const entry = this.entries.get(path);
    if (!entry) return;
    for (const { size } of entry.values.values()) this.bytes -= size;
    this.entries.delete(path);
  }

  clear() {
    this.entries.clear();
    this.bytes = 0;
  }
}
