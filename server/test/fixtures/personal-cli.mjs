#!/usr/bin/env node
import { readFileSync, writeFileSync, appendFileSync, existsSync, unlinkSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import assert from 'node:assert/strict';

const home = process.env.HOME,
  cwd = process.cwd();
const config = join(home, '.claude'),
  projects = join(config, 'projects');
const base = join(home, 'fixture.json');
const { mode, id, account } = JSON.parse(readFileSync(base, 'utf8'));
const args = process.argv.slice(2);
assert(!Object.keys(process.env).some((k) => k.startsWith('BOTMELD_')));
const emit = (val) => console.log(JSON.stringify(val));
const record = (kind) => appendFileSync(join(home, 'events'), JSON.stringify(kind) + '\n');
const version = '2.1.328';
if (args[0] === '--version') {
  console.log(version);
  process.exit();
}
if (args[0] === 'auth') {
  assert.deepEqual(args, ['auth', 'status', '--json']);
  emit({
    loggedIn: true,
    email: account,
    apiProvider: 'local',
    orgId: 'org',
    projectsDirectory: projects,
    configDirectory: config,
  });
  process.exit();
}
const input = createInterface({ input: process.stdin });
if (args[0] === 'acp') {
  assert.deepEqual(args, ['acp', '--stdio', '--process-per-session']);
  for await (const line of input) {
    const q = JSON.parse(line);
    if (!q.method) continue;
    const rpc = (result) => emit({ jsonrpc: '2.0', id: q.id, result });
    record(q.method);
    if (q.method === 'initialize') {
      rpc({
        protocolVersion: 1,
        agentInfo: { name: 'Antigravity ACP Server', version: '1.5.20' },
        agentCapabilities: {
          loadSession: mode !== 'no-load',
          sessionCapabilities: { list: {}, resume: {} },
        },
      });
    } else if (q.method === 'session/list') {
      assert.deepEqual(q.params, { cwd });
      const row = { sessionId: id, cwd, title: 'Heading', updatedAt: '2026-06-24T09:00:00Z' };
      rpc({
        sessions: [
          { ...row, cwd: cwd + '-other', title: 'Unrelated' },
          { ...row, sessionId: '../not-an-id' },
          row,
        ],
      });
    } else {
      assert.equal(q.method, 'session/load');
      assert.deepEqual(q.params, { sessionId: id, cwd, mcpServers: [] });
      for (const [sessionId, sessionUpdate, text] of [
        [id, 'user_message_chunk', 'User\nmessage'],
        [id, 'agent_thought_chunk', 'hidden'],
        ['foreign', 'agent_message_chunk', 'hidden'],
        [id, 'agent_message_chunk', 'Reply'],
      ])
        emit({
          method: 'session/update',
          params: { sessionId, update: { sessionUpdate, content: { type: 'text', text } } },
        });
      rpc({
        sessionId: mode === 'wrong-id' ? 'wrong' : id,
        configOptions: [{ id: 'model', currentValue: 'native' }],
      });
    }
  }
} else {
  assert.deepEqual(args, [
    '-p',
    '--verbose',
    '--input-format',
    'stream-json',
    '--output-format',
    'stream-json',
    '--include-partial-messages',
    '--replay-user-messages',
    '--permission-prompt-tool',
    'stdio',
    '--resume',
    id,
  ]);
  const entry = join(config, 'sessions', process.pid + '.json');
  const log = join(projects, cwd.replace(/[^a-zA-Z0-9]/g, '-'), id + '.jsonl');
  const reg = { pid: process.pid, sessionId: id, cwd, version, entrypoint: 'sdk-cli' };
  if (mode !== 'no-reg') writeFileSync(entry, JSON.stringify(reg));
  const event = (type, fields = {}) => emit({ type, session_id: id, ...fields });
  let user, ctl;
  const finish = (abort = false) =>
    event('result', {
      user_message_uuid: user.uuid,
      is_error: abort,
      terminal_reason: abort ? 'aborted_streaming' : 'completed',
    });
  for await (const line of input) {
    const q = JSON.parse(line);
    if (q.type === 'control_request') {
      const respond = (response) =>
        emit({
          type: 'control_response',
          response: { request_id: q.request_id, subtype: 'success', response },
        });
      record(q.request.subtype);
      if (q.request.subtype === 'initialize') {
        assert.deepEqual(q.request, { subtype: 'initialize' });
        if (mode === 'missing') {
          event('result', { is_error: true });
          break;
        }
        respond({
          pid: process.pid,
          session_state: 'idle',
          current_permission_mode: mode === 'mode' ? 'auto' : 'default',
          claude_code_version: version,
          account: { apiProvider: 'local', email: mode === 'identity' ? 'other' : account },
        });
      } else if (q.request.subtype === 'get_context_usage') {
        // Real Claude Code touches the file when opening the same session.
        utimesSync(log, new Date(), new Date());
        if (mode === 'changed')
          appendFileSync(
            log,
            JSON.stringify({ type: 'custom-title', sessionId: id, customTitle: 'new' }) + '\n',
          );
        respond({ model: mode === 'model' ? 'other' : 'native' });
      } else {
        assert.equal(q.request.subtype, 'interrupt');
        respond({ still_queued: [] });
        finish(true);
      }
    } else if (q.type === 'user') {
      user = q;
      assert.deepEqual(Object.keys(q).sort(), ['message', 'type', 'uuid']);
      assert.deepEqual(Object.keys(q.message).sort(), ['content', 'role']);
      assert.equal(q.message.role, 'user');
      record(q.message);
      event('system', { subtype: 'init', cwd, permissionMode: 'default', model: 'native' });
      event('user', { isReplay: true, message: q.message, uuid: q.uuid });
      for (const text of ['Yes', '!'])
        event('stream_event', {
          event: { type: 'content_block_delta', delta: { type: 'text_delta', text } },
        });
      event('assistant', { message: { content: [{ type: 'text', text: 'Yes!' }] } });
      if (mode === 'ask' || mode === 'unsafe') {
        ctl = 'call-1';
        emit({
          type: 'control_request',
          request_id: ctl,
          request: {
            subtype: 'can_use_tool',
            tool_name: 'Write',
            input: {
              file_path: join(cwd, mode === 'unsafe' ? '.env' : 'paper.md'),
              content: 'private note',
            },
          },
        });
      } else if (mode === 'unresolved') {
        event('assistant', { message: { content: [{ type: 'tool_use', name: 'Write', id: 'task' }] } });
        finish();
      } else if (mode === 'conflict') {
        writeFileSync(
          join(config, 'sessions', process.ppid + '.json'),
          JSON.stringify({ ...reg, pid: process.ppid }),
        );
        finish();
      } else if (mode === 'lost') {
        process.stdin.destroy();
        break;
      } else if (mode !== 'interrupt') finish();
    } else {
      assert.equal(q.type, 'control_response');
      assert.equal(q.response.request_id, ctl);
      record(q.response.response.behavior);
      assert.equal(q.response.response.updatedPermissions, undefined);
      finish();
    }
  }
  if (existsSync(entry)) unlinkSync(entry);
}
