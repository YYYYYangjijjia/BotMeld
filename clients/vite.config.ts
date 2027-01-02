import { defineConfig } from 'vite';
import { readFileSync, writeFileSync } from 'node:fs';
import { buildSync } from 'esbuild';

// A sandboxed report has an opaque origin. Bundle the same local player
// inline so it needs neither network access nor permission to load scripts.
function report() {
  const player = buildSync({entryPoints:['src/media-stream.ts'],bundle:true,write:false,
    minify:true,target:'es2022',format:'iife',globalName:'BotMeldMedia'}).outputFiles[0].text;
  return readFileSync('public/report.html','utf8').replace('<!-- player -->',()=>'<script>'+player+'</script>');
}
export default defineConfig({
  base: './',
  // All targets support WOFF2. Keep fonts local under font-src 'self'.
  plugins: [{
    name: 'isolated-report-media',
    configureServer(server) {
      server.middlewares.use('/report.html',(_req,res)=>{
        res.setHeader('Content-Type','text/html; charset=utf-8');
        res.end(report());
      });
    },
    writeBundle() { writeFileSync('build/ui/report.html',report()); },
  }, {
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
