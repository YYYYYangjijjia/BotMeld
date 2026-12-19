import { _electron, type Page } from 'playwright';
import { mkdtemp, rm, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { inviteText, type Invite } from '../src/platform.ts';

export async function desktop(fakeAudio = false, options: { scale?: number; profile?: string } = {}) {
  const dir = options.profile ?? await mkdtemp(join(tmpdir(), 'bm-electron-'));
  const args = [
    '--user-data-dir=' + dir,
    process.env.BM_TEST_ASAR ?? resolve(import.meta.dirname, '../build'),
  ];
  if (fakeAudio) args.unshift('--use-fake-device-for-media-stream');
  if (options.scale) args.unshift('--force-device-scale-factor=' + options.scale);
  // Opt in only on restricted Linux CI hosts, against an isolated loopback fixture.
  if (process.platform === 'linux' && process.env.BM_ISOLATED_XVFB === '1')
    args.unshift('--no-sandbox', '--disable-gpu', '--password-store=basic');
  const exe = createRequire(import.meta.url)('electron') as string;
  const instance = await _electron.launch({ executablePath: exe, args, timeout: 18000 });
  const errors: string[] = [];
  const page = await instance.firstWindow();
  page.setDefaultTimeout(6000);
  page.on('pageerror', (e) => errors.push(e.message.slice(0, 180)));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text().slice(0, 180));
  });
  async function size(w: number, h: number) {
    await instance.evaluate(
      ({ BrowserWindow }, { w, h }) => {
        const win = BrowserWindow.getAllWindows()[0];
        win.setMinimumSize(310, 380);
        win.setContentSize(w, h);
      },
      { w, h },
    );
    await page.waitForFunction((w) => Math.abs(window.innerWidth - w) < 2, w);
  }
  async function shot(name: string) {
    const out = process.env.BM_SCREENSHOTS;
    if (!out) return;
    await mkdir(out, { recursive: true });
    await page.screenshot({
      path: join(out, name + '.png'),
      animations: 'disabled',
      mask: [page.locator('input[type=password]:not(:placeholder-shown)')],
      maskColor: '#e5e8f2',
    });
  }
  async function close() {
    try {
      await instance.close();
    } finally {
      if (!options.profile) await rm(dir, { recursive: true, force: true, maxRetries: 3 });
    }
    assert.deepEqual(errors, []);
  }
  return { instance, page, size, shot, close, errors };
}
export async function pair(page: Page, port: number, invite: Invite) {
  await page.getByRole('button', { name: '本机' }).click();
  await page.getByLabel('服务器地址').fill('http://127.0.0.1:' + port);
  await page.getByLabel('一次性配对码').fill(inviteText(invite));
  await page.getByRole('button', { name: '连接工作台', exact: true }).click();
  await page
    .locator('.connection')
    .getByText('已连接')
    .or(page.locator('.connection').filter({ hasText: '已连接' }))
    .first()
    .waitFor();
}
