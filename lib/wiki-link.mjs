// `[[target]]` → link destination, shared by the Markdown renderer
// (src/markdown.ts) and the server's backlinks / link check so a wiki link
// points at the same file everywhere.

/**
 * The href a wiki link target stands for: a target whose file name has no
 * extension gets `.md` (before any `?query` / `#fragment`); URLs and targets
 * with an extension are returned unchanged. `target` is already trimmed.
 */
export function wikiLinkHref(target) {
  const suffixStart = target.search(/[?#]/);
  const path = suffixStart < 0 ? target : target.slice(0, suffixStart);
  const suffix = suffixStart < 0 ? '' : target.slice(suffixStart);
  const isUrl = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(target);
  const filename = path.split('/').pop() || '';
  return path && !isUrl && !filename.includes('.') ? `${path}.md${suffix}` : target;
}
