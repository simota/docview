/**
 * Copy text to the clipboard; rejects when it could not be copied. The async
 * Clipboard API exists only in secure contexts (localhost or HTTPS); a viewer
 * opened over plain HTTP on a LAN address (`--host 0.0.0.0`) uses the legacy
 * execCommand('copy') instead. A rejection from the async API (e.g. denied
 * permission) is passed on, so callers never report a copy that failed.
 */
export async function writeClipboard(text: string): Promise<void> {
  if (navigator.clipboard && window.isSecureContext) {
    await navigator.clipboard.writeText(text);
    return;
  }
  if (!legacyCopy(text)) throw new Error('Clipboard unavailable');
}

function legacyCopy(text: string): boolean {
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.position = 'absolute';
  ta.style.left = '-9999px';
  document.body.appendChild(ta);
  try {
    ta.select();
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    ta.remove();
  }
}
