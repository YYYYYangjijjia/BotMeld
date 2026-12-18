import { defineConfig } from 'vite';
export default defineConfig({
  base: './',
  server: { host: '127.0.0.1' },
  build: {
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
