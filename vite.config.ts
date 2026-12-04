import { defineConfig } from 'vite';

export default defineConfig({
  // `npm run dev` serves only the frontend. The API comes from a DocView server
  // started separately on its default port: `node server.mjs <dir>`.
  server: {
    proxy: {
      '/api': 'http://localhost:4000',
    },
  },
  build: {
    chunkSizeWarningLimit: 3000,
    // Exclude the mermaid chunk from <link rel="modulepreload"> injection.
    // Mermaid is loaded lazily (dynamic import) only when a page contains
    // mermaid code blocks — preloading it on every page load would negate
    // the lazy-loading benefit and add 715 KB (gzip) to the critical path.
    modulePreload: {
      resolveDependencies(_filename, deps, _context) {
        return deps.filter((dep) => !dep.includes('mermaid'));
      },
    },
    rolldownOptions: {
      output: {
        // Each group also pulls in the dependencies of the modules it captures
        // (rolldown's includeDependenciesRecursively). Modules shared by the
        // app and mermaid — DOMPurify and Vite's dynamic-import preload helper —
        // therefore get their own higher-priority groups: left to the mermaid
        // group, the entry chunk would import the 5 MB mermaid chunk statically
        // on every page load, defeating the lazy import in markdown.ts.
        codeSplitting: {
          groups: [
            { name: 'preload-helper', test: /vite\/preload-helper/, priority: 40 },
            { name: 'purify', test: /node_modules[\\/]dompurify[\\/]/, priority: 30 },
            { name: 'mermaid', test: /node_modules[\\/](?:mermaid|@mermaid-js)[\\/]/, priority: 20 },
            { name: 'hljs', test: /node_modules[\\/]highlight\.js[\\/]/, priority: 10 },
            { name: 'katex', test: /node_modules[\\/]katex[\\/]/, priority: 10 },
          ],
        },
      },
    },
  },
});
