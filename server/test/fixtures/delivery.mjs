// A fresh stdio host per launch, with a tiny durable native journal. The tests
// control where a connection drops and can independently count actual sends.
import { createInterface } from 'node:readline';
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';

const write = (value) => process.stdout.write(JSON.stringify(value) + '\n');
let threadId;
const mode = process.env.MODE;
const log = (name) => appendFileSync('attempts', name + '\n');
const journal = () => JSON.parse(readFileSync('turns', 'utf-8'));
for await (const line of createInterface({ input: process.stdin })) {
  const { method, params, id } = JSON.parse(line);
  if (id === undefined) continue;
  const response = (result) => write({ id, result });
  const failure = (code, message, data) => write({ id, error: { code, message, data } });
  const note = (method, fields) => write({ method, params: { threadId, ...fields } });
  if (method === 'initialize') {
    log('initialize');
    if (mode === 'offline') process.exit(3);
    response({});
  } else if (method === 'account/read') {
    response({ account: mode === 'login' ? null : { type: 'chatgpt', email: 'test@example.invalid' } });
  } else if (method === 'thread/inject_items') {
    response({});
  } else if (method === 'thread/start' || method === 'thread/resume') {
    threadId = params.threadId ?? 'owned-' + randomBytes(6).toString('hex');
    log(method);
    if (mode === 'overloaded') failure(-32001, 'Server overloaded; retry later.');
    else if (mode === 'quota') failure(-32603, 'PRIVATE bearer', { codexErrorInfo: 'usageLimitExceeded' });
    else if (mode === 'config') failure(-32600, 'failed to load configuration: PRIVATE input');
    else if (mode === 'permissions') failure(-32603, 'Permission denied (os error 13)');
    else if (mode === 'lock') failure(-32600, 'thread ' + threadId + ' already has an active writer');
    else response({ thread: { id: threadId, status: { type: 'idle' } }, model: 'fixture' });
  } else if (method === 'thread/read') {
    log('read');
    response({ thread: { id: params.threadId, status: { type: 'notLoaded' }, cwd: process.cwd() } });
  } else if (method === 'thread/turns/list') {
    const data = mode === 'no-record' || !existsSync('turns') ? [] : journal();
    if (mode === 'late-steer' && data[0]) {
      data[0].items.splice(1, 0, { type: 'userMessage', id: 'extra', clientId: 'extra', content: [] });
    }
    response({ data });
  } else if (method === 'turn/steer' && mode.startsWith('lost-steer')) {
    const data = journal();
    if (data[0].id !== params.expectedTurnId || threadId !== params.threadId) process.exit(9);
    log('steer:' + params.clientUserMessageId);
    if (mode === 'lost-steer') {
      data[0].items.splice(1, 0, {
        type: 'userMessage',
        id: 'extra',
        clientId: params.clientUserMessageId,
        content: [],
      });
      writeFileSync('turns', JSON.stringify(data));
    }
    process.exit(4);
  } else if (method === 'turn/start') {
    const clientId = params.clientUserMessageId;
    log('send:' + clientId);
    const turnId = 'native_' + randomBytes(8).toString('hex');
    const user = { id: 'in', type: 'userMessage', clientId, content: [] };
    const output = { id: 'out', type: 'agentMessage', text: 'reply to ' + clientId, phase: 'final_answer' };
    const turn = { id: turnId, status: 'completed', items: [user, output] };
    if (mode === 'ambiguous-tool')
      turn.items.push({ type: 'commandExecution', id: 'open', status: 'inProgress', command: 'not run' });
    if (mode === 'failed' || mode === 'interrupted') turn.status = mode;
    const turns = existsSync('turns') ? journal() : [];
    writeFileSync('turns', JSON.stringify([turn, ...turns]));
    if (['no-record', 'lost-ack', 'ambiguous-tool', 'failed', 'interrupted'].includes(mode)) process.exit(4);
    const ack = { turn: { id: turnId, status: 'inProgress' } };
    if (mode !== 'lost-terminal-ack') response(ack);
    note('turn/started', ack);
    note('item/started', { turnId, item: user });
    note('item/agentMessage/delta', { turnId, itemId: 'out', delta: 'rep' });
    if (mode === 'partial') setTimeout(() => process.exit(5), 24);
    else if (mode !== 'running' && !mode?.startsWith('lost-steer')) {
      note('item/completed', { turnId, item: output });
      note('turn/completed', { turn });
      if (mode === 'lost-terminal-ack') setTimeout(() => process.exit(6), 25);
    }
  } else failure(-32601, 'unexpected method');
}
