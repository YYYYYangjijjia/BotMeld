import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { Host } from '../codex/host.ts';
import { Fault } from '../common.ts';
import { compactSilenceMs, type CompactResult } from '../context-policy.ts';
import { nativeId, personalEnv, type PersonalCLI } from './personal.ts';

const helper = join(import.meta.dirname, 'agy-compact.py');
const python = '/usr/bin/python3';

export function hasAgyTerminal(cli: PersonalCLI | undefined, id: string) {
  return nativeId.test(id) && existsSync(python) && existsSync(helper) &&
    existsSync(join(personalEnv(cli ?? {}).HOME!, '.gemini/antigravity-cli/conversations', id + '.db'));
}

// A fresh PTY owns the writer only after ACP has closed. Never send a slash
// command as a prompt, forward terminal output, or answer tool approvals.
export async function compactAgy(cli: PersonalCLI, cwd: string, id: string, beforeSubmit: () => void): Promise<CompactResult> {
  if (!hasAgyTerminal(cli, id)) throw new Fault('native_unsupported', 409);
  for (const [folder, name] of [['', '.agents'], ['.agents', 'agents'], ['.agents/agents', 'botmeld-chat.md']] as const) {
    const files = readdirSync(join(cwd, folder));
    if (files.length !== 1 || files[0] !== name) throw new Fault('native_unverified', 409);
  }
  const terminal = new Host({
    bin: python, args: ['-I', '-S', helper, cli.bin ?? 'agy', id], cwd,
    env: { ...personalEnv(cli), TERM: 'xterm-256color' },
  });
  const child = terminal.child;
  child.stderr.resume();
  const replies = createInterface({ input: child.stdout });
  child.stdin.on('error', () => replies.close());
  let submitted = false, confirmed = false;
  const timer = setTimeout(() => replies.close(), compactSilenceMs + 40000);
  try {
    for await (const line of replies) {
      if (line === 'ready' && !submitted) {
        terminal.capture();
        beforeSubmit();
        submitted = true;
        child.stdin.write('submit\n');
      } else if (line === 'confirmed' && submitted) confirmed = true;
      else throw new Fault(line === 'timeout' ? 'engine_timeout' : 'native_unverified', 409);
    }
    if (!submitted) throw new Fault('engine_closed', 409);
    return { confirmed };
  } finally {
    replies.close();
    child.stdin.end();
    clearTimeout(timer);
    if (!await terminal.close()) throw new Fault('exit_unconfirmed', 409);
  }
}
