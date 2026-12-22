import { mkdtempSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Fault, object } from '../common.ts';
import { Host, localCodex, type Launch } from './host.ts';
import { initialize, accountKey } from './session.ts';
import { IntentCheck } from './intent.ts';
import { Wire } from './wire.ts';
import { limits } from './events.ts';
import { codexReading } from '../usage-meter.ts';

import { memoryInstructions, memorySchema, type MemoryJob } from '../memory-selector.ts';

// Never resume a Bot, read its native transcript, or reuse its write permissions.
// Keep project-local configuration and working files outside the launch directory.
export async function consolidate(base: Launch, job: MemoryJob) {
  const cwd = mkdtempSync(join(tmpdir(), 'botmeld-memory-'));
  try {
    const launch =
      base.bin === 'codex'
        ? localCodex(cwd, false, {
            write: false,
            memory: false,
            web: false,
            apps: false,
            subagents: false,
            extensions: [],
          })
        : { ...base, cwd };
    if (base.bin === 'codex')
      launch.args.push(
        '-c',
        'features.shell_tool=false',
        '-c',
        'features.hooks=false',
        '-c',
        'project_doc_max_bytes=0',
      );
    const host = new Host(launch);
    const check = new IntentCheck();
    const cancel = new AbortController();
    const timeout = AbortSignal.timeout(40_000);
    const signal = AbortSignal.any([job.signal, cancel.signal, timeout]);
    const wire: Wire = new Wire(
      host.child,
      (method, params, id) => {
        if (id !== undefined) {
          wire.decline(id);
          cancel.abort(new Fault('intent_unavailable_tool'));
        } else if (params) {
          const data = object(params);
          if (method === 'thread/tokenUsage/updated' && data.tokenUsage) {
            const reading = codexReading(object(data.tokenUsage));
            if (reading) job.usage?.(reading);
          }
          check.receive(method, data);
        }
      },
      (error) => cancel.abort(error),
    );
    const stop = () => wire.end();
    signal.addEventListener('abort', stop);
    try {
      if (signal.aborted) throw new Fault('cancelled', 409);
      job.stage?.('initialize');
      await initialize(wire);
      job.stage?.('account');
      const owner = await accountKey(wire);
      if (job.account && owner !== job.account) throw new Fault('profile_changed', 409);
      if (job.automatic) {
        job.stage?.('quota');
        const quota = limits(object(await wire.request('account/rateLimits/read', {})).rateLimits);
        if (!quota || [quota.primary, quota.secondary].some((w) => w && w.remainingPercent <= 10))
          throw new Fault('dream_quota', 409);
      }
      job.stage?.('inference');
      const result = await check.structured(
        wire,
        job.model,
        memoryInstructions,
        { records: job.records },
        memorySchema,
        signal,
        job.current,
        job.effort,
      );
      return result;
    } catch (error) {
      if (job.signal.aborted) throw new Fault('cancelled', 409);
      if (timeout.aborted) throw new Fault('engine_timeout', 504);
      if (cancel.signal.aborted) throw cancel.signal.reason;
      throw error;
    } finally {
      signal.removeEventListener('abort', stop);
      wire.end();
      await host.close();
    }
  } finally {
    rmdirSync(cwd);
  }
}
