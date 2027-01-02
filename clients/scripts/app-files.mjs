import assert from 'node:assert/strict';

// Check the Vite output on every build and the actual ASAR on Windows. No
// local settings, credentials, source maps or extra launch scripts may ship.
export function verifyAppFiles(paths) {
  const files = paths.map((file) => '/' + file.replaceAll('\\', '/').replace(/^\//, ''));
  const worker = /^\/ui\/assets\/pdf\.worker\.min-[\w-]+\.mjs$/;
  const font = /^\/ui\/assets\/KaTeX_\w+-[A-Za-z]+-[\w-]{8}\.woff2$/;
  const allowed =
    /^\/(LICENSE|main\.cjs|preload\.cjs|package\.json|tray\.png|ui(\/(?:(?:index|report|report-network)\.html|mark\.svg|microphone\.js|THIRD-PARTY\.md|assets(\/[\w.-]+-[\w-]{8}\.(?:css|js))?))?)$/;
  assert.ok(
    files.every((file) => allowed.test(file) || worker.test(file) || font.test(file)),
    'Unexpected file in application',
  );
  assert.equal(files.filter((file) => worker.test(file)).length, 1, 'Missing or duplicate PDF worker');
  for (const path of [
    '/LICENSE',
    '/main.cjs',
    '/preload.cjs',
    '/package.json',
    '/tray.png',
    '/ui/index.html',
    "/ui/report.html",
    "/ui/report-network.html",
    '/ui/mark.svg',
    '/ui/microphone.js',
    '/ui/THIRD-PARTY.md',
  ])
    assert.ok(files.includes(path), path);
}
