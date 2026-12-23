import assert from 'node:assert/strict';
import test from 'node:test';
import { activeRule, localTime, subscriptionParams, splitTags, invalidTags } from '../src/boardRules.ts';
import type { Rule } from '../src/api.ts';

const row: Rule = {
  id: 'rule1',
  memberId: 'atlas',
  projectId: 'study',
  owner: 'agent',
  mode: 'always',
  wake: false,
  types: [],
  priority: 'high',
  role: 'assist',
  tags: ['Storage'],
  needs: ['help'],
  importance: 'critical',
  urgency: 'soon',
  condition: 'blocked',
  taskIds: ['t1', 't2'],
  endOn: 'any',
  eventId: 'alert1',
  until: 'Progress resumes',
  expiresAt: 3600000,
};

test('subscription writes preserve user choices but never copy rule state or permissions', () => {
  const update = subscriptionParams(
    { ...row, claimed: 'old', active: false, legacy: true },
    'atlas-session',
    'study',
  );
  assert.ok('ruleId' in update);
  assert.equal(update.ruleId, 'rule1');
  assert.equal(Object.hasOwn(update, 'create'), false);
  assert.equal(update.wake, false);
  assert.equal(update.endOn, 'any');
  assert.equal(update.eventId, 'alert1');
  assert.equal(update.priority, 'high');
  assert.deepEqual(update.tags, ['Storage']);
  for (const field of ['claimed', 'active', 'owner', 'legacy', 'memberId', 'id'])
    assert.equal(Object.hasOwn(update, field), false);
  const insert = subscriptionParams(
    { author: '', tags: [], types: [], endOn: 'any', eventId: '' },
    'atlas-session',
    'study',
  );
  assert.deepEqual(JSON.parse(JSON.stringify(insert)), {
    kind: 'subscribe',
    sessionId: 'atlas-session',
    projectId: 'study',
    create: true,
    mode: 'always',
    types: [],
    wake: true,
  });
});

test('expired, closed, matched or server-ended rules belong to history', () => {
  assert.equal(activeRule(row, 3599999), true);
  assert.equal(activeRule(row, 3600000), false);
  assert.equal(activeRule({ ...row, mode: 'off' }, 1), false);
  assert.equal(activeRule({ ...row, mode: 'once', claimed: 'handled' }, 1), false);
  assert.equal(activeRule({ ...row, active: false }, 1), false);
  const dt = new Date(2026, 10, 1, 15, 42);
  assert.equal(localTime(dt.getTime()), '2026-11-01T15:42');
  assert.equal(localTime(), '');
});

test('tag picker normalizes compatibility characters and casing without changing display names', () => {
  assert.deepEqual(splitTags('＃GPU, gpu， Disk    space、#磁盘\n＃磁盘'), ['GPU', 'Disk space', '磁盘']);
  assert.equal(invalidTags(['a'.repeat(96)]), false);
  assert.equal(invalidTags(['a'.repeat(97)]), true);
  assert.equal(invalidTags(Array.from({ length: 33 }, (_, i) => String(i))), true);
});
