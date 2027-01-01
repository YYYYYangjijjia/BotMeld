import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Fault, digest } from '../src/common.ts';
import { instrument, diagnostics, observe, snapshot } from '../src/observations.ts';
import { localTool } from '../src/work/tools.ts';
import type { State } from '../src/store.ts';

test('an anonymous turn distinguishes missing registrations, unobserved tips, corrected calls and reads', async (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec('CREATE TABLE capability_activity(session TEXT,turn TEXT,at INTEGER,kind TEXT,items TEXT) STRICT');
  const state: State = {
    id: 'privateSession',
    role: 'bot',
    paused: false,
    archived: false,
    queue: [],
    active: { turnId: 'privateTurn', questions: [], phase: 'running' },
  };
  const secret = 'privateTextSentinel';
  const tool = localTool('memory_write', 'test', { secret: {} }, [], (a) => {
    if (!a.secret) throw new Fault('missing_field', 400);
    return { status: 'saved', text: secret };
  });
  const inv = snapshot(
    new Set([tool.name]),
    [tool.name, 'skill_read'].map((n) => digest(n).slice(0, 20)),
    performance.now(),
  );
  observe(db, state, 'privateTurn', 'input', 'discovery', 'suggested', 0, undefined, inv);
  instrument(db, state, [tool], () => 'input');
  const signal = new AbortController().signal;
  await assert.rejects(tool.run({}, signal), /missing_field/);
  assert.ok((await tool.run({ secret }, signal)).includes(secret));
  const report = diagnostics(db);
  assert.equal(report[1]?.first, 'parameters');
  assert.equal(report[1]?.last, 'saved');
  assert.equal(report[1]?.count, 2);
  assert.match(JSON.stringify(report[0]), /unregistered.*skill_read/);
  assert.deepEqual(Reflect.get(report[0]!, 'withoutObservedCall'), [digest('skill_read').slice(0, 20)]);
  assert.doesNotMatch(JSON.stringify(db.prepare('SELECT * FROM capability_activity').all()), /private/);
  for (let i = 0; i < 2010; i++) observe(db, state, 'privateTurn', 'input', 'memory_read', 'read');
  assert.equal(db.prepare('SELECT count(*) n FROM capability_activity').get()?.n, 2000);
});
