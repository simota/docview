import { REDACTED, isLikelySecretKey, maskSecrets } from '../lib/secret-mask.mjs';
import { readPref } from './prefs';

// The redaction rules live in lib/secret-mask.mjs so server-side search
// results and the viewer redact identically; this module adds the
// browser-side mode switch and per-key helpers.
export { REDACTED, isLikelySecretKey, maskSecrets };

export type SecretMasker = (value: string, key?: string) => string;

export function isSecretSafeModeEnabled(): boolean {
  try {
    const params = new URLSearchParams(window.location.search);
    const flag = params.get('secretSafe') ?? params.get('safe');
    if (flag && /^(1|true|on|yes)$/i.test(flag)) return true;
    if (flag && /^(0|false|off|no)$/i.test(flag)) return false;
    return readPref('docview.secretSafeMode') === 'true';
  } catch {
    return false;
  }
}

export function withSecretSafeParam(url: string): string {
  if (!isSecretSafeModeEnabled()) return url;
  const sep = url.includes('?') ? '&' : '?';
  return `${url}${sep}secretSafe=1`;
}

export function maskSecretValue(value: string, key?: string): string {
  if (!value) return value;
  if (isLikelySecretKey(key)) return REDACTED;
  return maskSecrets(value);
}
