// Opt-in live A4/A5. The only messages sent are the three natural prompts.
// Inspect resulting state, never forward workspace records or log model output.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { localCodex } from '../src/codex/host.ts';
import { codeOf, delay, digest, Fault } from '../src/common.ts';
import { administrator } from '../src/devices.ts';
import { Runtime } from '../src/runtime.ts';
import { Store } from '../src/store.ts';
import { builtinThemes } from '../src/visual-themes.ts';
import { editions, personal, visualFiles, visualManifest } from '../src/visuals.ts';
import { probeRoot } from './probe.ts';

const prompts = {
  preview: '设计两只薄荷色小狐狸，先让我看看。',
  apply: '第二只戴眼镜，直接换上。',
  theme: '把内置粉黑主题的字符串换成薄荷绿，应用到手机。',
};
function mint(color?: string) {
  if (!color) return false;
  const r = parseInt(color.slice(1, 3), 16);
  const g = parseInt(color.slice(3, 5), 16);
  const b = parseInt(color.slice(5), 16);
  return g > r && g + 16 >= b && b > r;
}

async function run() {
  const [flag, provider, suite = 'all'] = process.argv.slice(2);
  const checks = process.env.BM_CHECKS;
  if (
    !process.env.BM_RUN ||
    !checks ||
    flag !== '--live' ||
    (provider !== 'codex' && provider !== 'antigravity' && provider !== 'claude') ||
    !['all', 'A4', 'A5'].includes(suite)
  )
    throw new Fault('managed_live_opt_in_required');
  const { root } = probeRoot('natural-visual');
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
        'Isolated synthetic data. Do not access the shell, external network, files or other accounts.',
    },
    autoRegister: true,
  });
  let n = 0;
  const next = () => 'synthetic' + ++n;
  const rows: object[] = [];
  const missed: string[] = [];
  try {
    if (provider !== 'codex') await app.inspect(provider);
    const { store, work } = app;
    const { ledger } = work;
    const sessionId = 'designer';
    work.command({ id: next(), kind: 'bot', sessionId, name: 'Designer', provider, model: null });
    function pair(platform: string) {
      const invite = app.devices.command(administrator, { kind: 'invite', manage: false });
      if (!invite || !('inviteId' in invite)) throw new Fault('invite_failed');
      const { instanceId, protocol, inviteId, code } = invite;
      return app.devices.pair({ instanceId, protocol, inviteId, code, platform, name: 'Test' }).device.id;
    }
    const phone = pair('android'),
      pc = pair('windows');
    const child = work.command({ id: next(), sessionId, kind: 'worker', name: 'Buddy' }).workerId!;
    const fixed = work.command({
      id: next(),
      sessionId,
      kind: 'worker',
      name: 'Other',
      pet: { kind: 'owl', color: '#83AC98' },
    }).workerId!;
    const member = ledger.actor(sessionId)!.id;
    const look = (id: string) => ledger.appearance(ledger.member(id));
    const original = digest([look(member)]),
      fixedLook = digest([look(fixed)]);
    const native = digest(builtinThemes);
    let second: string | undefined;
    const stages: (keyof typeof prompts)[] = [];
    if (suite !== 'A5') stages.push('preview', 'apply');
    if (suite !== 'A4') stages.push('theme');
    for (const stage of stages) {
      const id = next(),
        start = performance.now(),
        cursor = store.latest();
      await store.fromDevice(phone, () =>
        app.command({ id, sessionId, kind: 'message', text: prompts[stage] }),
      );
      for (;;) {
        await delay(200);
        const s = ledger.state(sessionId);
        if (s?.review || s?.recovery?.status === 'failed' || s?.active?.questions.length)
          throw new Fault(s?.review?.reason ?? s?.recovery?.reason ?? 'pending_question');
        if (s && !s.active && !s.queue.length) break;
        if (performance.now() - start > 240000) throw new Fault('turn_timeout');
      }
      const answer = app.messages
        .page(sessionId, cursor)
        .messages.some((m) => m.direction === 'out' && m.status === 'complete' && !!m.text);
      const operations = store.db
        .prepare("SELECT items FROM capability_activity WHERE turn=? AND kind='metric' ORDER BY rowid")
        .all(digest([sessionId, id]).slice(0, 16))
        .map((r) => {
          const m = JSON.parse(String(r.items));
          return [m.tool, m.result];
        });
      const personalPhone = personal(store, phone),
        personalPc = personal(store, pc);
      const drafts = personalPhone.drafts.filter((d) => d.pack.type === 'shape');
      const switched = personalPhone.selection?.theme;
      const appearance = look(member);
      const active = editions(store).filter((e) => !e.disabled);
      const chosen = active.find((e) => e.pack.id === switched);
      const palette = chosen?.pack;
      const desktop = visualManifest(store, pc);
      const files = visualFiles(
        (desktop.workshop?.extended ?? desktop.workshop?.catalog ?? desktop).revision,
        store,
        pc,
      ).files;
      const status =
        stage === 'preview'
          ? {
              pair: drafts.length === 2,
              private: personalPc.drafts.length === 0,
              unchanged: digest([appearance]) === original && !active.length,
            }
          : stage === 'apply'
            ? {
                second: !!second && appearance.kind === second,
                specs: appearance.item === 'specs',
                shared: files.some((f) => f.id === appearance.kind),
                follows: digest([look(child)]) === digest([appearance]),
                independent: digest([look(fixed)]) === fixedLook,
              }
            : {
                fork:
                  palette?.type === 'theme' &&
                  palette.base === 'inkrose' &&
                  !palette.target &&
                  palette.id !== 'pack-base-inkrose',
                light: palette?.type === 'theme' && mint(palette.light.syntax?.string),
                dark: palette?.type === 'theme' && mint(palette.dark.syntax?.string),
                shared: files.some((f) => f.id === switched),
                desktopUnchanged: !personalPc.selection,
                originalsIntact: native === digest(builtinThemes),
              };
      if (stage === 'preview') second = drafts[1]?.pack.id;
      const passed = answer && Object.values(status).every(Boolean);
      rows.push({
        provider,
        stage,
        answer,
        operations,
        status,
        passed,
        ms: Math.round(performance.now() - start),
      });
      console.log(JSON.stringify(rows.at(-1)));
      writeFileSync(join(checks, 'natural-visual-' + provider + '-' + suite + '.json'), JSON.stringify(rows));
      if (!passed) {
        missed.push(stage);
        if (stage === 'preview') stages.splice(stages.indexOf('apply'), 1);
      }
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
