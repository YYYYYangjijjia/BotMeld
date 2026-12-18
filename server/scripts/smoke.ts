// No model turn by default. --live uses a fresh persistent thread, then archives it.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { codeOf, delay, Fault } from '../src/common.ts';
import type { EngineEvent } from '../src/codex/events.ts';
import { localCodex, type Launch } from '../src/codex/host.ts';
import { CodexSession, inspectCodex } from '../src/codex/session.ts';

async function continuity(launch: Launch) {
  const first = 'BM' + randomBytes(6).toString('hex');
  const second = 'BM' + randomBytes(6).toString('hex');
  const events: EngineEvent[] = [];
  const onEvent = (e: EngineEvent) => {
    events.push(e);
  };
  const instructions =
    'Isolated BotMeld continuity test. Use only botmeld_ask if explicitly asked. No shell, files, network, other tools or extra text.';
  const session = await CodexSession.open(launch, { instructions }, onEvent);
  const nativeId = session.threadId;
  let current = session;
  let released = false;
  async function run(text: string, marker: string, expected: string) {
    events.length = 0;
    const turnId = await current.send(text, { effort: 'low' });
    let answered = false,
      delta = false;
    const deadline = Date.now() + 45_000;
    let i = 0,
      reply = '';
    while (Date.now() < deadline) {
      for (; i < events.length; i++) {
        const e = events[i]!;
        if (e.type === 'engine.failed') throw new Fault(e.code);
        if (!('turnId' in e) || e.turnId !== turnId) continue;
        if (e.type === 'message.delta') delta = true;
        if (e.type === 'message.completed' && e.phase !== 'commentary') reply = e.text.trim();
        if (e.type === 'request.opened') {
          if (e.via !== 'botmeld_ask' || answered || e.request.kind !== 'question')
            throw new Fault('unexpected_prompt');
          current.answer(e.requestId, {
            answers: Object.fromEntries(e.request.questions.map((q) => [q.id, [marker]])),
          });
          answered = true;
        }
        if (e.type === 'turn.completed') {
          assert.equal(e.status, 'completed');
          assert.ok(answered, 'did not invoke dynamic tool');
          assert.ok(delta, 'no streamed text');
          assert.ok(reply === expected, 'missing continuity marker');
          return;
        }
      }
      await delay(15);
    }
    if (current.activeTurn === turnId) await current.interrupt(turnId);
    throw new Fault('turn_timeout');
  }
  try {
    await run(
      'Call botmeld_ask exactly once with question "Marker?" and options []. Return exactly the response, without formatting.',
      first,
      first,
    );
    console.log('PASS  tool input, response and streaming');
    assert.ok(await session.close(), 'unable to verify host exit');
    released = true;
    current = await CodexSession.open(launch, { nativeId, instructions }, onEvent);
    released = false;
    await run(
      'Call botmeld_ask once more with question "Next?" and options []. Reply with the previous marker, one space, then the new marker. No formatting or commentary.',
      second,
      first + ' ' + second,
    );
    console.log('PASS  fresh host recalled the old marker and still had access to the dynamic tool');
  } finally {
    try {
      if (released || current.stopped || current.busy) {
        await current.close();
        current = await CodexSession.open(launch, { nativeId, instructions }, onEvent);
      }
      await current.archive();
      console.log('PASS  archived this probe thread');
    } finally {
      await current.close();
    }
  }
}

async function main() {
  const cwd = await mkdtemp(join(tmpdir(), 'botmeld-smoke-'));
  try {
    const launch = localCodex(cwd);
    const result = await inspectCodex(launch);
    console.log('Codex', {
      signedIn: result.signedIn,
      models: result.models.length,
      limits: result.quota ? 'available' : result.quotaError,
    });
    if (!result.signedIn || !result.models.length) throw new Fault('engine_not_ready');
    if (process.argv.includes('--live')) await continuity(launch);
  } finally {
    await rmdir(cwd);
  }
}
main().catch((e: unknown) => {
  console.error('FAIL', e instanceof assert.AssertionError ? e.message.split('\n')[0] : codeOf(e));
  process.exitCode = 1;
});
