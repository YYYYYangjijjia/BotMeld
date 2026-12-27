import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { existsSync, lstatSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'smol-toml';
import { Fault, digest, record } from './common.ts';
import type { ConnectionPage } from './connections.ts';
import { restricted } from './history.ts';

export function templates() {
  return ['xiaohongshu', 'weibo', 'twitter'].map((platform) => ({
    name: 'TikHub · ' + platform,
    url: 'https://mcp.tikhub.io/' + platform + '/mcp',
  }));
}

function local(path: string, privateFile = false) {
  const st = lstatSync(path, { throwIfNoEntry: false });
  return (
    st?.isFile() &&
    st.uid === process.getuid!() &&
    st.nlink === 1 &&
    !(st.mode & (privateFile ? 0o077 : 0o022)) &&
    st.size < 2_000_000 &&
    realpathSync(path) === path
  );
}
export function validateToken(value: unknown) {
  if (typeof value !== 'string' || !/^[!-~]{8,4096}$/.test(value)) throw new Fault('mcp_auth', 400);
  return value;
}

// Discovery never evaluates command strings. Only the management device may
// opt into a local helper, pinned to its bytes, registration and exact URL.
export function inventory(env: NodeJS.ProcessEnv, project?: string) {
  const home = env.HOME;
  const native: ConnectionPage['native'] = [];
  const helpers = new Map<string, { name: string; url: string; run: () => Promise<string> }>();
  function read(path: string, provider: string, kind: string, key: string, toml = false) {
    try {
      if (!local(path)) return;
      const raw = readFileSync(path, 'utf8');
      const entries = (toml ? parse(raw) : JSON.parse(raw))[key];
      if (!record(entries)) return;
      for (const [name, spec] of Object.entries(entries).slice(0, 200)) {
        if (!/^[\w.@-]{1,90}$/.test(name) || restricted.test(name) || spec === false) continue;
        native.push({ name, provider, kind, duplicate: false });
        if (
          provider !== 'Codex' ||
          !toml ||
          kind !== 'MCP' ||
          !record(spec) ||
          spec.enabled === false ||
          typeof spec.url !== 'string'
        )
          continue;
        const url = spec.url;
        if (
          !/^https:\/\/[a-z0-9.-]+\/[a-z0-9_./-]{1,150}$/i.test(url) ||
          new URL(url).href !== url ||
          restricted.test(url)
        )
          continue;
        const header = record(spec.http_headers)
          ? (spec.http_headers.Authorization ?? spec.http_headers.authorization)
          : undefined;
        const envKey = typeof spec.bearer_token_env_var === 'string' ? spec.bearer_token_env_var : '';
        const script =
          typeof spec.http_headers_helper === 'string'
            ? /^(python3|bash|node) (\/[a-zA-Z0-9_./-]+)$/.exec(spec.http_headers_helper)
            : null;
        const source = script?.[2];
        const pinned = source && local(source) ? digest(readFileSync(source)) : undefined;
        if (
          !pinned &&
          !(typeof header === 'string' && header.startsWith('Bearer ')) &&
          !(envKey && env[envKey])
        )
          continue;
        const sourceId = 'native_' + digest([name, spec, pinned]).slice(0, 32);
        helpers.set(sourceId, {
          name,
          url,
          async run() {
            if (typeof header === 'string' && header.startsWith('Bearer '))
              return validateToken(header.slice(7));
            if (envKey) return validateToken(env[envKey]);
            if (!source || !script || !pinned || !local(source) || digest(readFileSync(source)) !== pinned)
              throw new Fault('mcp_auth', 409);
            const bin = script[1] === 'node' ? process.execPath : '/usr/bin/' + script[1];
            try {
              const { stdout } = await promisify(execFile)(bin, [source], {
                cwd: '/',
                timeout: 4000,
                maxBuffer: 16384,
                killSignal: 'SIGKILL',
                env: {
                  HOME: home,
                  PATH: '/usr/bin:/bin',
                  LANG: 'C.UTF-8',
                  XDG_CONFIG_HOME: env.XDG_CONFIG_HOME,
                },
              });
              const response = JSON.parse(stdout);
              const auth =
                response.Authorization ?? response.authorization ?? response.headers?.Authorization;
              if (typeof auth === 'string' && auth.startsWith('Bearer ')) return validateToken(auth.slice(7));
            } catch {
              /* Never expose helper stdout or stderr. */
            }
            throw new Fault('mcp_auth', 409);
          },
        });
      }
    } catch {
      /* Optional native inventory. Invalid profiles must not break other engines. */
    }
  }
  if (home) {
    const codex = join(env.CODEX_HOME || join(home, '.codex'), 'config.toml');
    read(codex, 'Codex', 'MCP', 'mcp_servers', true);
    read(codex, 'Codex', 'Plugin', 'plugins', true);
    read(join(home, '.claude.json'), 'Claude Code', 'MCP', 'mcpServers');
    read(
      join(env.CLAUDE_CONFIG_DIR || join(home, '.claude'), 'settings.json'),
      'Claude Code',
      'Plugin',
      'enabledPlugins',
    );
    for (const part of ['config', 'antigravity'])
      read(
        join(env.GEMINI_HOME || join(home, '.gemini'), part, 'mcp_config.json'),
        'Antigravity',
        'MCP',
        'mcpServers',
      );
  }
  if (project) {
    read(join(project, '.mcp.json'), 'Project', 'MCP', 'mcpServers');
    read(join(project, '.codex', 'config.toml'), 'Project', 'MCP', 'mcp_servers', true);
  }
  return { native, helpers };
}

// SQLite only gets authenticated ciphertext. Keep the key out of database
// exports, engine workspaces, settings snapshots and undo records.
export class Vault {
  private readonly path: string;
  constructor(root: string, file: 'connection.key' | 'speech.key' = 'connection.key') {
    this.path = join(root, file);
  }
  private key(create: boolean) {
    if (create && !existsSync(this.path))
      writeFileSync(this.path, randomBytes(32), { mode: 0o600, flag: 'wx' });
    if (!local(this.path, true)) throw new Fault('mcp_auth', 409);
    const key = readFileSync(this.path);
    if (key.length !== 32) throw new Fault('mcp_auth', 409);
    return key;
  }
  seal(secret: string, origin: string) {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key(true), iv);
    cipher.setAAD(Buffer.from(origin));
    return Buffer.concat([
      iv,
      cipher.update(validateToken(secret), 'utf8'),
      cipher.final(),
      cipher.getAuthTag(),
    ]).toString('base64');
  }
  open(data: string, origin: string) {
    try {
      const raw = Buffer.from(data, 'base64');
      const cipher = createDecipheriv('aes-256-gcm', this.key(false), raw.subarray(0, 12));
      cipher.setAAD(Buffer.from(origin));
      cipher.setAuthTag(raw.subarray(-16));
      return Buffer.concat([cipher.update(raw.subarray(12, -16)), cipher.final()]).toString();
    } catch {
      throw new Fault('mcp_auth', 409);
    }
  }
}
