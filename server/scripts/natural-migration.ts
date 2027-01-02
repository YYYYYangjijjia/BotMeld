// Opt-in two-instance acceptance. Only synthetic user text reaches the engine.
import { mkdirSync, copyFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { localCodex } from '../src/codex/host.ts';
import { codeOf, delay, Fault } from '../src/common.ts';
import { administrator } from '../src/devices.ts';
import { Runtime } from '../src/runtime.ts';
import { Store } from '../src/store.ts';
import { bear, dusk } from '../src/visual-spec.ts';
import { editions } from '../src/visuals.ts';
import { visualWorkshop } from '../src/visual-workshop.ts';
import { resourceTransfer } from '../src/resources.ts';
import { probeRoot } from './probe.ts';

async function run() {
  const [flag, provider] = process.argv.slice(2);
  if (
    !process.env.BM_RUN ||
    !process.env.BM_CHECKS ||
    flag !== '--live' ||
    !['codex', 'antigravity', 'claude'].includes(provider!)
  )
    throw new Fault('managed_live_opt_in_required');
  const { root } = probeRoot('natural-migration');
  async function instance(name: string, source?: string) {
    const cwd = join(root, name);
    mkdirSync(cwd);
    const app = new Runtime(new Store(':memory:', 'isolated'), {
      launch: localCodex(cwd),
      chatEngines: { root: join(cwd, 'engines') },
      extensions: { root: cwd, env: { HOME: cwd } },
      harness: {
        write: false,
        web: false,
        network: false,
        memory: false,
        apps: false,
        extensions: false,
        subagents: false,
      },
      session: {
        ephemeral: true,
        instructions:
          'Use only synthetic data in this isolated workspace. Do not use the shell, other accounts, network or external files.',
      },
      autoRegister: true,
    });
    try {
      if (provider !== 'codex') await app.inspect(provider!);
      const { store, work } = app;
      const inv = app.devices.command(administrator, { kind: 'invite', manage: true });
      assert.ok(inv && 'inviteId' in inv);
      const { instanceId, protocol, inviteId, code } = inv;
      const phone = app.devices.pair({
        instanceId,
        protocol,
        inviteId,
        code,
        platform: 'android',
        name: 'Synthetic',
      }).device.id;
      work.command({ kind: 'bot', sessionId: name, name: 'Designer', provider, model: null, id: 'create' });
      const actor = work.ledger.bot(name);
      const folder = work.files.workspace(actor.scope);
      if (source) copyFileSync(source, join(folder, 'example.json'));
      else {
        for (const pack of [bear, dusk]) visualWorkshop(work, { action: 'save', pack }, phone);
        work.library!.request({
          action: 'create',
          scope: 'global',
          name: 'test-method',
          description: 'Test',
          body: 'Count items.',
        });
      }
      const prompt = source
        ? '把我从另一套服务器拿来的 example.json 里的所有自定义资源导入到这里，在工作区根目录。导完检查一下。'
        : '把我所有自定义资源打包导出到工作区，我要在另一套服务器上导入。';
      const start = Date.now();
      await store.fromDevice(phone, () =>
        app.command({ id: 'message', kind: 'message', sessionId: name, text: prompt }),
      );
      for (;;) {
        await delay(200);
        const state = work.ledger.state(name)!;
        if (state.review || state.active?.questions.length || state.recovery || Date.now() - start > 200000)
          throw new Fault('incomplete');
        if (!state.active && !state.queue.length) break;
      }
      const entries = resourceTransfer(app, { op: 'list' }, phone).items;
      console.log({ name, ms: Date.now() - start, items: entries.length, confirmations: 0 });
      assert.equal(entries.length, 3);
      assert.equal(editions(store).length, 2);
      if (!source) {
        const out = readdirSync(folder).find((f) => /^resources-[a-f0-9]+\.json$/.test(f));
        assert.ok(out);
        return join(folder, out);
      }
      assert.equal(
        store.db.prepare("SELECT 1 FROM library_current WHERE json_extract(data,'$.enabled')=1").get(),
        undefined,
      );
    } finally {
      await app.shutdown();
      app.store.close();
    }
  }
  const file = await instance('origin');
  assert.ok(file);
  await instance('destination', file);
}
run().catch((e) => {
  console.error(codeOf(e), e?.code === 'ERR_ASSERTION' ? e.stack.split('\n').slice(0, 4) : '');
  process.exitCode = 1;
});
