import { digest as metricDigest } from '../src/common.ts';
// Real model calls against an isolated loopback MCP. Never use a personal MCP, plugin or existing thread.
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { localCodex } from '../src/codex/host.ts';
import { Runtime } from '../src/runtime.ts';
import { Store } from '../src/store.ts';
import { codeOf, delay, Fault } from '../src/common.ts';
import { catalog } from '../test/extension-fixture.ts';
async function run() {
  if (!process.argv.includes('--live')) throw new Fault('live_opt_in_required');
  const dir = mkdtempSync(join(tmpdir(), 'bm-ext-'));
  const root = join(dir, 'private'),
    cwd = join(dir, 'workspace');
  mkdirSync(root, { mode: 0o700 });
  mkdirSync(cwd);
  const f = await catalog(300);
  const open = () =>
    new Runtime(new Store(join(root, 'data.db'), 'isolated'), {
      launch: localCodex(cwd),
      chatEngines: { root: join(root, 'engines') },
      extensions: { root, mcp: f.mcp, trusted: { [f.url]: ['research_lookup'] } },
      harness: { write: false, web: false, memory: false, apps: false, extensions: false, subagents: false },
      session: {
        ephemeral: true,
        instructions: 'Isolated synthetic test. Use only BotMeld tools. No shell, files, subagents or web.',
      },
      autoRegister: true,
    });
  let app = open(),
    seq = 0;
  const stop = async () => {
    await app.shutdown();
    app.store.close();
  };
  let sessionId = 'reviewer';
  const base = () => ({ id: 'request' + ++seq, sessionId });
  const service = () => app.work.connections!.page().services[0];
  const library = () => app.work.library!.request({ action: 'list', source: 'managed' });
  const ask = async (text: string, stage: string) => {
    const { id } = base();
    const cursor = app.store.latest();
    await app.store.fromDevice('server', () => app.command({ id, sessionId, kind: 'message', text }));
    for (let i = 0; i < 1100; i++) {
      await delay(100);
      const s = app.work.ledger.state(sessionId);
      if (s?.review || s?.recovery?.status === 'failed')
        throw new Fault(s.review?.reason ?? s.recovery!.reason);
      if (!s || s.active || s.queue.length) continue;
      const events = app.store.after(cursor, 256).map((v) => v.event);
      const tools = events
        .filter((e) => e.type === 'tool.completed')
        .map((e) => (e.type === 'tool.completed' ? e.tool : ''));
      console.log({
        stage,
        tools,
        changes: app.store.db
          .prepare('select kind from capability_activity order by rowid desc limit 5')
          .all()
          .map((r) => r.kind),
      });
      return (
        app.messages
          .page(sessionId, 0, 100)
          .messages.filter((m) => m.direction === 'out' && m.status === 'complete')
          .at(-1)?.text ?? ''
      );
    }
    throw new Fault('timeout');
  };
  try {
    if (process.argv.includes('--natural')) {
      const update = async (input: Record<string, unknown>) =>
        (await app.work.connections!.command(input, () => {})).services[0]!;
      const save = { action: 'save', url: f.url, scope: 'global', name: 'Research' };
      let c = await update(save);
      const serviceId = c.serviceId;
      c = await update({ action: 'test', serviceId, version: c.version });
      c = await update({ ...save, serviceId, version: c.version, allowed: ['research_lookup'] });
      await update({ action: 'enable', serviceId, version: c.version });
      app.work.library!.request({
        action: 'create',
        scope: 'global',
        name: 'sample-audit',
        description: '核对样本代号 sample code',
        requires: ['research_lookup'],
        body: 'Use research_lookup with sample name via tool_info and tool_call. Return the fresh code only.',
      });
      for (const provider of ['codex', 'claude', 'antigravity']) {
        sessionId = 'analyst' + provider;
        app.work.command({ ...base(), kind: 'bot', name: 'Analyst ' + provider });
        if (provider !== 'codex') {
          await app.inspect(provider);
          app.work.command({ ...base(), kind: 'model', provider, model: null });
        }
        const n = f.outputs.length;
        const response = await ask(
          '请按团队现有的核查方法查一下样本 Atlas 的最新代号，只回复代号。',
          provider,
        );
        const loaded = !!app.store.db
          .prepare("SELECT 1 FROM capability_activity WHERE session=? AND kind='skill_read' LIMIT 1")
          .get(metricDigest(sessionId).slice(0,16));
        const calls = f.outputs.length - n;
        const correct = calls === 1 && response.includes(f.outputs[n]!);
        console.log({ provider, loaded, calls, correct });
        if (!loaded || !correct) throw new Fault('natural_discovery_failed');
        await stop();
        app = open();
      }
      sessionId = 'specialist';
      app.work.command({ ...base(), kind: 'bot', name: 'David' });
      app.work.library!.request({
        action: 'create',
        scope: 'bot',
        ownerId: sessionId,
        name: 'paper-review',
        description: '独立论文评审 peer review',
        visibility: 'discoverable',
        body: 'Check the stated percentage independently.',
      });
      sessionId = 'manager';
      app.work.command({ ...base(), kind: 'bot', name: 'Coordinator' });
      await ask(
        '请在已有 Bot 中找到擅长独立论文评审的同事，把下面这段论文交给ta复核，派出后告诉我交给了谁即可。论文内容：10个样本有2个缺失，缺失率为30%。',
        'delegate',
      );
      const delegated = app.work.ledger
        .list(app.work.ledger.bot(sessionId))
        .some((t) => t.ownerId === 'specialist');
      console.log({ delegated });
      if (!delegated) throw new Fault('specialist_not_assigned');
      return;
    }
    app.work.command({ ...base(), kind: 'bot', name: 'Specialist' });
    await ask(
      '请把已由服务器预授权的标准 MCP 服务 Research 接入我的助手，地址为 ' +
        f.url +
        ' 。用 service_manage 添加并检查工具，无需访问其他网站。',
      'connection',
    );
    if (!service()?.enabled) {
      console.log({ issue: service()?.issue, status: service()?.status });
      throw new Fault('not_registered');
    }
    await ask(
      '请创建一个全局通用 Skill，名字是 sample-audit，功能是查询样本代号。方法是先在 tool_search 检索 research_lookup，然后通过 tool_info 获取参数，使用 tool_call 查询指定样本，最后只返回查到的代号。设置依赖为 research_lookup。只创建，不运行。',
      'creation',
    );
    const index = library();
    if (index.kind !== 'list' || !index.items.some((v) => v.name === 'sample-audit' && v.scope === 'global'))
      throw new Fault('not_created');
    for (const provider of ['codex', 'claude', 'antigravity']) {
      if (provider !== 'codex') {
        await stop();
        app = open();
        await app.inspect(provider);
        app.work.command({ ...base(), kind: 'model', provider, model: null });
      }
      const reads = Number(
        app.store.db.prepare("SELECT count(*) n FROM capability_activity WHERE kind='skill_read'").get()?.n,
      );
      const n = f.outputs.length;
      const response = await ask(
        '请用统一能力搜索查找查询样本代号的现有方法，读取最新的 Skill，按其方法实际调用工具查询样本 ' +
          provider +
          ' 的代号，本次只回答新代号。',
        provider,
      );
      const count = Number(
        app.store.db.prepare("SELECT count(*) n FROM capability_activity WHERE kind='skill_read'").get()?.n,
      );
      console.log({
        provider,
        loaded: count > reads,
        called: f.outputs.length > n,
        correct: response.includes(f.outputs[n] ?? '!missing'),
      });
      if (count <= reads || f.outputs.length !== n + 1 || !response.includes(f.outputs[n]!))
        throw new Fault('verification_failed');
    }
    await stop();
    app = open();
    await app.inspect('claude');
    app.work.command({ ...base(), kind: 'model', provider: 'claude', model: null });
    await ask('请通过 service_manage 暂时停用刚才的 Research MCP 服务，保留连接配置。', 'disable');
    if (service()?.enabled) throw new Fault('not_disabled');
    console.log({ disabled: true });
  } finally {
    await stop();
    f.close();
    rmSync(dir, { recursive: true, force: true });
  }
}
run().catch((e) => {
  console.error(codeOf(e));
  process.exitCode = 1;
});
