// Optional preload for the standalone prototype suites. Keep loopback fixtures local.
const { chromium } = require('playwright');
const launch = chromium.launch.bind(chromium);
let pages = 0,
  errors = 0,
  external = 0;

chromium.launch = async (options) => {
  const browser = await launch(options);
  const newPage = browser.newPage.bind(browser);
  browser.newPage = async (options) => {
    const page = await newPage(options);
    pages++;
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        errors++;
        console.error(msg.text().slice(0, 160));
      }
    });
    page.on('pageerror', () => errors++);
    page.on('request', (request) => {
      const url = new URL(request.url());
      if (/^https?:$/.test(url.protocol) && url.hostname !== '127.0.0.1') {
        external++;
        console.error('External request', url.hostname);
      }
    });
    page.on('websocket', () => external++);
    return page;
  };
  return browser;
};

process.on('exit', () => {
  console.log('AUDIT', process.argv[1], { pages, errors, external });
  if (!pages || errors || external) process.exitCode = 1;
});
