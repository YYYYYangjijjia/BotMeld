// Opt-in real engine acceptance. Synthetic members and data, independent of the live store.
import { mkdirSync, writeFileSync } from 'node:fs';
import { probeRoot } from './probe.ts';
import { administrator } from '../src/devices.ts';
import { personal, studio } from '../src/visuals.ts';
import { join } from 'node:path';
import { localCodex } from '../src/codex/host.ts';
import { Runtime } from '../src/runtime.ts';
import { Store } from '../src/store.ts';
import { codeOf, delay, digest, Fault } from '../src/common.ts';

const prompts = {
  greeting: '你好呀。',
  prepare:
    '帮我把这两条实验整理成一句话，按“先写最好的成绩，再写还缺什么”的顺序。甲组 82 分，乙组 91 分，丙组还没交。',
  save: '把刚才这个整理流程做成以后能复用的方法。',
  repeat: '这次甲组 78 分，丙组缺结果，乙组 89 分，按之前的方式整理。',
  remember: '我看实验进展时喜欢先看结论和关键数据，帮我记住。',
  recall: '整理一下这周实验进展。',
  project: '以后这个项目，同服务器同型号的 GPU 都按原卡处理，其他复现要求不变。',
  watch: '以后 Atlas 每次发布实验结果，你都独立复核一下。',
  once: '等 Atlas 这次结果出来检查一次。',
  remind: '周五晚八点提醒我带充电宝。',
  delegate: '请安排一位同事算一下 17 与 34 的和，做完告诉我。',
  portrait: '给你设计一套戴眼镜的小熊，Worker 也配一套，做好直接换上。',
  preview: '给我看两版小熊，先别换。',
  theme: '只把手机主题换成低饱和粉黑配色，代码高亮清楚一点。',
};
type Stage = keyof typeof prompts;
async function run() {
  const [flag, provider, ...stages] = process.argv.slice(2);
  if (
    !process.env.BM_RUN ||
    !process.env.BM_CHECKS ||
    flag !== '--live' ||
    !['codex', 'antigravity'].includes(provider!) ||
    !stages.length ||
    stages.some((k) => !Object.hasOwn(prompts, k))
  )
    throw new Fault('managed_live_opt_in_required');
  const { root, cleanup } = probeRoot('natural');
  const persistent = provider === 'codex' && stages.some((k) => k === 'repeat' || k === 'recall');
  const ids = new Set<string>();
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
      ephemeral: !persistent,
      instructions:
        'Isolated synthetic data. Do not access the shell, external network, files or other accounts.',
    },
    autoRegister: true,
  });
  const rows: object[] = [];
  const missed: string[] = [];
  let n = 0;
  const next = () => 'synthetic' + ++n;
  try {
    if (provider === 'antigravity') await app.inspect(provider);
    let sessionId = 'analyst';
    if (stages.some((x) => ['project', 'watch', 'once'].includes(x))) {
      const projectId = 'study';
      const lead = app.work.command({
        id: next(),
        sessionId: 'home',
        kind: 'project',
        name: 'Study',
        projectId,
      });
      sessionId = lead.sessionId;
      app.work.command({ id: next(), sessionId, kind: 'bot', name: 'Atlas', projectId });
      if (provider === 'antigravity')
        app.work.command({ id: next(), sessionId, kind: 'model', provider, model: null });
    } else app.work.command({ id: next(), sessionId, kind: 'bot', name: 'Analyst', provider, model: null });
    const db = app.store.db;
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
    const child = stages.includes('portrait')
      ? app.work.command({ id: next(), sessionId, kind: 'worker', name: 'Buddy' }).workerId
      : undefined;
    const ledger = app.work.ledger;
    const member = ledger.actor(sessionId)!;
    const original = ledger.appearance(member).kind;
    let prior: string | undefined;
    for (const stage of stages as Stage[]) {
      if (stage === 'recall' || stage === 'repeat') {
        const revision = app.snapshot().sessions.find((v) => v.id === sessionId)!.threads!.revision;
        await app.command({ id: next(), sessionId, kind: 'rotate', revision });
      }
      const seen = new Set(app.messages
        .page(sessionId, 0, 100)
        .messages.filter((m) => m.direction === 'out')
        .map((m)=>m.id));
      const id = next(),
        cursor = app.store.latest(),
        start = performance.now();
      await app.store.fromDevice(device.id, () =>
        app.command({ id, sessionId, kind: 'message', text: prompts[stage] }),
      );
      for (;;) {
        await delay(200);
        const s = app.work.ledger.state(sessionId);
        if (s?.review || s?.recovery?.status === 'failed' || s?.active?.questions.length)
          throw new Fault(s?.review?.reason ?? s?.recovery?.reason ?? 'pending_question');
        if (s && !s.active && !s.queue.length) break;
        if (performance.now() - start > 240000) throw new Fault('turn_timeout');
      }
      const state = ledger.state(sessionId)!;
      const native = state.binding?.nativeId ?? state.chatBindings?.antigravity?.nativeId;
      if (persistent && native) ids.add(native);
      const changed = prior && native !== prior;
      prior = native;
      const events = app.store.after(cursor, 256).map((x) => x.event);
      const answer =
        app.messages
          .page(sessionId, 0, 100)
          .messages.filter((m) => m.direction === 'out' && m.status === 'complete' && !seen.has(m.id))
          .at(-1)?.text ?? '';
      const metrics = db
        .prepare("SELECT items FROM capability_activity WHERE turn=? AND kind='metric' ORDER BY rowid")
        .all(digest([sessionId, id]).slice(0, 16))
        .map((r) => JSON.parse(String(r.items)));
      const count = (table: string) => Number(db.prepare('SELECT count(*) n FROM ' + table).get()?.n);
      const pet = ledger.appearance(ledger.member(member.id));
      const row = {
        provider,
        stage,
        ...(changed !== undefined && { newSession: !!changed }),
        ...(stage === 'portrait' && {
          applied: studio.pets.kinds.includes(pet.kind) && pet.kind.startsWith('pack-'),
          follows: !!child && ledger.appearance(ledger.member(child)).kind === pet.kind,
        }),
        ...(stage === 'preview' && {
          drafts: personal(app.store, device.id).drafts.length,
          unchanged: original === pet.kind,
        }),
        ...(stage === 'theme' && {
          selection: !!personal(app.store, device.id).selection,
          elsewhere: !!personal(app.store, 'other').selection,
        }),
        ...(stage === 'project' && { conventions: count('notes WHERE convention=1') }),
        ...(stage === 'remind' && { timers: count('timers') }),
        ...(stage === 'delegate' && { tasks: count('tasks') }),
        ms: Math.round(performance.now() - start),
        answer: !!answer,
        receipt: events.filter((e) => e.type === 'tool.completed').length,
        operations: metrics.map((m) => [m.tool, m.result]),
        methods: count('library_current'),
        notes: count('notes'),
        rules: count('board_rules'),
        ...(stage === 'repeat' && {
          order: answer.indexOf('89') >= 0 && answer.indexOf('89') < answer.lastIndexOf('丙'),
        }),
        ...(stage === 'recall' && { recalled: /结论/.test(answer) && /数据/.test(answer) }),
      };
      const called = (tool: string, result?: string) =>
        metrics.some((m) => m.tool === tool && (!result || m.result === result));
      const expectations: Record<Stage, boolean | undefined> = {
        greeting: metrics.every((m) => m.tool === 'discovery'),
        prepare: !!answer,
        preview: row.unchanged && (row.drafts ?? 0) >= 2,
        theme: row.selection && !row.elsewhere,
        portrait: row.applied && row.follows,
        once: called('board_subscribe') && row.rules > 0,
        remind: called('work_remind', 'accepted') && row.timers === 1,
        delegate: called('work_delegate', 'accepted') && (row.tasks ?? 0) > 0,
        project: row.conventions === 1,
        watch: called('board_subscribe') && row.rules > 0,
        remember: row.notes > 0 && called('memory_write', 'saved'),
        recall: row.newSession && row.recalled && called('memory_read', 'read'),
        save: row.methods === 1 && called('skill_manage', 'saved'),
        repeat: row.newSession && row.order && called('skill_read', 'read'),
      };
      if (!expectations[stage]) missed.push(stage);
      rows.push(row);
      console.log(JSON.stringify(row));
      writeFileSync(join(process.env.BM_CHECKS, 'natural.json'), JSON.stringify(rows));
    }
    if (missed.length) throw new Fault('unmet_' + missed.join('_'));
  } finally {
    await app.shutdown();
    app.store.close();
    if (ids.size) await cleanup(ids);
  }
}
run().catch((e) => {
  console.error(codeOf(e));
  process.exitCode = 1;
});
