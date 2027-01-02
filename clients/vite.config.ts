import { defineConfig } from 'vite';
export default defineConfig({
  base: './',
  // All targets support WOFF2. Keep fonts local under font-src 'self'.
  plugins: [{
    name: 'katex-woff2',
    enforce: 'pre',
    transform(css, id) {
      if (id.endsWith('/katex/dist/katex.min.css'))
        return css.replace(/format\("woff2"\),[^;}]+/g, 'format("woff2")');
    },
  }],
  server: { host: '127.0.0.1' },
  build: {
    assetsInlineLimit: file => file.endsWith('.woff2') ? false : undefined,
    outDir: 'build/ui',
    emptyOutDir: true,
    target: 'es2022',
    sourcemap: false,
    license: { fileName: 'THIRD-PARTY.md' },
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            {
              name: 'markdown',
              test: /node_modules\/(react-markdown|remark-|micromark|mdast-|hast-|unist-|unified)/,
            },
            { name: 'react-dom', test: /node_modules\/(react-dom|scheduler)\// },
          ],
        },
      },
    },
  },
});
