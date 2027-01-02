// Isolated acceptance. Only --live runs a model; --fixtures checks the same
// synthetic collectors and expected projections without a model or a network.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { probeRoot } from './probe.ts';
import { administrator } from '../src/devices.ts';
import { localCodex } from '../src/codex/host.ts';
import { Runtime } from '../src/runtime.ts';
import { Store } from '../src/store.ts';
import { codeOf, delay, digest, Fault } from '../src/common.ts';
import type { Probe, Target } from '../src/monitors/probes.ts';
import type { Display } from '../src/monitors/card-format.ts';

const prompts = {
  gpu: '把两台服务器各自空闲的 GPU 数和我占的卡数放在同一张监控卡上，直接显示在状态概览里。',
  balances: '再给状态概览加一张卡，把两家服务各自的余额和过去七天的消费放在一起。没记录的就标出来。',
  projects: '再在状态概览里加一张卡，分项目显示 Bot、Worker 和待处理任务的数量。',
};
type Stage = keyof typeof prompts;
const targets: Target[] = [
  { id: 'east', name: 'East', kind: 'gpu' },
  { id: 'west', name: 'West', kind: 'gpu' },
  { id: 'voice', name: 'Voice', kind: 'service', provider: 'doubao' },
  { id: 'social', name: 'Social', kind: 'service', provider: 'tikhub' },
];
const pairs = {
  gpu: [
    ['east', 'idle'],
    ['east', 'mine'],
    ['west', 'idle'],
    ['west', 'mine'],
  ],
  balances: [
    ['voice', 'balance'],
    ['voice', 'spend7d'],
    ['social', 'balance'],
    ['social', 'spend7d'],
  ],
  projects: [
    ['$projects', 'bots'],
    ['$projects', 'workers'],
    ['$projects', 'pending'],
  ],
} as const;
function leaves(w: Display[]): Display[] {
  return w.flatMap((item) => (item.children ? leaves(item.children) : [item]));
}
function matches(stage: Stage, widgets: Display[]) {
  const values = widgets.flatMap((item) => item.values ?? []);
  const has = (value: number) => values.some((row) => row.value === value);
  switch (stage) {
    case 'gpu':
      return has(1) && has(2) && has(3) && widgets.some((w) => w.issue === 'unknown');
    case 'balances':
      return has(16) && has(17) && has(9) && widgets.some((w) => w.issue === 'noHistory');
    case 'projects':
      return (
        ['Alpha', 'Beta'].every((name) => values.filter((row) => row.label === name).length >= 3) &&
        has(0) &&
        has(1) &&
        has(2)
      );
  }
}
async function setup(app: Runtime) {
  let probes = 0;
  // Substitute all I/O before enabling any targets, including host readings.
  const probe: Probe = async (target) => {
    if (target.kind === 'host')
      return {
        kind: 'host',
        cpu: 40,
        memory: { total: 200, available: 100 },
        disk: { total: 500, available: 300 },
      };
    if (target.kind !== 'gpu') throw new Fault('unexpected_probe');
    const east = target.id === 'east';
    return {
      kind: 'gpu',
      sampledAt: Date.now(),
      cards: Array.from({ length: east ? 3 : 4 }, (_, index) => ({
        name: 'Test GPU',
        index,
        totalMiB: 4096,
        usedMiB: index ? 0 : 2048,
        utilization: index ? 0 : 20,
        processes: [],
        accounts: index ? [] : east ? [{ name: 'demo', login: true }] : undefined,
      })),
    };
  };
  Object.assign(app.monitors, { probe });
  app.work.connections!.probe = async (provider) => {
    probes++;
    return {
      kind: 'service',
      provider,
      state: 'verified',
      account: { balance: 16, freeCredit: 0 },
    };
  };
  const plan = { month: '2026-12', checkedAt: Date.now(), payable: 12 };
  app.monitors.cards.data.recordBill('voice', {
    ...plan,
    checkedAt: plan.checkedAt - 7 * 86400000,
    payable: 3,
  });
  app.monitors.speechProbe = async () => {
    probes++;
    return {
      kind: 'service',
      provider: 'doubao',
      state: 'verified',
      billing: { state: 'verified', available: 17 },
      speechPlan: plan,
    };
  };
  const admin = () => app.monitors.page(administrator);
  for (const { id } of targets) {
    const revision = admin().items.find((m) => m.id === id)!.revision;
    app.monitors.command(administrator, {
      kind: 'save',
      id: 'enable-' + id,
      target: id,
      interval: 3600,
      notify: false,
      paused: false,
      revision,
    });
  }
  for (let retry = 0; retry < 50 && admin().items.some((m) => m.settings && !m.reading); retry++)
    await delay(10);
  if (probes !== 2 || admin().items.some((m) => m.settings && !m.reading))
    throw new Fault('fixture_probe_failed');
  return () => probes;
}
async function run() {
  const [flag, engine, ...selected] = process.argv.slice(2);
  const fixture = flag === '--fixtures';
  const provider = fixture ? 'codex' : engine;
  const stages = fixture ? Object.keys(prompts) : selected;
  if (
    !process.env.BM_RUN ||
    !process.env.BM_CHECKS ||
    (!fixture && flag !== '--live') ||
    !['codex', 'antigravity', 'claude'].includes(provider!) ||
    !stages.length ||
    stages.some((k) => !Object.hasOwn(prompts, k))
  )
    throw new Fault('managed_live_opt_in_required');
  const { root } = probeRoot('natural-monitors');
  const cwd = join(root, 'workspace');
  mkdirSync(cwd);
  const app = new Runtime(new Store(':memory:', 'isolated'), {
    launch: localCodex(cwd),
    chatEngines: { root: join(root, 'engines') },
    extensions: { root, env: { HOME: root } },
    monitorTargets: targets,
    autoRegister: true,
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
        'Isolated synthetic data. Do not access the shell, external network, files or other accounts.',
    },
  });
  const rows: object[] = [];
  const missed: Stage[] = [];
  let n = 0;
  const sessionId = 'analyst';
  const next = () => 'case' + ++n;
  try {
    const probes = await setup(app);
    if (provider === 'antigravity' || provider === 'claude') await app.inspect(provider);
    app.work.command({
      kind: 'bot',
      id: next(),
      name: 'Analyst',
      sessionId,
      provider,
      model: null,
    });
    for (const name of ['Alpha', 'Beta']) {
      const projectId = name.toLowerCase();
      const lead = app.work.command({
        kind: 'project',
        id: next(),
        sessionId: 'home',
        name,
        projectId,
      });
      if (name === 'Alpha') {
        app.work.command({
          kind: 'bot',
          id: next(),
          sessionId: lead.sessionId,
          name: 'Advisor',
          projectId,
        });
        app.work.command({
          kind: 'worker',
          id: next(),
          sessionId: lead.sessionId,
          name: 'Analyst Work',
        });
      }
      app.work.command({
        kind: 'access',
        id: next(),
        sessionId,
        projectId,
        mode: 'view',
      });
    }
    const invite = app.devices.command(administrator, {
      kind: 'invite',
      manage: true,
    });
    if (!invite || !('inviteId' in invite)) throw new Fault('invite_failed');
    const { instanceId, protocol, inviteId, code } = invite;
    const { device } = app.devices.pair({
      instanceId,
      protocol,
      inviteId,
      code,
      platform: 'android',
      name: 'Synthetic',
    });
    for (const stage of stages as Stage[]) {
      const start = performance.now();
      const cursor = app.store.latest(),
        id = next();
      const before = new Set(app.monitors.cards.exports().map((c) => c.id + ':' + c.version));
      if (fixture) {
        const detail = pairs[stage].map(([source, field]) => ({
          type: 'metric',
          query: {
            source,
            field,
            op: 'sum',
            ...(stage === 'projects' && { groupBy: 'project' }),
          },
        }));
        app.monitors.cards.importCard(
          {
            version: 1,
            enabled: true,
            spec: { format: 1, name: stage, layouts: { detail } },
          },
          {
            id: stage,
            targets: Object.fromEntries(targets.map((t) => [t.id, t.id])),
          },
        );
      } else {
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
      }
      const page = app.monitors.page(administrator);
      const repeat = app.monitors.page({ id: 'another', manage: true });
      const changed = app.monitors.cards
        .exports()
        .filter((c) => c.enabled && !before.has(c.id + ':' + c.version));
      const valid = changed.some((c) => {
        const spec = JSON.stringify(c.spec.layouts);
        const bound = pairs[stage].every(
          ([source, field]) => spec.includes('"' + source + '"') && spec.includes('"' + field + '"'),
        );
        const view = page.cards!.find((d) => d.id === 'card:' + c.id);
        return (
          bound &&
          view &&
          repeat.cards!.some((d) => d.id === view.id && d.hash === view.hash) &&
          Object.values(view.layouts).some((layout) => matches(stage, leaves(layout)))
        );
      });
      const metrics = app.store.db
        .prepare("SELECT items FROM capability_activity WHERE turn=? AND kind='metric' ORDER BY rowid")
        .all(digest([sessionId, id]).slice(0, 16))
        .map((r) => JSON.parse(String(r.items)));
      const answer = app.messages
        .page(sessionId, cursor)
        .messages.some((m) => m.direction === 'out' && m.status === 'complete' && m.text);
      const row = {
        stage,
        provider: fixture ? 'fixture' : provider,
        changed: changed.length,
        valid,
        answer,
        probes: probes(),
        confirmations: page.proposals.length,
        ms: Math.round(performance.now() - start),
        operations: metrics.map((m) => [m.tool, m.result]),
      };
      rows.push(row);
      console.log(JSON.stringify(row));
      writeFileSync(join(process.env.BM_CHECKS, 'monitors-' + row.provider + '.json'), JSON.stringify(rows));
      if (!valid || (!fixture && !answer) || page.proposals.length || probes() !== 2) missed.push(stage);
    }
    if (missed.length) throw new Fault('unmet_' + missed.join('_'));
  } finally {
    await app.shutdown();
    app.store.close();
  }
}
run().catch((e) => {
  console.error(codeOf(e));
  process.exitCode = 1;
});
