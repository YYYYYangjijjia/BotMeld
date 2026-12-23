import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { team } from './team.ts';
import { connected, request } from './connected.ts';
import { until } from './util.ts';
import { effectiveServices, parseServices, Protection } from '../src/protected-services.ts';
import { inspectOperation } from '../src/service-host.ts';

const example = JSON.parse(
  readFileSync(new URL('../examples/protected-services.example.json', import.meta.url), 'utf8'),
);
const who = { actor: 'Example', session: 'bot', binding: 'thread' };
const command = 'systemctl reload example-web';
function install(r: Protection) {
  const proposalId = r.propose(who, { services: example.services, summary: 'test', version: 0 });
  return r.decide({ proposalId, version: 0, approve: true }, 'server');
}
test('global protected service snapshots, explicit diff and manager-only HTTP writes, no implicit sample', async (t) => {
  const { app, admin, pair, cmd, script, server } = await connected(t, Date.now, [], undefined, {
    harness: { network: true },
  });
  t.after(() => server.close());
  const peer = await pair('ios');
  const manager = await pair('windows', true);
  const r = app.protection;
  const url = '/protected-services';
  type View = ReturnType<Protection['view']>;
  assert.equal(r.read().version, 0);
  cmd('alice', 'bot', { name: 'Example' });
  const raw = await script('alice', 'protected_services_propose', {
    version: 0,
    summary: 'Example',
    services: example.services,
  });
  assert.match(raw, /pending/);
  const draft = (await request<View>(admin, url)).pending[0]!;
  assert.equal(draft.changes.length, 2);
  assert.equal((await request<View>(peer.c, url)).pending.length, 0);
  const decision = { proposalId: draft.id, approve: true, version: 0 };
  await assert.rejects(request(peer.c, url, decision), /device_admin_required/);
  assert.equal(r.read().services.length, 0);
  await request(manager.c, url, decision);
  await assert.rejects(request(admin, url, decision), /stale_settings/);
  const loaded = await request<View>(peer.c, url);
  assert.deepEqual(loaded.services, parseServices(example.services));
  assert.equal(loaded.version, example.version);
  const change = { version: 1, toggles: [{ id: 'example-storage', enabled: false }] };
  await request(admin, url, change);
  await assert.rejects(request(manager.c, url, change), /stale_settings/);
  const current = r.read();
  assert.equal(current.services[1]?.enabled, false);
  assert.equal(effectiveServices(current.services).length, 2);
  assert.equal(inspectOperation(r, { command: 'systemctl --user stop example-storage' }).kind, 'service');
  const restore = r.propose(who, { version: 2, restoreVersion: 1, summary: 'Restore' });
  assert.equal(r.read().version, 2);
  assert.equal(r.decide({ version: 2, proposalId: restore, approve: true }, 'server').version, 3);
  assert.deepEqual(new Protection(app.store).read().services, loaded.services);
});
test('corruption and tampering never turn off protection; resources cannot carry secrets or arbitrary fields', (t) => {
  const { app, store } = team(t);
  const r = app.protection;
  assert.deepEqual(parseServices([{ id: 'example', name: 'Example', units: ['example.service'] }])[0]?.enabled, true);
  for (const bad of [
    { token: 'secret' },
    { description: 'Bearer key' },
    { configPaths: ['../config'] },
    { dependsOn: ['missing'] },
    { instructions: 'https://example.invalid' },
  ]) {
    assert.throws(() => parseServices([{ ...example.services[0], dependsOn: [], ...bad }]), /protection_invalid/);
  }
  const id = r.propose(who, { services: example.services, summary: 'Review', version: 0 });
  store.db.prepare("UPDATE protection_requests SET data=json_set(data,'$.services[0].enabled',0)").run();
  assert.throws(() => r.decide({ version: 0, proposalId: id, approve: true }, 'server'), /protection_invalid/);
  assert.deepEqual(r.read().services, []);
  store.db.prepare("UPDATE protection_versions SET data='{}'").run();
  assert.throws(() => r.read(), /protection_invalid/);
  assert.throws(() => new Protection(store).read(), /protection_invalid/);
});
test('ahead-of-time authorization remains a single scoped decision, not a command runner', (t) => {
  let clock = 0;
  const { app, root } = team(t, { clock: () => clock });
  const r = app.protection;
  install(r);
  const file = join(root, 'sample.py');
  writeFileSync(file, 'import os\nos.system("systemctl reload example-web")');
  const operation = { command: 'python3 sample.py', cwd: root };
  const target = inspectOperation(r, operation);
  assert.equal(target.kind, 'service');
  symlinkSync('/etc/example-web', join(root, 'link'));
  assert.equal(inspectOperation(r, { cwd: root, command: 'touch ./link/active.conf' }).kind, 'service');
  const propose = () => r.propose(who, { ...operation, version: 1, summary: 'Review' }, target.target);
  const status = () => r.operation('bot', 'thread', operation.command, root, target.target)?.status;
  const decide = (proposalId: string, approve: boolean) => r.decide({ version: 1, proposalId, approve }, 'server');
  const id = propose();
  assert.equal(propose(), id);
  assert.equal(status(), 'pending');
  decide(id, false);
  assert.equal(status(), 'denied');
  const revoke = propose();
  decide(revoke, true);
  assert.equal(r.info()?.pending, 0);
  assert.equal(status(), 'approved');
  decide(revoke, false);
  assert.equal(status(), 'revoked');
  const approved = propose();
  decide(approved, true);
  assert.equal(r.operation('bot', 'other', operation.command, root, target.target), undefined);
  writeFileSync(file, 'print(1)');
  assert.equal(
    r.operation('bot', 'thread', operation.command, root, inspectOperation(r, operation).target)?.status,
    'expired',
  );
  app.store.transaction(() => r.consume(approved, 'bot'));
  assert.throws(() => app.store.transaction(() => r.consume(approved, 'bot')), /stale_settings/);
  const expired = propose();
  clock += 1800001;
  decide(expired, true);
  assert.equal(status(), 'expired');
});
test('a full-access Bot handles unresolved commands directly, protected services still require a person', async t => {
  const { app, cmd, chat, replies, l } = team(t, { harness: { network: true } });
  cmd('alice', 'bot', { name: 'Example' });
  install(app.protection);
  const h = app.harness!;
  const memberId = l.actor('alice')!.id;
  h.save({memberId, version: h.read({memberId}).accountAccess!.version, accountAccess: true}, 'server');
  await chat('alice', 'uncertain-gate');
  await until(() => !l.state('alice')?.active && replies('alice').at(-1)?.text === 'gate accept');
  assert.equal(app.decisions.records.unresolved().length, 0);
  await chat('alice', 'service-gate');
  await until(() => app.decisions.records.unresolved().length === 1);
  const req = app.decisions.records.unresolved()[0]!.request;
  assert.ok(req.kind === 'approval' && req.humanOnly);
  assert.match(req.detail, /Example Web/);
});

test('only a current exact management instruction or an unambiguous yes matches a protected request', async (t) => {
  const { app, cmd, chat, replies, l } = team(t, { harness: { network: true } });
  cmd('alice', 'bot', { name: 'Example' });
  install(app.protection);
  async function send(input: string, expected: string) {
    const count = replies('alice').length;
    await app.store.fromDevice('server', () => chat('alice', input));
    await until(() => !l.state('alice')?.active && replies('alice').length > count);
    assert.equal(replies('alice').at(-1)?.text, expected);
  }
  await send('授权执行 ' + command, 'gate accept');
  await send('ask-service', '是否执行 systemctl reload example-web？');
  await send('可以', 'gate accept');
  await chat('alice', 'service-gate');
  await until(() => app.decisions.records.unresolved().length === 1);
  const req = app.decisions.records.unresolved()[0]!.request;
  assert.ok(req.kind === 'approval' && req.humanOnly);
  assert.match(req.detail, /Example Web/);
  assert.equal(app.decisions.automatic().length, 0);
});
test('pending proposal does not block other work, manual acceptance is consumed exactly once', async (t) => {
  const { app, cmd, script, chat, replies, l } = team(t, { harness: { network: true } });
  cmd('alice', 'bot', { name: 'Example' });
  install(app.protection);
  const cwd = app.work.files.workspace(l.actor('alice')!.scope);
  const text = await script('alice', 'operation_propose', { command, cwd, summary: 'Reload', version: 1 });
  assert.match(text, /pending/);
  await chat('alice', 'other work');
  await until(() => !l.state('alice')?.active && replies('alice').length >= 2);
  const id = app.protection.view(true).pending[0]!.id;
  app.protection.decide({ version: 1, proposalId: id, approve: true }, 'server');
  await chat('alice', 'service-gate');
  await until(() => replies('alice').at(-1)?.text === 'gate accept');
  assert.equal(app.protection.view(true).pending.length, 0);
  await chat('alice', 'service-gate');
  await until(() => replies('alice').at(-1)?.text === 'gate decline');
});
