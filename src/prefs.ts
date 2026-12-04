// Per-browser UI preferences in localStorage. Storage can be unavailable
// (blocked site data, sandboxed contexts) and then throws; preferences are
// conveniences, so reads fall back to null and writes are dropped instead of
// breaking the viewer. Each key is owned by the module that uses it.

export function readPref(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}

export function writePref(key: string, value: string): void {
  try { localStorage.setItem(key, value); } catch { /* storage unavailable */ }
}

export function removePref(key: string): void {
  try { localStorage.removeItem(key); } catch { /* storage unavailable */ }
}
