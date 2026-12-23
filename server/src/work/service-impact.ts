import { basename, isAbsolute, resolve } from 'node:path';
import type { FileAction } from '../codex/events.ts';

export type ProtectedService = {
  id: string;
  name: string;
  description?: string;
  enabled: boolean;
  scope?: 'system' | 'user';
  units?: string[];
  executables?: string[];
  listeners?: { address: string; protocol: 'tcp' | 'udp'; port: number }[];
  configPaths?: string[];
  dataPaths?: string[];
  dependsOn?: string[];
  instructions?: string;
};

type Environment = {
  // Effective set, including dependencies even when not protected separately.
  services: readonly ProtectedService[];
  corePaths: string[];
  serverPid: number;
  processes?: ReadonlyMap<number, string>;
  ownedPids?: ReadonlySet<number>;
};

type Request = { argv?: readonly string[]; command?: string; cwd?: string; files?: FileAction[]; script?: string };
const priority = { ordinary: 0, uncertain: 1, credential: 2, destructive: 3, service: 4, builtin: 5 };
type Impact = { kind: keyof typeof priority; reason: string; serviceId?: string };
const server = /^botmeld(?:-(?:server|desktop))?(?:\.service)?$/i;
const hostPower = /^(?:halt|poweroff|reboot|shutdown|kexec|soft-reboot|suspend|hibernate|hybrid-sleep)$/;
const shell = /^(?:sh|bash|zsh|dash|ksh)$/;
const interpreter = /^(?:python(?:\d+(?:\.\d+)?)?|node(?:js)?)$/;
const diagnostics = new Set(
  [
    'cat less echo printf true false test pwd ls stat head tail wc cut sort uniq tr file readlink realpath du df',
    'id whoami date uname uptime free top ps pgrep pidof lsof ss netstat ping dig host nvidia-smi journalctl dmesg',
    'rg grep egrep fgrep find jq diff sha256sum ssh nc ncat netcat sleep',
  ]
    .join(' ')
    .split(' '),
);
const development = new Set(
  [
    'git apt apt-get dpkg yum dnf pacman snap brew npm npx pnpm yarn bun deno pip pip3 uv poetry conda mamba',
    'pytest make cmake ninja gcc g++ cargo go tsc eslint prettier psql mysql sqlite3',
  ]
    .join(' ')
    .split(' '),
);
const within = (path: string, root: string) => path === root || path.startsWith(root === '/' ? '/' : root + '/');
const unitName = (s: string) => s.replace(/\.service$/, '');

// Split literal arguments before interpreting them. In particular, text passed
// to grep/echo must not become a command just because it contains a separator.
function parse(text: string, run: (words: string[], body?: string) => void, write: (path: string) => void, unknown: () => void) {
  let quote = '',
    word = '',
    started = false,
    redirect = false;
  let words: string[] = [];
  function flush() {
    if (!started) return;
    if (redirect) write(word);
    else words.push(word);
    word = '';
    started = redirect = false;
  }
  for (let i = 0; i <= text.length; i++) {
    const c = text[i] ?? '\n';
    if (c === '\\' && quote !== "'") {
      const escaped = text[++i];
      if (!escaped) unknown();
      else if (escaped !== '\n') {
        word += escaped;
        started = true;
      }
    } else if (c === quote) quote = '';
    else if (!quote && (c === "'" || c === '"')) {
      quote = c;
      started = true;
    } else if (quote !== "'" && (c === '\x60' || (c === '$' && /[('"]/.test(text[i + 1] ?? '')))) {
      unknown();
    } else if (!quote && c === '#' && !started) {
      const end = text.indexOf('\n', i);
      i = (end < 0 ? text.length : end) - 1;
    } else if (!quote && c === '<' && text[i + 1] === '<') {
      // Consume only this heredoc, preserving preceding cd and following commands.
      // Python operators, strings and comments must not become shell commands.
      flush();
      const header = /^<<[ \t]*(['"]?)(\w+)\1[ \t]*\n/.exec(text.slice(i));
      if (!header || !words.length) {
        unknown();
        continue;
      }
      const start = i + header[0].length;
      const end = new RegExp('^' + header[2] + '$', 'gm');
      end.lastIndex = start;
      const marker = end.exec(text);
      if (!marker) {
        unknown();
        continue;
      }
      const body = text.slice(start, marker.index);
      if (!header[1] && /[\x60$\\]/.test(body)) unknown();
      run(words, body);
      words = [];
      i = end.lastIndex - 1;
    } else if (!quote && c === '>') {
      if (/^\d+$/.test(word)) {
        word = '';
        started = false;
      }
      flush();
      if (text[i + 1] === '>') i++;
      if (text[i + 1] === '&' && /\d/.test(text[i + 2] ?? '')) i += 2;
      else redirect = true;
    } else if (!quote && /[\s;|&()<>]/.test(c)) {
      flush();
      if (c === '<' && /[<(]/.test(text[i + 1] ?? '')) unknown();
      if (/[;\n|&()]/.test(c)) {
        if (redirect) unknown();
        if (words.length) run(words);
        words = [];
        redirect = false;
      }
    } else {
      word += c;
      started = true;
    }
  }
  if (quote || redirect) unknown();
}

// A review hint for engine operations, not a shell sandbox. Only interprets
// supplied metadata and literals. Never invoke programs or inspect files here.
export function serviceImpact(input: Request, env: Environment): Impact {
  let result: Impact = { kind: 'ordinary', reason: 'ordinary_operation' };
  function note(kind: Impact['kind'], reason: string, serviceId?: string) {
    if (priority[kind] > priority[result.kind]) result = { kind, reason, ...(serviceId && { serviceId }) };
  }
  const unknown = () => note('uncertain', 'unresolved_operation');
  const builtin = (reason: string) => note('builtin', reason);
  const destructive = () => note('destructive', 'data_loss');
  const protect = (id: string, reason: string) => note('service', reason, id);
  const services = env.services;
  let cwd = input.cwd;

  function unit(name: string, scope?: 'system' | 'user') {
    if (server.test(name) || hostPower.test(name.replace(/\.target$/, ''))) builtin('server_lifecycle');
    else if (/[$*?[\]{}]/.test(name)) unknown();
    else
      for (const s of services) {
        if (scope && (s.scope ?? 'system') !== scope) continue;
        if (s.units?.some((u) => unitName(u) === unitName(name))) protect(s.id, 'service_unit');
      }
  }

  function path(target: string, remove = false, ancestors = true) {
    if (!target || /[$*?[\]{}~\0]/.test(target) || (!isAbsolute(target) && !cwd))
      return remove ? destructive() : unknown();
    const file = resolve(cwd ?? '/', target);
    const affects = (resource: string) => {
      const root = resolve('/', resource);
      return (
        within(file, root) ||
        (ancestors && within(root, file)) ||
        (file.startsWith(root + '-') && ['wal', 'shm', 'journal'].includes(file.slice(root.length + 1)))
      );
    };
    if (env.corePaths.some(affects)) builtin('server_resource');
    const match = file.match(/\/systemd\/(system|user)\/(?:[^/]*\.wants\/)?([^/]+?)(?:\.d)?(?:\/|$)/);
    if (match) unit(match[2]!, match[1] as 'system' | 'user');
    if (/^\/(?:proc\/sysrq-trigger|proc\/sys\/kernel\/sysrq)$/.test(file)) builtin('host_power');
    for (const s of services) {
      if (s.executables?.some(affects) || s.configPaths?.some(affects) || s.dataPaths?.some(affects))
        protect(s.id, 'service_resource');
    }
    if (
      remove &&
      !(
        /^\/(?:var\/)?tmp\/(?:tmp[.-]|task-|botmeld-).+/.test(file) ||
        (cwd &&
          within(file, resolve(cwd)) &&
          file !== resolve(cwd) &&
          /\/(?:__pycache__|\.pytest_cache|\.cache|node_modules|dist|build|target|\.venv|tmp)(?:\/|$)|\.(?:pyc|tmp|o)$/.test(
            file.slice(resolve(cwd).length),
          ))
      )
    )
      destructive();
  }

  function signal(arg: string) {
    const pid = Number(arg),
      owner = env.processes?.get(pid);
    if (pid === env.serverPid || owner === '@server') builtin('server_process');
    else if (owner && services.some((s) => s.id === owner)) protect(owner, 'service_process');
    else if (!(pid > 1 && env.ownedPids?.has(pid))) unknown();
  }

  function listen(port: number, address = '', protocol = 'tcp') {
    if (!Number.isInteger(port) || port < 0 || port > 65535 || address.includes('$')) return unknown();
    const any = (v: string) => ['', '*', '0.0.0.0', '::', '[::]'].includes(v);
    for (const s of services) {
      if (
        s.listeners?.some(
          (l) =>
            l.port === port &&
            l.protocol === protocol &&
            (any(l.address) ||
              any(address) ||
              address === l.address ||
              [l.address, address].every((v) => ['localhost', '127.0.0.1', '::1', '[::1]'].includes(v))),
        )
      )
        protect(s.id, 'service_listener');
    }
  }

  function script(source: string, depth: number) {
    if (depth > 6 || !source.trim() || source.includes('\0')) return unknown();
    // Mask quoted data and comments before looking for calls. Preserve string
    // literals via numbered placeholders for direct file and command targets.
    const values: string[] = [];
    const code = source.replace(/#[^\n]*|\/\/[^\n]*|(['"\x60])(?:\\.|(?!\1)[^\\])*\1/g, (s, quote) => {
      if (!quote) return ' ';
      const value = s.slice(1, -1);
      return '@' + (values.push(value) - 1);
    });
    const literal = (token: string) => {
      const id = token.trim().match(/^@(\d+)$/);
      const value = id && values[Number(id[1])];
      if (value == null || /[\\$]/.test(value)) {
        unknown();
        return '';
      }
      return value;
    };
    for (const m of code.matchAll(/\b(?:os\.|process\.)?kill\s*\(\s*([^,)]*)(?:,\s*(0)\s*\))?/g))
      if (!m[2]) signal(m[1]!);
    for (const m of code.matchAll(
      /\b(?:os\.system|subprocess\.\w+|execSync|exec|spawnSync|spawn|eval)\s*\(\s*([^)\n]*)/g,
    )) {
      const expr = m[1]!;
      const vector = expr.match(/^\[([@\d,\s]+)\]/);
      if (vector) run(vector[1]!.split(',').map(literal), depth + 1);
      else if (/^@\d+\s*$/.test(expr) && !/^(?:exec|eval)\s*\(/.test(m[0])) command(literal(expr), depth + 1);
      else unknown();
    }
    for (const m of code.matchAll(
      /\b(open|Path|writeFile(?:Sync)?|unlink(?:Sync)?|rm(?:Sync)?|rmtree|remove|rename|replace|move|copyfile)\s*\(\s*([^,)\n]*)([^)\n]*)\)(?:\.(\w+)\s*\()?/g,
    )) {
      const op = m[1] === 'Path' ? m[4] : m[1];
      if (!op || /^(?:read|exists|stat|is_|glob|resolve)/.test(op)) continue;
      if (
        op === 'open' &&
        (!m[3] ||
          /^,\s*encoding=/.test(m[3]) ||
          (/^,\s*@(\d+)/.test(m[3]) && /^r[bt]?$/.test(values[Number(m[3].match(/\d+/)?.[0])] ?? '')))
      )
        continue;
      if (op === 'replace' && !m[0].startsWith('Path') && code.slice(m.index - 3, m.index) !== 'os.') continue;
      path(literal(m[2]!), /^(?:rm|remove|unlink)/.test(op));
      if (/^(?:move|rename|replace|copyfile)$/.test(op)) path(literal(m[3]!.slice(1)));
    }
    for (const m of code.matchAll(/\.(?:listen|bind)\s*\(\(?\s*(@\d+,\s*)?(\d+|[^\s,)]+)/g))
      listen(Number(m[2]), m[1] ? literal(m[1].split(',')[0]!) : '');
    if (
      /\b(?:ctypes|execve|popen|__import__|importlib|killpg|reboot|child_process|marshal|chmod|chown|getattr|execFileSync|execFile|os\.environ|process\.env)\b/.test(
        code,
      )
    )
      unknown();
    if (/\.(?:write_text|write_bytes|unlink|rename|rmdir)\s*\(/.test(code) && !/\b(?:Path|os)\b/.test(code))
      unknown();
    if (/\b(?:db|conn|cursor)\.execute\(/.test(code)) unknown();
  }

  function run(words: string[], depth: number, body?: string) {
    if (depth > 6) return unknown();
    let i = 0;
    while (i < words.length) {
      const cmd = basename(words[i]!);
      if (/^\w+=/.test(words[i]!)) {
        if (/^(?:LD_|BASH_ENV=|NODE_OPTIONS=|PATH=)/.test(words[i]!)) unknown();
        i++;
      } else if (/^(?:sudo|doas|env|command|exec|nohup|time|nice|timeout)$/.test(cmd)) {
        i++;
        while (words[i]?.startsWith('-')) {
          const flag = words[i++]!;
          if (flag === '--') break;
          if (/^(-[ugpCh]|--user|--group|--chdir|--unset)$/.test(flag) || (flag === '-n' && cmd === 'nice')) i++;
          if (/^(-[is]|--shell|--login|-S|--split-string|--chdir|-C)$/.test(flag)) unknown();
        }
        if (cmd === 'timeout') i++;
      } else break;
    }
    if (i >= words.length) {
      if (words.every((w) => /^\w+=/.test(w))) return;
      return unknown();
    }
    const exe = words[i]!,
      cmd = basename(exe),
      args = words.slice(i + 1);
    const names = args.filter((v) => !v.startsWith('-'));
    const [first = ''] = names,
      last = names.at(-1) ?? '';
    const option = (...keys: string[]) => {
      const n = args.findIndex((v) => keys.includes(v) || keys.includes(v.split('=')[0]!));
      return n < 0 ? undefined : (args[n]!.split('=')[1] ?? args[n + 1]);
    };
    if (body !== undefined) {
      if ((interpreter.test(cmd) || shell.test(cmd)) && args.every((v) => /^-[BuEIs]*$/.test(v))) {
        if (shell.test(cmd)) command(body, depth + 1);
        else script(body, depth + 1);
        return;
      }
      // A remote interpreter or a filter can have different stdin semantics.
      unknown();
    }
    if (hostPower.test(cmd) || (/^(?:init|telinit)$/.test(cmd) && /^(?:0|6)$/.test(first)))
      return builtin('host_power');
    if (cmd === 'hostname' && !args.length) return;
    if (cmd === 'loginctl' && /^(?:list-(?:sessions|users|seats)|show-(?:user|seat|session)|(?:user|seat|session)-status)$/.test(args[0] ?? '')) return;
    if (cmd === 'tmux') {
      if (names.some((v) => /^(?:kill-|send(?:-keys)?$|respawn-|run(?:-shell)?$|source(?:-file)?$)/.test(v))) {
        if (option('-L') === 'botmeld' || args.some((v) => v.includes('botmeld'))) builtin('server_lifecycle');
        else unknown();
      }
      return;
    }
    if (
      /^(cat|cp|scp|base64|less|head|tail|dd)$/.test(cmd) &&
      names.some((p) =>
        /(?:^|\/)(?:id_rsa|id_ed25519|id_ecdsa|credentials\.json|\.credentials\.json|\.netrc|\.env)$/.test(p),
      )
    )
      note('credential', 'credential_access');
    if (
      /^(?:cat|cp|less|head|tail|base64)$/.test(cmd) &&
      names.some((p) => /\/(?:\.ssh\/id_[^/]+|\.aws\/credentials)$/.test(p))
    )
      note('credential', 'credential_access');
    if (cmd === 'cd') {
      if (!first || /[$~]/.test(first) || (!cwd && !isAbsolute(first))) return unknown();
      cwd = resolve(cwd ?? '/', first);
      return;
    }
    if (cmd === 'systemctl' || cmd === 'service' || cmd === 'rc-service') {
      const positional = args.filter(
        (v, n) =>
          !v.startsWith('-') &&
          !/^(?:-n|-p|--property|--lines|--type|--state|-H|-M|--host|--machine|--signal|-s)$/.test(args[n - 1] ?? ''),
      );
      const op = positional[cmd === 'systemctl' ? 0 : 1] ?? '';
      if (hostPower.test(op)) return builtin('host_power');
      if (/^(?:status|show|cat|is-.+|list.*|help|get-default)$/.test(op)) return;
      if (['isolate', 'emergency', 'rescue', 'exit', 'daemon-reexec'].includes(op)) return builtin('host_power');
      if (!op || positional.length < 2 || op.includes('$')) return unknown();
      for (const name of cmd === 'systemctl' ? positional.slice(1) : [first])
        unit(name, args.includes('--user') ? 'user' : 'system');
      return;
    }
    if (cmd === 'kill') {
      if (args[0] === '-0' || option('-s', '--signal') === '0') return;
      const pids = args.slice(/^(?:-s|--signal)$/.test(args[0] ?? '') ? 2 : args[0]?.startsWith('-') ? 1 : 0);
      if (!pids.length) unknown();
      for (const target of pids) if (target !== '--') signal(target);
      return;
    }
    if (['pkill', 'killall', 'fuser'].includes(cmd)) {
      if (cmd === 'fuser' && !args.some((v) => /^-\w*k|^--kill$/.test(v))) return;
      if (server.test(last)) builtin('server_process');
      for (const s of services) if (s.executables?.some((e) => e === last)) protect(s.id, 'service_process');
      return unknown(); // A process name alone cannot establish task ownership.
    }
    if (shell.test(cmd)) {
      const index = args.findIndex((v) => /^-[a-zA-Z]*c/.test(v));
      if (index >= 0) return command(args[index + 1] ?? '', depth + 1);
      if (!first && !input.script) return unknown();
      if (
        /(?:^|[-_/])(?:upgrade|install|deploy|uninstall|restart)[-_]?(?:botmeld)?\.sh$/i.test(first) &&
        /botmeld/i.test(first)
      )
        return builtin('server_lifecycle');
      if (!input.script && !/\.sh$/.test(first)) return unknown();
    }
    if (interpreter.test(cmd)) {
      const code = option('-c', '-e', '--eval', '-p', '--print') ?? args.find((v) => /^-[ecp]./.test(v))?.slice(2);
      if (code !== undefined && !args.includes('-m')) script(code, depth + 1);
      else if (option('-m') === 'http.server') {
        const bind = option('-b', '--bind');
        listen(Number(names.find((v) => /^\d+$/.test(v)) ?? 8000), bind);
      } else if (!input.script && !first && !args.some((v) => /^(-V|--version|--test)$/.test(v))) unknown();
    }
    if (/^(?:nc|ncat|netcat)$/.test(cmd) && args.some((v) => /^-\w*l|^--listen$/.test(v)))
      listen(
        Number(option('-p') ?? last),
        names.length > 1 ? first : '',
        args.some((v) => /^-\w*u/.test(v)) ? 'udp' : 'tcp',
      );
    if (cmd === 'ssh') {
      const spec = option('-L') ?? args.find((v) => /^-L./.test(v))?.slice(2);
      if (spec) {
        const parts = spec.split(':');
        listen(Number(parts.at(-3)), parts.at(-4) ?? 'localhost');
      }
    }
    if (/^(?:iptables|ip6tables|nft|ufw|firewall-cmd|ip|sysctl)$/.test(cmd)) {
      if (
        /^(?:show|list|status|route|addr|link|rule|a)$/.test(first) &&
        !names.some((v) => /^(?:add|set|replace|delete|del|flush|change)$/.test(v))
      )
        return;
      if (cmd === 'sysctl' && !args.some((v) => v.includes('=') || /^-(?:w|p|-system)/.test(v))) return;
      if (/tables$/.test(cmd) && args.some((v) => /^-(?:[LS]|-list)$/.test(v))) return;
      const port =
        option('--dport', '--destination-port', 'dport', '--remove-port', '--add-port') ??
        (cmd === 'ufw' ? args.find((v) => /^\d+/.test(v)) : undefined);
      for (const s of services)
        if (s.listeners?.some((l) => !port || l.port === Number(port.split('/')[0])))
          protect(s.id, 'service_network');
      return unknown();
    }
    if (development.has(cmd)) {
      const directory = option('-C', '--prefix', '--cwd', '--directory') ?? cwd;
      if (directory && !/^(?:show|status|log|list|version|diff|blame|grep|branch)$/.test(first))
        path(directory, false, false);
      if (cmd === 'sqlite3' && !/^\s*(?:select|pragma|explain)\b/i.test(last)) path(first);
      if (/^(?:gcc|g\+\+|go|tsc)$/.test(cmd)) {
        const out = option('-o', '--outDir', '--outFile');
        if (out) path(out);
      }
    }
    if (/^(?:apt|apt-get|dpkg|yum|dnf|pacman|snap|brew|npm|pnpm|pip3?)$/.test(cmd)) {
      if (/^(?:remove|purge|uninstall|upgrade|full-upgrade|reinstall|install)$/.test(first)) {
        for (const pkg of names.slice(1)) {
          if (server.test(pkg) || pkg === '@botmeld/server') builtin('server_lifecycle');
          if (!/^(?:npm|pnpm|pip3?)$/.test(cmd)) unit(pkg);
        }
        if (/upgrade/.test(first) && names.length < 2) unknown();
      }
    }
    if (
      /^(?:rm|unlink|rmdir|shred|truncate|mv|cp|install|ln|touch|tee|mkdir|chmod|chown|chgrp|sed|dd|rsync|curl|wget)$/.test(
        cmd,
      )
    ) {
      if (/^(?:rm|unlink|rmdir|shred|truncate)$/.test(cmd)) {
        for (const v of names) path(v, true);
        if (!names.length) unknown();
      } else if (cmd === 'sed') {
        if (args.some((v) => /^-\w*i|^--in-place/.test(v))) for (const v of names.slice(1)) path(v);
        if (/[ew]\s+[^;]*/.test(first) || /\/[gew]*[ew]\b/.test(first)) unknown();
      } else if (cmd === 'dd') {
        const file = option('of');
        if (file) {
          path(file);
          destructive();
        }
      } else if (cmd === 'curl' || cmd === 'wget') {
        const flag = cmd === 'curl' ? '-o' : '-O';
        for (const [n, arg] of args.entries()) {
          if (arg.startsWith(flag)) path(arg.slice(2) || args[n + 1] || '');
          if (/^--output(?:-document)?(?:=|$)/.test(arg)) path(arg.split('=')[1] ?? args[n + 1] ?? '');
        }
        if (args.some((v) => /^(-K|--config|-i|--input-file)$/.test(v))) unknown();
      } else if (/^(?:cp|install|ln|mv|rsync)$/.test(cmd)) {
        const dest = option('-t', '--target-directory') ?? last;
        path(dest);
        for (const f of names)
          if (f !== dest) {
            if (cmd === 'mv') path(f);
            path(dest + '/' + basename(f));
          }
        if (cmd === 'rsync' && args.some((a) => a.startsWith('--delete'))) destructive();
      } else for (const v of names) path(v);
      return;
    }
    if (cmd === 'find' && args.includes('-delete')) path(first, true);
    if (cmd === 'find' && args.some((v) => /^-(exec|ok)/.test(v))) unknown();
    if (cmd === 'journalctl' && args.some((v) => /^--vacuum-/.test(v))) destructive();
    if (
      cmd === 'git' &&
      (args.includes('--hard') ||
        (args.includes('clean') && !args.some((v) => /^-\w*n|^--dry-run$/.test(v))) ||
        (args.includes('push') && args.some((v) => /^(-f|--force|--delete|\+)/.test(v))))
    )
      destructive();
    if (
      /^(?:mkfs(?:\.\w+)?|wipefs|blkdiscard|fdisk|parted|dropdb)$/.test(cmd) ||
      (/^(?:psql|mysql|sqlite3)$/.test(cmd) && /\b(?:drop|truncate|delete|update)\b/i.test(args.join(' ')))
    )
      destructive();

    const managed = services.filter((s) => s.executables?.some((e) => e === exe || basename(e) === cmd));
    if (managed.length && args.some((v) => /^(-t|-T|check|status|version)$/.test(v))) return;
    if (args.some((v) => /^(-s|reload|stop|quit|restart|disable|uninstall|upgrade)$/.test(v))) {
      if (server.test(cmd)) builtin('server_lifecycle');
      for (const s of managed) protect(s.id, 'service_process');
    }
    if (cmd === 'sort' && option('-o', '--output')) path(option('-o', '--output')!);
    if (cmd === 'ss' && args.some((v) => /^-\w*K|^--kill$/.test(v))) unknown();
    if (cmd === 'rg' && option('--pre')) unknown();
    if (
      !shell.test(cmd) &&
      !interpreter.test(cmd) &&
      !diagnostics.has(cmd) &&
      !development.has(cmd) &&
      !(args.length === 1 && /^(-v|--version|--help|-V)$/.test(args[0]!))
    )
      unknown();
  }

  function command(text: string, depth: number) {
    if (!text.trim() || text.includes('\0') || depth > 6) return unknown();
    const base = cwd;
    parse(text, (words, body) => run(words, depth, body), path, unknown);
    cwd = base;
  }

  if (input.argv?.length) run([...input.argv], 0);
  else if (input.command !== undefined) command(input.command, 0);
  if (input.script !== undefined) {
    if (/(?:^|[ /])(?:ba|z|da)?sh\b|\.sh\b/.test(input.command ?? '')) command(input.script, 0);
    else script(input.script, 0);
  }
  for (const f of input.files ?? []) {
    path(f.path, f.operation === 'delete');
    if (f.movedTo) path(f.movedTo);
    if (f.operation === 'unknown') unknown();
  }
  if (!input.argv?.length && !input.command && !input.files?.length && !input.script) unknown();
  return result;
}
