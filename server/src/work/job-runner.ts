import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { Fault, inputText, record, safeId } from '../common.ts';
import { outsideWorkspace, protectedJson } from '../monitors/probes.ts';
import { fields } from './model.ts';

export type Profile = {
  id: string;
  projectId: string;
  host: string;
  cwd: string;
  argv: string[];
  name: string;
};
export type Launch = Pick<Profile, 'cwd' | 'argv'>;
export type Operation = { host: string; id: string; action: 'start' | 'status' | 'cancel'; launch?: Launch };
export type Runner = (op: Operation) => Promise<unknown>;
const alias = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,99}$/;
const supervisor = readFileSync(new URL('job-host.py', import.meta.url), 'utf8');

export function jobProfiles(file: string | undefined, cwd: string): Profile[] {
  if (!file) return [];
  const rows = protectedJson(outsideWorkspace(file, cwd));
  if (!Array.isArray(rows) || rows.length > 64) throw new Fault('invalid_jobs_file');
  const seen = new Set<string>();
  return rows.map((row) => {
    if (!record(row)) throw new Fault('invalid_jobs_file');
    fields(row, ['projectId', 'id', 'host', 'name', 'cwd', 'argv']);
    const id = safeId(row.id),
      host = inputText(row.host, 100),
      projectId = safeId(row.projectId);
    const key = projectId + '/' + id;
    if (
      seen.has(key) ||
      !alias.test(host) ||
      !isAbsolute(inputText(row.cwd, 1024)) ||
      !Array.isArray(row.argv) ||
      !row.argv.length ||
      row.argv.length > 64 ||
      !isAbsolute(inputText(row.argv[0], 1024))
    )
      throw new Fault('invalid_jobs_file');
    seen.add(key);
    return {
      id,
      projectId,
      host,
      cwd: row.cwd as string,
      name: inputText(row.name ?? id, 100),
      argv: row.argv.map((a) => inputText(a, 1024)),
    };
  });
}

// Only a static Python program travels on stdin. No interpolation of user input into SSH commands.
// A service cgroup may be stopped as a unit. In that case isolate local jobs in a user scope
// or fail closed. A detached process by itself would still be killed on a service restart.
export function linuxRunner(root?: string): Runner {
  return async ({ id, host, action, launch }) => {
    if (!alias.test(host) || !/^job_[0-9a-f]{32}$/.test(id)) throw new Fault('invalid_job');
    const local = host === 'local';
    const unit =
      !root &&
      local &&
      action === 'start' &&
      /[.]service(?:\/|$)/m.test(readFileSync('/proc/self/cgroup', 'utf8'));
    const python = ['/usr/bin/python3', '-I', '-B', '-'];
    const command = !local
      ? [
          '/usr/bin/ssh',
          '-T',
          '-o',
          'BatchMode=yes',
          '-oClearAllForwardings=yes',
          '-oForwardAgent=no',
          '-oPermitLocalCommand=no',
          '-oForwardX11=no',
          '-oControlPath=none',
          '-o',
          'StrictHostKeyChecking=yes',
          '-o',
          'ConnectTimeout=10',
          host,
          'python3 -I -B -',
        ]
      : unit
        ? ['/usr/bin/systemd-run', '--user', '--scope', '--quiet', '--', ...python]
        : python;
    const payload = Buffer.from(JSON.stringify({ id, action, ...launch, root })).toString('base64');
    return new Promise<unknown>((resolve) => {
      const { HOME, USER, PATH, LANG, SSH_AUTH_SOCK, XDG_RUNTIME_DIR } = process.env;
      const child = spawn(command[0]!, command.slice(1), {
        env: {
          HOME,
          USER,
          PATH,
          LANG,
          SSH_AUTH_SOCK,
          XDG_RUNTIME_DIR: XDG_RUNTIME_DIR ?? '/run/user/' + process.getuid?.(),
        },
        timeout: 19000,
        killSignal: 'SIGKILL',
        stdio: ['pipe', 'pipe', 'ignore'],
      });
      let raw = '';
      child.on('error', () => resolve(undefined));
      child.stdin.on('error', () => {}); // child close decides the receipt, including EPIPE
      child.stdout.on('data', (chunk) => {
        if (raw.length <= 8192) raw += chunk;
      });
      child.on('close', (code) => {
        if (code !== 0 || raw.length > 8192) return resolve(undefined);
        try {
          resolve(JSON.parse(raw));
        } catch {
          resolve(undefined);
        }
      });
      child.stdin.end(supervisor + "\nhandle(json.loads(base64.b64decode('" + payload + "')))\n");
    });
  };
}
