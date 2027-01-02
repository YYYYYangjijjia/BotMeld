import { test } from 'node:test';
import assert from 'node:assert/strict';
import { team } from './team.ts';
import { until } from './util.ts';
import { administrator } from '../src/devices.ts';
import { Monitors } from '../src/monitors/service.ts';
import { cardSpec, evaluate, specification } from '../src/monitors/card-format.ts';
import type { Target } from '../src/monitors/probes.ts';

const metric = (source: string, field: string) => ({
  type: 'metric',
  query: { source, field, op: 'sum' },
});
const example = (name: string, ...widgets: unknown[]) => ({
  format: 1,
  name,
  layouts: { standard: widgets },
});
const added = (spec: unknown) => ({
  id: 'test',
  version: 1,
  enabled: true,
  spec,
});
const node = (id: string): Target => ({
  id,
  kind: 'gpu',
  name: id,
  ssh: 'lab-' + id,
});

test('two GPUs share probes across size variants and readers, distinguish unknown ownership, stale and idle', async (t) => {
  const { w } = team(t);
  let now = Date.now(),
    calls = 0,
    failed = false;
  const monitors = new Monitors(
    w,
    [node('a'), node('b')],
    async (target) => {
      if (target.kind !== 'gpu') throw Error('unused');
      calls++;
      if (failed) throw Error('offline');
      const base = {
        name: 'GPU',
        totalMiB: 2048,
        utilization: 0,
        processes: [],
      };
      return {
        kind: 'gpu',
        sampledAt: now,
        cards: [
          { ...base, index: 0, usedMiB: 0, accounts: [] },
          {
            ...base,
            index: 1,
            usedMiB: 1024,
            accounts: target.id === 'a' ? [{ name: 'private-account', login: true }] : undefined,
          },
        ],
      };
    },
    () => now,
  );
  t.after(() => monitors.close());
  const page = () => monitors.page(administrator);
  for (const target of ['a', 'b']) {
    const revision = page().items.find((m) => m.id === target)!.revision;
    monitors.command(administrator, {
      id: 'save' + target,
      kind: 'save',
      target,
      revision,
      interval: 30,
      notify: false,
      paused: false,
    });
  }
  await until(() =>
    page()
      .items.slice(1)
      .every((m) => m.reading),
  );
  const widgets = ['a', 'b'].flatMap((source) => [metric(source, 'idle'), metric(source, 'mine')]);
  const layouts = { compact: widgets, standard: widgets, detail: widgets };
  const entry = added({ format: 1, name: 'GPU', layouts });
  const opts = { id: 'two', targets: { a: 'a', b: 'b' } };
  assert.equal(monitors.cards.importCard(entry, opts).status, 'created');
  assert.equal(monitors.cards.importCard(entry, opts).status, 'unchanged');
  const missing = monitors.cards.importCard(entry, { id: 'copy' });
  assert.deepEqual(missing.missing, ['a', 'b']);
  const cards = () => page().cards!;
  const read = () => cards().find((c) => c.id === 'card:two')!;
  for (const layout of Object.values(read().layouts)) {
    assert.deepEqual(
      layout!.map((w) => w.issue ?? w.values?.[0]?.value),
      [1, 1, 1, 'unknown'],
    );
  }
  assert.doesNotMatch(JSON.stringify(cards()), /private-account|lab-a/);
  assert.equal(cards().find((c) => c.id === 'card:copy')!.layouts.standard![0]!.issue, 'missing');
  monitors.page({ id: 'other', manage: false });
  assert.equal(calls, 2);
  now += 66_000;
  failed = true;
  assert.equal(read().layouts.standard![0]!.issue, 'stale');
  await until(() => !page().items[1]!.checking);
  assert.equal(read().layouts.standard![0]!.issue, 'unavailable');
  now += 31_000;
  failed = false;
  await until(() => !!read().layouts.standard![0]!.values);
  assert.equal(calls, 6);
});

test('ordinary project and global Bots preview, publish, fork, update and recover display without collector settings or drafts', async (t) => {
  const { script, cmd, app, store } = team(t);
  cmd('daily', 'bot', { name: 'Daily' });
  const p = cmd('entry', 'project', {
    name: 'Project A',
    projectId: 'p',
  }).sessionId!;
  cmd('entry', 'project', { name: 'Project B', projectId: 'b' });
  const call = async (sid: string, action: string, args = {}) =>
    JSON.parse(await script(sid, 'monitor_card', { action, ...args }));
  const page = () => app.monitors.page(administrator);
  const spec = specification.examples[1]!;
  const preview = await call(p, 'preview', { spec });
  assert.deepEqual(preview.preview.layouts.detail[0].values, [{ label: 'Project A', value: 1 }]);
  assert.equal(page().cards!.length, 0);
  const one = await call(p, 'apply', { spec, id: 'stats' });
  assert.equal(one.status, 'applied');
  assert.equal(page().proposals.length, 0);
  assert.equal(page().cards![0]!.layouts.detail![0]!.values!.length, 1);
  assert.equal((await call(p, 'apply', { spec, id: 'stats' })).version, 1);
  const updated = await call(p, 'update', {
    id: 'stats',
    version: 1,
    spec: { ...spec, name: 'New' },
  });
  assert.equal(updated.version, 2);
  assert.equal(
    await script(p, 'monitor_card', {
      action: 'disable',
      id: 'stats',
      version: 1,
    }),
    'stale_card',
  );
  await call(p, 'restore', { id: 'stats', version: 2 });
  assert.equal(page().cards![0]!.name, 'Projects');
  await call(p, 'disable', { id: 'stats', version: 3 });
  assert.equal(page().cards!.length, 0);
  assert.equal(page().items[0]!.settings?.paused, false);
  const fork = await call('daily', 'apply', { id: 'builtin:host' });
  assert.match(fork.id, /^card-/);
  assert.equal(page().cards!.length, 1);
  assert.equal(page().items[0]!.id, 'host');
  assert.equal(store.db.prepare('SELECT COUNT(*) n FROM monitor_proposals').get()!.n, 0);
  assert.equal((await call(p, 'list')).custom.length, 1);
  assert.equal(await script('daily', 'monitor_card', { action: 'read', id: 'stats' }), 'card_not_found');
  const all = app.monitors.cards.exports();
  assert.equal(all.length, 2);
  assert.throws(
    () =>
      app.monitors.cards.importCard(
        all.find((c) => c.projectId === 'p'),
        { id: 'new' },
      ),
    /invalid_card_scope/,
  );
});

test('account metrics never re-probe; separate currencies, seven-day evidence and access', async (t) => {
  const { app } = team(t);
  const cards = app.monitors.cards;
  const now = Date.parse('2026-12-12T03:00:00Z');
  const plan = { month: '2026-12', checkedAt: now, payable: 14 };
  const speech = {
    id: 'speech',
    name: 'voice',
    kind: 'service',
    provider: 'doubao',
    settings: { paused: false },
    reading: {
      kind: 'service',
      provider: 'doubao',
      state: 'verified',
      billing: { state: 'verified', available: 0 },
      speechPlan: plan,
    },
  } as const;
  const tik = {
    id: 'api',
    name: 'social',
    kind: 'service',
    provider: 'tikhub',
    settings: { paused: false },
    reading: {
      kind: 'service',
      provider: 'tikhub',
      state: 'verified',
      account: { balance: 12, freeCredit: 8 },
    },
  } as const;
  const sources = [speech, tik];
  const show = (widgets: unknown[], manage = true) =>
    evaluate(
      cardSpec(example('API', ...widgets)),
      (id) => cards.data.external(sources.find((s) => s.id === id)!, manage),
      () => [],
    ).layouts.standard!;
  const list = [
    metric('speech', 'balance'),
    metric('speech', 'spend7d'),
    metric('api', 'balance'),
    metric('api', 'spend7d'),
  ];
  assert.deepEqual(
    show(list).map((w) => w.issue ?? w.values![0]!.value),
    [0, 'noHistory', 12, 'noHistory'],
  );
  assert.ok(show(list, false).every((w) => w.issue === 'restricted'));
  cards.data.recordBill('speech', {
    ...plan,
    checkedAt: now - 7 * 86_400_000,
    payable: 5,
  });
  cards.data.recordBill('speech', {
    ...plan,
    checkedAt: now - 7 * 86_400_000 + 4 * 3600_000,
    payable: 7,
  });
  assert.equal(show(list)[1]!.values![0]!.value, 9);
  const total = { ...list[0], plus: [list[2]!.query] };
  assert.throws(() => show([total]), /incompatible_card_units/);
  total.plus[0] = {
    ...total.plus[0]!,
    exchange: { rate: 7, source: 'test fixture', currency: 'CNY' },
  } as (typeof total.plus)[number];
  assert.equal(show([total])[0]!.values![0]!.value, 84);
  for (let i = 0; i < 40; i++) cards.data.record({ ...speech, at: now + i });
  assert.equal(cards.data.recent(cards.data.external(speech, true), true).length, 32);
  assert.equal(cards.data.recent(cards.data.external(speech, false), false).length, 0);
});

test('validates nested cards and rejects embedded scripts or invalid layout before writing', () => {
  specification.examples.forEach(cardSpec);
  assert.throws(() => cardSpec(example('x', { type: 'grid', columns: 9, children: [] })));
  assert.throws(() => cardSpec(example('x', { type: 'script', label: 'run' })));
  assert.throws(() => cardSpec(example('x', { ...metric('host', 'cpu'), command: 'run' })));
  assert.throws(() => cardSpec(example('x', { type: 'text', label: 'text', style: 'css' })));
});

test('matches combined grouped queries by ID even when project names collide', () => {
  const source = {
    id: '$projects',
    name: 'Projects',
    kind: 'projects',
    status: 'ok' as const,
    fields: { project: '', bots: '', workers: '', name: '' },
    rows: [
      { project: 'a', name: 'Study', bots: 1, workers: 4 },
      { project: 'b', name: 'Study', bots: 2, workers: 8 },
    ],
  };
  const q = { source: source.id, groupBy: 'project' };
  const spec = cardSpec(
    example('Work', {
      type: 'bars',
      query: { ...q, field: 'bots' },
      plus: [{ ...q, field: 'workers' }],
      threshold: { at: 9, tone: 'warn' },
    }),
  );
  const bar = evaluate(
    spec,
    () => source,
    () => [],
  ).layouts.standard![0]!;
  assert.deepEqual(
    bar.values?.map((row) => row.value),
    [5, 10],
  );
  assert.equal(bar.tone, 'warn');
});

test('malformed or incompatible stored layouts fall back locally and stay recoverable', (t) => {
  const { app, store } = team(t);
  const cards = app.monitors.cards;
  cards.importCard(added(example('healthy', metric('host', 'cpu'))), { id: 'healthy' });
  const insert = store.db.prepare('INSERT INTO monitor_cards VALUES(?,1,1,?)');
  insert.run('broken', '{');
  insert.run('future', JSON.stringify({ ...added({ format: 2 }), missing: [] }));
  const projections = app.monitors.page(administrator).cards!;
  assert.equal(projections.filter((c) => c.hash === 'invalid').length, 2);
  assert.equal(projections.find((c) => c.name === 'healthy')!.layouts.standard![0]!.type, 'metric');
  assert.equal(
    store.db.prepare("SELECT definition FROM monitor_cards WHERE id='broken'").get()!.definition,
    '{',
  );
});
