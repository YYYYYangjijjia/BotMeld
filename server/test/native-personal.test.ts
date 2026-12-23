import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClaudeProvider } from '../src/native/claude.ts';
import { createAntigravityProvider } from '../src/native/agy.ts';
import type { NativeExecution, NativeTurn } from '../src/native/provider.ts';

function isolated(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'botmeld-personal-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const cwd = join(home, 'sample_project'),
    id = randomUUID();
  const sessions = join(home, '.claude', 'sessions');
  const scope = join(home, '.config', 'antigravity', 'credential-user-scope');
  const db = join(home, '.gemini', 'antigravity-cli', 'conversations');
  const history = join(home, '.claude', 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'));
  for (const dir of [cwd, sessions, history, db, join(home, '.config', 'antigravity')])
    mkdirSync(dir, { recursive: true });
  const file = join(history, id + '.jsonl');
  const eventFile = join(home, 'events');
  const events = (): unknown[] =>
    existsSync(eventFile)
      ? readFileSync(eventFile, 'utf8')
          .trim()
          .split('\n')
          .map((s) => JSON.parse(s))
      : [];
  const mode = (mode: string, account = 'personal') =>
    writeFileSync(join(home, 'fixture.json'), JSON.stringify({ id, mode, account }));
  const bin = join(home, 'cli');
  copyFileSync(new URL('./fixtures/personal-cli.mjs', import.meta.url), bin);
  chmodSync(bin, 0o700);
  writeFileSync(scope, 'scope');
  writeFileSync(join(db, id + '.db'), 'test');
  mode('ok');
  const seed = (where = cwd) => {
    const records: object[] = [
      { type: 'session-owner', accountUuid: 'current', organizationUuid: 'org', sessionId: id },
    ];
    for (let i = 0; i < 56; i++) {
      const role = i % 2 ? 'assistant' : 'user';
      const content =
        i % 2
          ? [
              { type: 'thinking', thinking: 'private' },
              { type: 'text', text: 'Visible ' + i },
            ]
          : 'Question ' + i;
      const padding = i === 55 ? 'x'.repeat(4096) : undefined;
      records.push({
        sessionId: id,
        uuid: randomUUID(),
        message: { role, model: 'native', content },
        padding,
        type: role,
        cwd: where,
        permissionMode: 'default',
      });
    }
    writeFileSync(file, records.map((r) => JSON.stringify(r)).join('\n') + '\n');
  };
  seed();
  const claude = createClaudeProvider({ home, bin }),
    agy = createAntigravityProvider({ home, bin });
  async function execution() {
    const thread = (await claude.scan(cwd))[0]!;
    const input: NativeExecution = {
      thread,
      text: '  Test\n\nNext line  ',
      commit() {},
      started() {},
      output() {},
    };
    return input;
  }
  return { home, cwd, id, db, events, mode, seed, scope, file, sessions, claude, agy, execution };
}

test('Claude discovery verifies exact cwd, hides private records and pages by stable native message ID', async (t) => {
  const h = isolated(t);
  const { thread } = await h.execution();
  assert.equal(thread.state, 'idle');
  assert.equal(thread.features.send, true);
  assert.equal(thread.features.takeover, false);
  assert.equal(thread.features.pause, false);
  const page = await h.claude.read(thread);
  assert.equal(page.messages.length, 50);
  assert.ok(page.more);
  assert.equal(page.messages.at(-1)?.text, 'Visible 55');
  const prior = await h.claude.read(thread, page.messages[0]!.id);
  assert.equal(prior.messages.length, 6);
  assert.equal(prior.more, false);
  assert.ok(!JSON.stringify(page).includes('private'));
  assert.deepEqual(h.events(), []);
  await assert.rejects(h.claude.read(thread, 'unknown'), { code: 'native_changed' });
  h.mode('ok', 'other');
  await assert.rejects(h.claude.read(thread), { code: 'native_changed' });
  h.mode('ok');
  h.seed(h.cwd.replace('_', '-')); // same native slug
  assert.deepEqual(await h.claude.scan(h.cwd), []);
  await assert.rejects(h.claude.read(thread), { code: 'native_unverified' });
  unlinkSync(h.file);
  symlinkSync(h.scope, h.file);
  await assert.rejects(h.claude.read(thread), { code: 'native_not_found' });
});

test('Claude refuses a changed checkout and stale metadata without appending an input', async (t) => {
  const h = isolated(t);
  const input = await h.execution();
  h.seed();
  await assert.rejects(h.claude.run!(input), { code: 'native_changed' });
  const selected = await h.execution();
  writeFileSync(join(h.cwd, '.git'), 'gitdir: another');
  await assert.rejects(h.claude.read(selected.thread), { code: 'native_changed' });
  assert.deepEqual(h.events(), []);
});

test('Claude CLI verifies its registration and model before committing one exact multiline input, never injecting tools', async (t) => {
  const h = isolated(t);
  const input = await h.execution();
  let commits = 0,
    output = '';
  let turn: NativeTurn | undefined;
  const result = await h.claude.run!({
    ...input,
    commit() {
      commits++;
    },
    started(x) {
      turn = x;
    },
    output(e) {
      if (e.kind === 'delta') output += e.text;
    },
  });
  assert.equal(result.status, 'completed');
  assert.equal(commits, 1);
  assert.equal(output, 'Yes!');
  assert.deepEqual(h.events(), ['initialize', 'get_context_usage', { role: 'user', content: input.text }]);
  await assert.rejects(turn!.interrupt!(), { code: 'native_changed' });
  await assert.rejects(
    h.claude.run!({
      ...(await h.execution()),
      commit() {
        throw new Error('revoked');
      },
    }),
    /revoked/,
  );
  assert.equal(h.events().filter((x) => typeof x === 'object').length, 1);
});

test('Claude refuses stale, occupied, changed, unregistered and missing targets without sending or falling back', async (t) => {
  const h = isolated(t);
  let commits = 0;
  const input = {
    ...(await h.execution()),
    commit() {
      commits++;
    },
  };
  const other = join(h.sessions, process.pid + '.json');
  writeFileSync(other, JSON.stringify({ pid: process.pid, sessionId: h.id, cwd: h.cwd }));
  const occupied = await h.claude.locate!(h.cwd, h.id, (path) => assert.equal(path, h.cwd));
  const preview = await h.claude.inspectReadOnly!(occupied, () => assert.fail());
  assert.equal(preview.state, 'busy');
  assert.equal(preview.features.read, true);
  assert.equal(preview.features.send, false);
  assert.equal((await h.claude.read(preview)).messages.length, 50);
  assert.deepEqual(h.events(), []);
  await assert.rejects(h.claude.run!(input), { code: 'native_busy' });
  unlinkSync(other);
  await assert.rejects(h.claude.run!({ ...input, images: ['x'] }), { code: 'native_unsupported' });
  for (const problem of ['missing', 'model', 'identity', 'mode', 'no-reg', 'changed']) {
    h.mode(problem);
    await assert.rejects(
      h.claude.run!({ ...(await h.execution()), commit: input.commit }),
      {
        code:
          problem === 'changed'
            ? 'native_changed'
            : problem === 'model'
              ? 'native_model_changed'
              : 'native_unverified',
      },
      problem,
    );
  }
  unlinkSync(h.file);
  await assert.rejects(h.claude.run!(input), { code: 'native_not_found' });
  assert.equal(commits, 0);
  assert.ok(!h.events().some((x) => typeof x === 'object'));
});

test('Claude interrupt is scoped to the exact echoed turn, idempotent, and requires a terminal receipt', async (t) => {
  const h = isolated(t);
  const input = await h.execution();
  h.mode('interrupt');
  let stopped: Promise<unknown> | undefined;
  const result = await h.claude.run!({
    ...input,
    started(turn) {
      stopped = Promise.all([turn.interrupt!(), turn.interrupt!()]);
    },
  });
  await stopped;
  assert.equal(result.status, 'interrupted');
  assert.equal(h.events().filter((x) => x === 'interrupt').length, 1);
  for (const mode of ['lost', 'unresolved', 'conflict']) {
    h.mode(mode);
    const outcome = await h.claude.run!(await h.execution());
    assert.equal(outcome.status, 'uncertain', mode);
  }
});

test('Claude approvals expose just one verifiable file target, deny hidden paths and withhold payloads', async (t) => {
  const h = isolated(t);
  const seen: string[] = [];
  const approval = async (_id: string, text: string) => {
    seen.push(text);
    return true;
  };
  for (const mode of ['ask', 'unsafe']) {
    h.mode(mode);
    const result = await h.claude.run!({ ...(await h.execution()), approval });
    assert.equal(result.status, 'completed');
  }
  assert.equal(seen.length, 1);
  assert.match(seen[0]!, /Write.*paper.md/);
  assert.ok(!seen[0]!.includes('private note'));
  assert.deepEqual(
    h.events().filter((x) => x === 'allow' || x === 'deny'),
    ['allow', 'deny'],
  );
});

test('agy lists CLI histories in the exact workspace only, reads on demand and ignores thoughts or unrelated events', async (t) => {
  const h = isolated(t);
  const rows = await h.agy.scan(h.cwd);
  assert.equal(rows.length, 1);
  const thread = rows[0]!;
  assert.equal(thread.title, 'Heading');
  assert.deepEqual(h.events(), ['initialize', 'session/list']);
  assert.equal(thread.features.send, false);
  assert.equal(thread.state, 'unknown');
  assert.equal(h.agy.run, undefined);
  const first = await h.agy.read(thread);
  assert.deepEqual(
    first.messages.map((m) => m.text),
    ['User\nmessage', 'Reply'],
  );
  assert.equal(first.thread.model, 'native');
  assert.equal((await h.agy.read(thread, first.messages[1]!.id)).messages.length, 1);
  h.mode('wrong-id');
  await assert.rejects(h.agy.read(thread), { code: 'native_changed' });
  h.mode('no-load');
  await assert.rejects(h.agy.read(thread), { code: 'native_unsupported' });
  h.mode('ok');
  writeFileSync(h.scope, 'changed-scope');
  await assert.rejects(h.agy.read(thread), { code: 'native_changed' });
  unlinkSync(join(h.db, h.id + '.db'));
  assert.deepEqual(await h.agy.scan(h.cwd), []);
  assert.ok(!h.events().some((x) => x === 'session/new' || x === 'session/prompt' || x === 'session/resume'));
});

test('Antigravity exact lookup and read-only linking inspect metadata without loading a session', async (t) => {
  const h = isolated(t);
  const row = await h.agy.locate!(h.cwd, h.id, (path) => assert.equal(path, h.cwd));
  assert.equal((await h.agy.inspectReadOnly!(row, () => assert.fail())).id, h.id);
  assert.ok(h.events().every((e) => e === 'initialize' || e === 'session/list'));
});

test('Claude full read accepts a nested work directory omitted by discovery but refuses to launch or follow aliases', async (t) => {
  const h = isolated(t);
  const child = join(h.cwd, 'group', 'data');
  mkdirSync(child, { recursive: true });
  const lines = readFileSync(h.file, 'utf8')
    .trimEnd()
    .split('\n')
    .map((line) => JSON.parse(line));
  lines[3].padding = lines[52].padding = 'x'.repeat(170000);
  const write = (path: string) => {
    lines[25].cwd = lines[26].cwd = path;
    writeFileSync(h.file, lines.map((row) => JSON.stringify(row)).join('\n') + '\n');
  };
  write(child);
  const input = await h.execution();
  const page = await h.claude.read(input.thread);
  assert.equal(page.messages.length, 50);
  assert.equal((await h.claude.read(input.thread, page.messages[0]!.id)).messages.length, 6);
  assert.equal(page.thread.features.send, false);
  await assert.rejects(h.claude.run!(input), /native_unverified/);
  const alias = join(h.cwd, 'alias');
  symlinkSync(child, alias);
  for (const path of [alias, h.cwd + '-other', child + '/../data', h.home]) {
    write(path);
    await assert.rejects(h.claude.read(input.thread), /native_unverified/);
  }
  assert.deepEqual(h.events(), []);
});

test('Claude verifies the exact profile before git init without treating other setting changes as git init', async t => {
  const h = isolated(t);
  const {thread: before} = await h.execution();
  mkdirSync(join(h.cwd, '.git'));
  const {thread: after} = await h.execution();
  assert.equal(after.beforeGit, before.profile);
  assert.notEqual(after.profile, before.profile);
  assert.equal(after.fileIdentity, before.fileIdentity);
  writeFileSync(join(h.home, '.claude/settings.json'), '{}');
  assert.notEqual((await h.execution()).thread.beforeGit, before.profile);
});
