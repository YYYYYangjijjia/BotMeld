// Opt in with BOTMELD_NATIVE_DESKTOP_LIVE=1 after building the desktop client.
// Uses two short real turns on the signed-in Codex account. The one new test
// thread may appear in the account's sidebar until cleanup archives it. Never
// accepts a project, thread or pairing code.
import { test } from 'node:test';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, mkdirSync, realpathSync, readdirSync, rmSync } from 'node:fs';
import { join, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { Host, codexEnvironment, localCodex } from '../../server/src/codex/host.ts';
import { Wire } from '../../server/src/codex/wire.ts';
import { delay, Fault, object, record, string, type Dict } from '../../server/src/common.ts';
import { administrator } from '../../server/src/devices.ts';
import { listen } from '../../server/src/http.ts';
import { createCodexProvider } from '../../server/src/native/codex.ts';
import { bindingKey } from '../../server/src/native/journal.ts';
import { Runtime, workspaceKey } from '../../server/src/runtime.ts';
import { Store } from '../../server/src/store.ts';
import { desktop, pair } from './desktop.ts';

function check(condition: unknown): asserts condition {
  if (!condition) throw new Fault('unexpected_result');
}

test(
  'live native Codex keeps context through the Electron project panel',
  {
    skip: process.env.BOTMELD_NATIVE_DESKTOP_LIVE !== '1',
    timeout: 330000,
  },
  async () => {
    const mask = process.umask(0o077);
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'botmeld-desktop-native-')));
    const projectId = 'isolated';
    const marker = randomBytes(8).toString('hex');
    const seed =
      'Without using any tools, reply with exactly these lowercase hexadecimal characters and nothing else: ' +
      marker;
    const prompt =
      'Without using any tools, reply with RECALL- followed immediately by the exact 16 hexadecimal characters from your previous reply. Nothing else.';
    let stage = 'setup',
      failure = '';
    let store: Store | undefined,
      server: Awaited<ReturnType<typeof listen>> | undefined,
      d: Awaited<ReturnType<typeof desktop>> | undefined;
    let cwd = '',
      owned = '',
      created = false;
    const original = Wire.prototype.request;
    // Fail before any extra thread, unrelated history or third turn can be opened.
    let turns = 0;
    Wire.prototype.request = async function (method, data, timeout) {
      if (method === 'thread/start') {
        check(!!cwd && !created && data.cwd === cwd);
        created = true;
      }
      if (method === 'thread/list') check(!!cwd && data.cwd === cwd);
      if (data.threadId !== undefined) check(!!owned && data.threadId === owned);
      if (method === 'turn/start') {
        check(!!owned && data.threadId === owned && ++turns <= 2);
        check(
          Array.isArray(data.input) &&
            data.input.length === 1 &&
            object(data.input[0]).text === (turns === 1 ? seed : prompt),
        );
      }
      return original.call(this, method, data, timeout);
    };
    async function personal(run: (rpc: Wire, events: Dict[]) => Promise<void>) {
      const host = new Host({ cwd, bin: 'codex', args: ['app-server', '--stdio'], env: codexEnvironment() });
      const events: Dict[] = [];
      const rpc: Wire = new Wire(
        host.child,
        (method, data, id) => {
          if (id !== undefined) return rpc.decline(id);
          if (method === 'turn/completed' && record(data) && data.threadId === owned)
            events.push(object(data.turn));
        },
        () => {},
      );
      try {
        await rpc.request('initialize', {
          clientInfo: { name: 'personal_desktop_test', version: '1.0.0' },
          capabilities: { experimentalApi: true },
        });
        rpc.notify('initialized');
        await run(rpc, events);
      } finally {
        await host.close();
      }
    }
    try {
      const work = join(root, 'work');
      mkdirSync(work, { mode: 0o700 });
      const provider = createCodexProvider();
      const options = { launch: localCodex(work), nativeProviders: [provider], harness: {} };
      store = new Store(join(root, 'store.sqlite'), workspaceKey(options));
      const app = new Runtime(store, options);
      server = await listen(app, { token: randomBytes(32).toString('hex') });
      app.work.command({
        kind: 'project',
        id: 'create',
        sessionId: 'human',
        projectId,
        name: '原生验证',
        coordinatorName: 'Alice',
      });
      cwd = realpathSync(app.work.files.workspace({ kind: 'project', id: projectId }));
      check(cwd.startsWith(root + sep) && readdirSync(cwd).length === 0);
      stage = 'new private thread';
      await personal(async (rpc, events) => {
        const thread = object(object(await rpc.request('thread/start', { cwd })).thread);
        check(thread.cwd === cwd);
        owned = string(thread.id);
        stage = 'initial native reply';
        const sent = object(
          await rpc.request('turn/start', { threadId: owned, input: [{ type: 'text', text: seed }] }),
        );
        const id = object(sent.turn).id;
        const until = Date.now() + 90000;
        while (!events.some((t) => t.id === id) && Date.now() < until) await delay(100);
        check(events.some((t) => t.id === id && t.status === 'completed'));
      });
      stage = 'pair isolated desktop';
      const invite = app.devices.command(administrator, { kind: 'invite', manage: true });
      check('code' in invite);
      d = await desktop();
      await d.size(1440, 900);
      const p = d.page;
      p.setDefaultTimeout(24000);
      await pair(p, server.port, invite);
      await p.locator('.who').filter({ hasText: 'Alice' }).waitFor();
      stage = 'project discovery';
      await p.locator('.project-route').click();
      await p.locator('.right').getByText('外部会话', { exact: true }).click();
      const sheet = p.locator('dialog .sheet-body:not([hidden])');
      const button = (name: string) => sheet.getByRole('button', { name, exact: true });
      const entries = sheet.locator('.native-entry');
      await entries.first().waitFor();
      check((await entries.count()) === 1);
      await entries.click();
      stage = 'read-only link and history';
      await button('关联只读').click();
      const answers = sheet.locator('.native-message.assistant .native-body');
      await answers.first().waitFor();
      check((await answers.first().innerText()).trim() === marker);
      const key = bindingKey(projectId, { engine: 'codex', id: owned });
      const link = () => app.native!.journal.get(key);
      check(link()?.thread.id === owned && !link()?.writable);
      stage = 'explicit grant';
      await button('访问权限').click();
      await sheet.getByRole('switch', { name: '允许按原生权限发送' }).check();
      await button('保存权限').click();
      check(!link()?.writable);
      await button('确认授权').click();
      await button('返回会话').click();
      check(link()?.writable && !link()?.allowedBots.length);
      stage = 'desktop direct send';
      await sheet.getByLabel('发往原生会话的正文').fill(prompt);
      await button('发送至原生会话').click();
      stage = 'native terminal receipt';
      await sheet.locator('.native-receipt').filter({ hasText: '已完成' }).waitFor({ timeout: 110000 });
      stage = 'desktop context';
      await answers.nth(1).waitFor();
      check((await answers.last().innerText()).trim() === 'RECALL-' + marker);
      stage = 'native history and identity';
      const history = await provider.read(link()!.thread);
      check(turns === 2 && history.thread.id === owned && history.thread.cwd === cwd);
      check(history.messages.length === 4 && history.messages[2]?.text === prompt);
      check(
        history.messages[3]?.role === 'assistant' && history.messages[3].text.trim() === 'RECALL-' + marker,
      );
    } catch (e) {
      // No Playwright locator dumps, user profile information, IDs or model text.
      failure = stage + (e instanceof Fault ? ' (protocol check)' : '');
    } finally {
      try {
        await d?.close();
      } catch {
        failure ||= 'desktop shutdown';
      }
      try {
        await server?.close();
      } catch {
        failure ||= 'server shutdown';
      }
      try {
        store?.close();
      } catch {
        failure ||= 'store shutdown';
      }
      try {
        if (owned)
          await personal(async (rpc) => {
            const thread = object(object(await rpc.request('thread/read', { threadId: owned })).thread);
            check(thread.id === owned && thread.cwd === cwd);
            await rpc.request('thread/archive', { threadId: owned });
          });
      } catch {
        failure += ' (could not archive the new test thread)';
      } finally {
        Wire.prototype.request = original;
        process.umask(mask);
        rmSync(root, { recursive: true, force: true });
      }
    }
    if (failure) throw Error('Native desktop smoke failed at ' + failure);
  },
);
