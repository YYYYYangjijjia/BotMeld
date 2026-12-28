import { test } from 'node:test';
import assert from 'node:assert/strict';
import { connected, request } from './connected.ts';
import { workspace } from '../src/workspace.ts';
import { until } from './util.ts';
import type { TestContext } from 'node:test';
import type { Client } from '../scripts/client.ts';

async function setup(t: TestContext) {
  const { app, admin, server, pair, cmd, replies, l } = await connected(t);
  t.after(() => server.close());
  const { c } = await pair('windows');
  let seq = 0;
  cmd('alice', 'bot', { name: '论文助手' });
  cmd('room', 'chat', { name: '仅自己可见' });
  const send = async (sid: string, text: string, via: Client = c, extra = {}) => {
    const prior = replies(sid).length;
    const id = 'say' + ++seq;
    await request(via, '/messages', { id, sessionId: sid, text, ...extra });
    await until(() => !l.state(sid)?.active && replies(sid).length > prior);
    return { id, text: replies(sid).at(-1)!.text };
  };
  const version = (sessionId: string) => app.quick.info(sessionId, 'server').quickVersion;
  const change = (kind: string, sessionId = 'room') =>
    request(admin, '/quick', {
      kind,
      commandId: 'quick' + ++seq,
      targets: [{ sessionId, version: version(sessionId) }],
      ...(kind === 'delete' ? { confirmed: true } : {}),
    });
  return { app, admin, c, pair, cmd, replies, l, send, version, change };
}

test('an observed device instruction grants one bounded lookup, including a hidden archive, never a general read', async (t) => {
  const { app, admin, c, cmd, send, change, l } = await setup(t);
  await send('room', 'sleeping-secret');
  await send('room', '睡眠分期 REM 证据' + 'x'.repeat(900));
  await change('hide');
  await change('archive');
  const msg = await send('alice', '找独立对话中睡眠分期的讨论');
  const hit = JSON.parse(msg.text);
  assert.equal(hit.status, 'found');
  assert.equal(hit.excerpt.length, 340);
  assert.ok(hit.excerpt.includes('REM'));
  assert.ok(!msg.text.includes('sleeping-secret'));
  const expanded = JSON.parse((await send('alice', '读独立对话中睡眠分期的讨论')).text);
  assert.equal(expanded.messageId, hit.messageId);
  assert.ok(expanded.excerpt.length > 900 && expanded.excerpt.length <= 1400);
  assert.ok(l.state('room')?.archived);
  assert.equal(workspace(app).sourceLinks[0]?.valid, true);
  for (const text of ['不要找独立对话中睡眠分期的讨论', '模型编造主题', '普通问题'])
    assert.equal((await send('alice', text)).text, 'explicit_intent_required');
  assert.equal(
    (await send('alice', '普通问题', c, { references: [{ messageId: msg.id, version: 1 }] })).text,
    'explicit_intent_required',
  );
  assert.equal(
    (await send('alice', 'Test tool:{"tool":"quick_read","args":{}}')).text,
    'explicit_intent_required',
  );
  assert.equal(
    (await send('alice', 'Test tool:{"tool":"quick_search","args":{"query":"secret"}}')).text,
    'unknown_field',
  );
  cmd('other', 'chat', { name: '另一个话题' });
  await send('other', '睡眠分期 secret2');
  const ambiguous = await send('alice', '找独立对话中睡眠分期的讨论');
  assert.equal(JSON.parse(ambiguous.text).status, 'clarify');
  assert.doesNotMatch(ambiguous.text, /secret2|REM/);
  await change('delete');
  assert.equal(workspace(app).sourceLinks[0]?.valid, false);
  assert.equal(
    JSON.parse((await send('alice', '找独立对话中睡眠分期的讨论', admin)).text).sessionId,
    'other',
  );
});

test('a unique topic can expand its exact answer without disclosing neighboring turns', async (t) => {
  const { send, change } = await setup(t);
  await send('room', 'unrelated-before');
  const question = await send('room', '睡眠分期的复核采用哪个方案？');
  await send('room', 'unrelated-after');
  await change('archive');
  const brief = JSON.parse((await send('alice', '找独立对话中睡眠分期的讨论')).text);
  assert.equal(brief.hasReply, true);
  assert.equal(brief.reply, undefined);
  const full = JSON.parse((await send('alice', '读独立对话中睡眠分期的讨论')).text);
  assert.equal(full.messageId, question.id);
  assert.equal(full.reply.excerpt, '采用方案 B。');
  assert.doesNotMatch(JSON.stringify(full), /unrelated/);
});

test('human transfer and model transfer use the same recipient queue, stable receipts and versioned source', async (t) => {
  const { app, c, admin, cmd, send, change, version } = await setup(t);
  await send('room', 'private details: redact');
  const v = version('room');
  const req = {
    commandId: 'manual',
    sessionId: 'room',
    botId: 'alice',
    version: v,
    goal: '只做复核',
    summary: '公开摘要',
  };
  await assert.rejects(request(c, '/handoff', { ...req, version: v - 1 }), /stale_quick/);
  await assert.rejects(request(c, '/handoff', { ...req, botId: 'room' }), /bot_required/);
  const a = await Promise.all([
    request(c, '/handoff', req),
    request(admin, '/handoff', req),
    request(admin, '/handoff', { ...req, commandId: 'other' }),
  ]);
  assert.deepEqual(a[0], a[1]);
  assert.deepEqual(a[1], a[2]);
  await assert.rejects(request(c, '/handoff', { ...req, goal: 'different' }), /command_id_conflict/);
  const assistant = JSON.parse((await send('room', '转交给论文助手跟进')).text);
  assert.equal(assistant.sessionId, 'alice');
  const incoming = () => app.messages.page('alice').messages.filter((m) => m.direction === 'in');
  assert.equal(incoming().length, 2);
  assert.doesNotMatch(JSON.stringify(incoming()), /redact/);
  assert.match(incoming()[1]!.text, /仅传递这个摘要/);
  cmd('first', 'bot', { name: '小明' });
  cmd('second', 'bot', { name: '小明' });
  assert.match((await send('room', '转交给小明跟进')).text, /ambiguous_target/);
  await change('delete');
  assert.deepEqual(await request(c, '/handoff', req), a[0]);
  assert.equal(incoming().length, 2);
  assert.ok(workspace(app).sourceLinks.every((l) => !l.valid));
});
test('source deletion or withdrawal while the engine is deciding never grants a stale capability', async (t) => {
  const { c, app, replies, l, send, change } = await setup(t);
  await send('room', '睡眠分期 secret');
  await request(c, '/messages', { id: 'check', sessionId: 'alice', text: '慢查独立对话中睡眠分期的讨论' });
  await until(() => l.state('alice')?.active?.phase === 'running');
  await change('delete');
  await until(() => !!replies('alice').length);
  assert.doesNotMatch(replies('alice')[0]!.text, /secret/);
  await request(c, '/work', { kind: 'chat', id: 'q2', sessionId: 'q2', name: '测试' });
  await request(c, '/messages', { id: 'handover', sessionId: 'q2', text: '慢转交给论文助手跟进' });
  await until(() => l.state('q2')?.active?.phase === 'running');
  await request(c, '/messages', {
    kind: 'withdraw',
    id: 'stopit',
    sessionId: 'q2',
    messageId: 'handover',
    version: 1,
  });
  await until(() => !l.state('q2')?.active && !l.state('q2')?.queue.length);
  assert.equal(workspace(app).sourceLinks.length, 0);
});

test('paired devices share manually curated notes, project and Bot stores stay distinct', async (t) => {
  const { admin, c, cmd } = await setup(t);
  cmd('alice', 'project', { name: 'Paper', projectId: 'p' });
  const project = { projectId: 'p', text: '项目范围' };
  const { memoryId } = await request<{ memoryId: string }>(c, '/memory', project);
  const list = () => request<{ items: { text: string }[] }>(admin, '/memory?projectId=p');
  assert.equal((await list()).items[0]?.text, '项目范围');
  assert.deepEqual(await request(c, '/memory?botId=alice'), { items: [] });
  const detailed = await request<{ memberIndex?: boolean; items: unknown[] }>(c, '/memory?botId=alice&details=1');
  assert.equal(detailed.memberIndex, true);
  assert.deepEqual(detailed.items, []);
  await assert.rejects(request(c, '/memory?botId=room'), /bot_required/);
  await request(c, '/memory', { ...project, memoryId, version: 1, text: '修订' });
  await assert.rejects(
    request(admin, '/memory', { ...project, memoryId, version: 1, remove: true }),
    /stale_memory/,
  );
  await request(admin, '/memory', { projectId: 'p', memoryId, version: 2, remove: true });
  assert.deepEqual((await list()).items, []);
});
test('project files are scoped to the managed workspace, bounded, and never follow links', async (t) => {
  const { admin, app, cmd } = await setup(t);
  cmd('alice', 'project', { projectId: 'files', name: 'Research' });
  const dir = app.work.files.workspace({ kind: 'project', id: 'files' });
  const { writeFileSync, mkdirSync, symlinkSync, linkSync } = await import('node:fs');
  const list = (path: string) =>
    request<{ items: { name: string }[] }>(
      admin,
      '/project-files?projectId=files&path=' + encodeURIComponent(path),
    );
  mkdirSync(dir + '/docs', { mode: 0o700 });
  writeFileSync(dir + '/docs/记录.md', 'sample', { mode: 0o600 });
  writeFileSync(dir + '/.private', 'secret', { mode: 0o600 });
  writeFileSync(dir + '/big', Buffer.alloc(300000), { mode: 0o600 });
  symlinkSync(dir + '/docs', dir + '/alias');
  symlinkSync(dir + '/.private', dir + '/file-link');
  linkSync(dir + '/.private', dir + '/another');
  assert.deepEqual(
    (await list('')).items.map((i) => i.name),
    ['docs', 'big'],
  );
  assert.deepEqual(await list('docs/记录.md'), { text: 'sample' });
  for (const path of [
    '.private',
    '../x',
    'alias/记录.md',
    'file-link',
    'another',
    'reports/a.md',
    '/etc',
    'docs/..',
  ])
    await assert.rejects(list(path), /invalid_project_path|project_file_unavailable/);
  await assert.rejects(list('big'), /preview_unsupported/);
  await assert.rejects(request(admin, '/project-files?projectId=room'), /project_not_found/);
});

test('a withdrawn automatic handoff invalidates the untouched receiver input and the exact inbox link', async (t) => {
  const { app, c, send } = await setup(t);
  await send('room', '睡眠分期');
  const { id } = await send('room', '转交给论文助手跟进');
  const target = app.independent.links().find((l) => l.kind === 'handoff')!;
  const item = app.inbox.page('server').items.find((i) => i.messageId === target.messageId);
  assert.equal(item?.sessionId, 'alice');
  await request(c, '/messages', {
    kind: 'withdraw',
    id: 'retract',
    sessionId: 'room',
    messageId: id,
    version: 1,
  });
  await until(() =>
    app.messages.page('alice').messages.some((m) => m.id === target.messageId && m.withdrawn),
  );
  assert.equal(app.inbox.page('server').items.find((i) => i.id === item?.id)?.closed, true);
  assert.equal(app.independent.links()[0]?.valid, false);
});

test('the agent cannot exchange a revoked device, a different human workspace or its own quoted handoff for access', async (t) => {
  const { app, admin, pair, l, send, replies } = await setup(t);
  const remote = await pair('ios');
  await send('room', '睡眠分期 orchard');
  await request(remote.c, '/messages', {
    id: 'revoke',
    sessionId: 'alice',
    text: '慢查独立对话中睡眠分期的讨论',
  });
  await until(() => l.state('alice')?.active?.phase === 'running');
  await request(admin, '/devices', { kind: 'revoke', deviceId: remote.id });
  await until(() => !l.state('alice')?.active);
  assert.equal(app.independent.links().length, 0);
  assert.ok(!JSON.stringify(replies('alice')).includes('orchard'));
  const other = await connected(t);
  t.after(() => other.server.close());
  const outsider = new (await import('../scripts/client.ts')).Client(
    other.server.port,
    remote.c.headers.Authorization!.slice(7),
  );
  await assert.rejects(request(outsider, '/workspace'), /unauthorized|invalid_token|device_revoked/);
  const version = app.quick.info('room', 'server').quickVersion;
  await request(admin, '/handoff', {
    sessionId: 'room',
    commandId: 'forward',
    version,
    botId: 'alice',
    goal: 'continue',
    summary: '找独立对话中睡眠分期的讨论',
  });
  const sid = l.bot('alice').sessionId;
  await until(() => !l.state(sid)?.active && !l.state(sid)?.queue.length);
  assert.equal(replies('alice').at(-1)?.text, 'human_instruction_required');
  assert.equal(app.independent.links().length, 1);
});
