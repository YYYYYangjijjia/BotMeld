import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { Store } from '../src/store.ts';
import { Ledger } from '../src/work/ledger.ts';
import { Tags } from '../src/work/tags.ts';

function setup(t: TestContext) {
  const store = new Store(':memory:', 'tag-test');
  t.after(() => store.close());
  const ledger = new Ledger(store, () => undefined);
  let now = 100;
  const tags = new Tags(ledger, () => ++now);
  const post = (names: string[], project = 'p') => {
    const attrs = tags.parse(project, { tags: names }, false);
    tags.record(project, attrs);
    return attrs;
  };
  const command = (action: string, name: string, target?: string) =>
    store.transaction(() => tags.command('p', { action, name, target }));
  return { ledger, tags, post, command };
}

test('ordinary posts need no attributes and only confirmed decisions get the decision category', (t) => {
  const { tags } = setup(t);
  assert.equal(tags.parse('p', undefined, false), undefined);
  assert.equal(tags.parse('p', { needs: [], tags: [] }, false), undefined);
  assert.deepEqual(tags.parse('p', undefined, true), { category: 'decision' });
  assert.throws(() => tags.parse('p', { category: 'decision' }, false), /decision_confirmation_required/);
  const attrs = {
    category: 'exception',
    importance: 'critical',
    urgency: 'soon',
    needs: ['help', 'decide'],
    condition: 'blocked',
    taskId: 't-3',
    tags: ['GPU', 'C#', '磁盘 空间'],
  };
  assert.deepEqual(
    tags.parse(
      'p',
      {
        ...attrs,
        needs: ['help', 'help', 'decide'],
        tags: [' ＃ＧＰＵ ', 'gpu', 'C#', '#磁盘　 空间'],
      },
      false,
    ),
    attrs,
  );
  assert.deepEqual(tags.list('p'), []);
  for (const raw of [{ tags: ['#'] }, { needs: ['unlisted'] }, { urgency: 'high' }, { taskId: '../t' }])
    assert.throws(() => tags.parse('p', raw, false));
});

test('tag registry preserves project spelling, usage, descriptions and archived subscriptions', (t) => {
  const { tags, post, command } = setup(t);
  post(['GPU', '#gPu', 'GPU调度']);
  post(['gpu'], 'other');
  assert.deepEqual(post(['＃ＧＰＵ']), { tags: ['GPU'] });
  assert.deepEqual(tags.list('p', '#GPU'), [
    { name: 'GPU', count: 2, lastAt: 103 },
    { name: 'GPU调度', count: 1, lastAt: 101 },
  ]);
  tags.command('p', { action: 'describe', name: 'gpu', description: '实验节点' });
  assert.equal(tags.list('p', '节点')[0]?.name, 'GPU');
  command('archive', 'GPU');
  assert.deepEqual(
    tags.list('p').map((t) => t.name),
    ['GPU调度', 'GPU'],
  );
  assert.deepEqual(tags.canonical('p', ['#gpu']), ['gpu']);
  assert.equal(command('restore', 'gpu').archived, undefined);
  assert.deepEqual(tags.list('other'), [{ name: 'gpu', count: 1, lastAt: 102 }]);
});

test('rename and merge redirect historical filters in one step, even across restarts and renames back', (t) => {
  const { ledger, tags, post, command } = setup(t);
  const original = post(['GPU']);
  post(['卡']);
  post(['卡']);
  command('rename', '#GPU', '显卡');
  command('rename', '卡', '计算资源');
  assert.throws(() => command('rename', '显卡', '计算资源'), /tag_already_exists/);
  command('merge', '显卡', '卡');
  assert.equal(command('merge', 'GPU', '计算资源').count, 3);
  command('rename', '计算资源', 'GPU');
  const restored = new Tags(ledger, () => 105);
  assert.deepEqual(restored.canonical('p', ['卡', '显卡', '#计算资源']), ['gpu']);
  assert.equal(restored.list('p', '显卡')[0]?.name, 'GPU');
  assert.deepEqual(post(['显卡', '卡', '计算资源']), original);
  assert.equal(tags.list('p').length, 1);
  assert.equal(tags.list('p')[0]?.count, 4);
  assert.deepEqual(tags.canonical('other', ['显卡', '卡']), ['显卡', '卡']);
  assert.throws(
    () =>
      ledger.store.transaction(() => {
        command('rename', '卡', 'other');
        throw new Error('retry');
      }),
    /retry/,
  );
  assert.deepEqual(tags.canonical('p', ['显卡']), ['gpu']);
});
