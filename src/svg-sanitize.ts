import DOMPurify from 'dompurify';

/**
 * Sanitize an untrusted SVG document for inlining with innerHTML (image
 * views, gallery lightbox, diagrams rendered by the server). `<use>` and
 * `<foreignObject>` are kept because real-world SVGs and diagram renderers
 * rely on them; DOMPurify still strips scripts and event handlers inside.
 */
export function sanitizeSvg(svgText: string): string {
  return DOMPurify.sanitize(svgText, {
    USE_PROFILES: { html: true, svg: true, svgFilters: true },
    ADD_TAGS: ['use', 'foreignObject'],
  });
}
