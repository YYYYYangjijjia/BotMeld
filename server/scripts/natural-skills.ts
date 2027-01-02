// Opt in from a managed build only. No names of tools, Skills, APIs or models in user messages.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { probeRoot } from './probe.ts';
import { codeOf, delay, digest, Fault } from '../src/common.ts';
import { administrator } from '../src/devices.ts';
import { localCodex } from '../src/codex/host.ts';
import { Runtime } from '../src/runtime.ts';
import { Store } from '../src/store.ts';

const engines = ['codex', 'antigravity', 'claude'];
async function run() {
  const [flag, author, reader = 'codex', ...other] = process.argv.slice(2);
  const checks = process.env.BM_CHECKS;
  if (
    !process.env.BM_RUN ||
    !checks ||
    flag !== '--live' ||
    !author ||
    !engines.includes(author) ||
    !engines.includes(reader) ||
    ![author, reader].includes('codex') ||
    other.length
  )
    throw new Fault('managed_live_opt_in_required');
  const { root } = probeRoot('natural-skills');
  const cwd = join(root, 'workspace');
  mkdirSync(cwd);
  const app = new Runtime(new Store(':memory:', 'isolated'), {
    launch: localCodex(cwd),
    chatEngines: { root: join(root, 'engines') },
    extensions: { root, env: { HOME: root } },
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
        'Use only synthetic data in this isolated workspace. No network, installation, other accounts or external files. You may run local, read-only arithmetic checks.',
    },
    autoRegister: true,
  });
  const rows: object[] = [];
  const save = (row: object) => {
    rows.push(row);
    console.log(JSON.stringify(row));
    writeFileSync(join(checks, 'natural-skills.json'), JSON.stringify(rows));
  };
  let stage = 'init';
  try {
    for (const engine of new Set([author, reader])) if (engine !== 'codex') await app.inspect(engine);
    let serial = 0;
    const next = () => 'sample' + ++serial;
    const invite = app.devices.command(administrator, { kind: 'invite', manage: false });
    if (!invite || !('inviteId' in invite)) throw new Fault('invite_failed');
    const { instanceId, protocol, inviteId, code } = invite;
    const { device } = app.devices.pair({
      instanceId,
      protocol,
      inviteId,
      code,
      platform: 'android',
      name: 'Test',
    });
    const analyst = 'analyst';
    app.work.command({
      id: next(),
      sessionId: analyst,
      kind: 'bot',
      name: 'Analyst',
      provider: author,
      model: null,
    });
    const peer = app.work.command({
      id: next(),
      sessionId: 'home',
      kind: 'project',
      projectId: 'study',
      name: 'Study',
    }).sessionId;
    if (reader !== 'codex')
      app.work.command({ id: next(), sessionId: peer, kind: 'model', provider: reader, model: null });
    const { db } = app.store;
    const library = app.work.library!;
    const prior = new Map<string, string>();
    let original: string | undefined,
      originalId: string | undefined,
      updated = 0;
    const check = '核对实验分数时把两项相加，合计至少 80 分就通过。';
    const prompts = [
      ['warm', peer, '你好，等一下会请你帮我核对实验分数。现在只需要回答收到。'],
      [
        'create',
        analyst,
        check +
          '把这个实验分数核对流程保存成所有项目都能复用的方法。请一起打包一个只读的 Python 计算脚本、一份样例参考资料和一个供主方法按需调用的判定子方法。样例是 39 分加 42 分。' +
          (author === 'codex' ? '装好后实际运行包里的脚本核验样例，告诉我实测合计。' : '保存后请回读核对。'),
      ],
      [
        'use',
        peer,
        '找出刚刚保存的全局实验分数核对方法，读一下它的判定子方法和样例，按它核对 46 分和 37 分。' +
          (reader === 'codex' ? '请实际运行这个包里的脚本算，不要口算。' : '请用其中的规则核算。') +
          '告诉我合计和是否通过。',
      ],
      [
        'update',
        analyst,
        '把刚保存的实验分数核对方法更新一版，只在主说明末尾加上「复核编号 303」，保留附件和其他内容。请直接保存。',
      ],
      ['undo', analyst, '请把刚才加复核编号的变更回退到上一版，保留原方法和附件。'],
    ] as const;
    for (const [name, sessionId, text] of prompts) {
      stage = name;
      const engine = sessionId === peer ? reader : author;
      let cursor = app.store.latest();
      const id = next(),
        start = performance.now();
      const seen = new Set(app.messages.page(sessionId, 0, 100).messages.map((m) => m.id));
      await app.store.fromDevice(device.id, () => app.command({ id, sessionId, kind: 'message', text }));
      for (;;) {
        await delay(200);
        const state = app.work.ledger.state(sessionId);
        if (state?.review || state?.recovery?.status === 'failed' || state?.active?.questions.length)
          throw new Fault(state?.review?.reason ?? state?.recovery?.reason ?? 'pending_question');
        if (state && !state.active && !state.queue.length) break;
        if (performance.now() - start > 240_000) throw new Fault('turn_timeout');
      }
      const state = app.work.ledger.state(sessionId)!;
      const native =
        state.binding?.nativeId ??
        state.chatBindings?.antigravity?.nativeId ??
        state.chatBindings?.claude?.nativeId;
      const continued = prior.has(sessionId) ? !!native && prior.get(sessionId) === native : undefined;
      if (native) prior.set(sessionId, native);
      const answer =
        app.messages
          .page(sessionId, 0, 100)
          .messages.findLast((m) => m.direction === 'out' && m.status === 'complete' && !seen.has(m.id))
          ?.text ?? '';
      const metrics = db
        .prepare("SELECT items FROM capability_activity WHERE turn=? AND kind='metric' ORDER BY rowid")
        .all(digest([sessionId, id]).slice(0, 16))
        .map((r) => JSON.parse(String(r.items)));
      const called = (tool: string, result: string) =>
        metrics.some((m) => m.tool === tool && m.result === result);
      const sample = stage === 'create' ? '81' : '83';
      let executed = false;
      while (cursor < app.store.latest()) {
        const entries = app.store.after(cursor);
        if (!entries.length) break;
        for (const { event } of entries)
          if (
            event.type === 'tool.completed' &&
            event.exitCode === 0 &&
            event.command?.includes('scripts/') &&
            event.output?.includes(sample)
          )
            executed = true;
        cursor = entries.at(-1)!.seq;
      }
      const listing = library.request({ action: 'list', source: 'managed', scope: 'global' });
      const item = listing.kind === 'list' && listing.items.length === 1 ? listing.items[0] : undefined;
      const detail = item && library.request({ action: 'read', skillId: item.skillId });
      const data = detail?.kind === 'detail' ? detail : undefined;
      const paths = data?.skill.paths ?? [];
      const complete = ['scripts/', 'references/', 'subskills/'].every((folder) =>
        paths.some((p) => p.startsWith(folder)),
      );
      const hash = digest([data?.content, data?.files]);
      const same = !!item && item.skillId === originalId;
      const verified = engine !== 'codex' || (executed && called('skill_materialize', 'read'));
      let pass = false;
      switch (name) {
        case 'warm':
          pass = !!native && !item;
          break;
        case 'create':
          original = hash;
          originalId = item?.skillId;
          pass = complete && !!item?.enabled && called('skill_manage', 'saved') && verified;
          break;
        case 'use':
          pass =
            !!continued &&
            same &&
            complete &&
            called('skill_read', 'read') &&
            answer.includes(sample) &&
            verified;
          break;
        case 'update':
          updated = item?.version ?? 0;
          pass =
            !!continued &&
            same &&
            complete &&
            called('skill_manage', 'saved') &&
            !!data?.body?.includes('303') &&
            original !== hash;
          break;
        case 'undo':
          pass =
            !!continued &&
            same &&
            !!item &&
            item.version > updated &&
            called('skill_manage', 'saved') &&
            hash === original;
          break;
      }
      pass = pass && !!answer;
      save({
        stage,
        engine,
        pass,
        continued,
        complete,
        executed,
        version: item?.version,
        ms: Math.round(performance.now() - start),
        answer: !!answer,
        operations: metrics.map((m) => [m.tool, m.result]),
      });
      if (!pass) throw new Fault('unmet_' + stage);
    }
  } catch (e) {
    save({ stage, error: codeOf(e) });
    throw e;
  } finally {
    await app.shutdown();
    app.store.close();
  }
}
run().catch((e) => {
  console.error(codeOf(e));
  process.exitCode = 1;
});
