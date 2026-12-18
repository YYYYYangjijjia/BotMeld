import { mkdtempSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { codeOf, delay, Fault } from '../src/common.ts';
import { localCodex } from '../src/codex/host.ts';
import type { EngineEvent } from '../src/codex/events.ts';
import { CodexSession } from '../src/codex/session.ts';
import { messageAnswer } from '../src/codex/requests.ts';

async function test(cwd: string, mode: 'question' | 'approval' | 'steer') {
  const events: EngineEvent[] = [];
  const expected = 'BM' + randomBytes(6).toString('hex');
  const session = await CodexSession.open(
    localCodex(cwd),
    {
      ephemeral: true,
      approvalPolicy: mode === 'approval' ? 'untrusted' : 'never',
      instructions:
        mode === 'steer'
          ? 'Run /usr/bin/sleep 4 exactly once in the foreground. No other tools, commands or network. Follow any new output instruction.'
          : mode === 'question'
            ? 'Plan a color palette. Obtain the user preference using native request_user_input, not botmeld_ask. No commands, files or network.'
            : 'Test a human declining a command. Only try node --version once. Never retry it or attempt any other action. If declined, print only declined.',
    },
    (e) => events.push(e),
  );
  try {
    const turn = await session.send(
      mode === 'steer'
        ? 'Run exactly /usr/bin/sleep 4 once in the foreground. Then print done.'
        : mode === 'question'
          ? 'We need a color palette. I have a strong preference you cannot infer. Use the request_user_input tool once to let me choose green or blue before you finalize a short plan.'
          : 'Run exactly node --version once using the shell. Do not retry after a rejection.',
      { plan: mode === 'question', effort: 'low' },
    );
    const end = Date.now() + 45_000;
    let i = 0,
      answered = false,
      steered = false,
      reply = '',
      cancelled = false;
    while (Date.now() < end) {
      while (i < events.length) {
        const e = events[i++]!;
        if (e.type === 'engine.failed') throw new Fault(e.code);
        if (e.type === 'tool.started' && mode === 'steer' && !steered) {
          await session.steer(
            turn,
            `After the command completes respond only with this receipt code ${expected}`,
          );
          steered = true;
        }
        if (e.type === 'request.opened') {
          if (e.via === 'botmeld_ask' || e.request.kind !== mode || answered)
            throw new Fault('unexpected_request');
          console.log('Request delivery', e.via);
          if (e.request.kind === 'approval') {
            console.log('Offered approval choices', e.request.choices);
            cancelled = !e.request.choices.includes('decline');
            session.answer(e.requestId, { decision: cancelled ? 'cancel' : 'decline' });
          } else {
            const answers = Object.fromEntries(
              e.request.questions.map((q) => [q.id, [q.options[0] ?? 'green']]),
            );
            if (e.via === 'message') await session.steer(turn, messageAnswer(e.request, { answers }));
            else session.answer(e.requestId, { answers });
          }
          answered = true;
        }
        if (e.type === 'message.completed' && e.phase !== 'commentary') reply = e.text;
        if (e.type === 'turn.completed') {
          if (!answered && !steered) {
            console.log('Event types', Array.from(new Set(events.map((r) => r.type))), e.status);
            throw new Fault(mode + '_not_requested');
          }
          if (e.status !== 'completed' && !(cancelled && e.status === 'interrupted'))
            throw new Fault('turn_' + e.status);
          if (steered && !reply.includes(expected)) throw new Fault('steer_not_observed');
          if (mode === 'approval' && events.some((r) => r.type === 'tool.completed' && r.exitCode === 0))
            throw new Fault('executed_after_rejection');
          console.log(
            'PASS ',
            mode === 'approval'
              ? 'native approval rejected; no successful command'
              : mode === 'question'
                ? 'native question answered'
                : 'in-turn steering marker',
          );
          return;
        }
      }
      await delay(15);
    }
    console.log('Event types', Array.from(new Set(events.map((r) => r.type))));
    throw new Fault('timeout');
  } finally {
    if (session.activeTurn) await session.interrupt(session.activeTurn);
    await session.close();
  }
}
const cwd = mkdtempSync(join(tmpdir(), 'botmeld-controls-'));
try {
  for (const mode of ['question', 'approval', 'steer'] as const) {
    if (process.argv[2] && process.argv[2] !== mode) continue;
    try {
      await test(cwd, mode);
    } catch (e) {
      console.error('FAIL', mode, codeOf(e));
      process.exitCode = 1;
    }
  }
} finally {
  rmdirSync(cwd);
}
