/**
 * Escape text for HTML element content and quoted attribute values
 * (`&`, `<`, `>`, `"`, `'`). Every innerHTML template in the viewer uses this.
 */
export function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
