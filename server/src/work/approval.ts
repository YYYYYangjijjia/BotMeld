import { lstatSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import type { Decision } from '../codex/events.ts';
import { displayable } from '../repositories/paths.ts';

export type Approval = Extract<Decision, { kind: 'approval' }>;

// Keep the full command through review, including long inline analysis scripts.
export const maxManagedCommand = 32_768;

// This deliberately recognizes a small, literal shell language. Never normalize
// an unrecognized fragment into a known command or execute it to inspect it.
function local(cwd: string, name: string, kind: 'list' | 'read' | 'add' | 'update') {
  if (!name || name.includes('\0') || name.split('/').includes('..')) return false;
  const path = relative(cwd, resolve(cwd, name));
  if (!path) return kind === 'list';
  if (path === '..' || path.startsWith('../')) return false;
  let dir = cwd;
  const parts = path.split('/');
  for (const [i, part] of parts.entries()) {
    if (!displayable(part)) return false;
    dir = resolve(dir, part);
    const st = lstatSync(dir, { throwIfNoEntry: false });
    if (i === parts.length - 1) {
      if (!st) return kind === 'add';
      if (st.isDirectory()) return kind === 'list';
      return kind !== 'add' && st.isFile() && st.nlink === 1;
    }
    if (!st?.isDirectory()) return false;
  }
  return false;
}

function inspection(cwd: string, fragment: string) {
  const line = fragment.trim();
  if (!line || !/^[a-zA-Z0-9_./\- \p{L}\p{N}]+$/u.test(line)) return false;
  const [bin, ...args] = line.split(/ +/);
  const name = bin!.replace(/^\/(usr\/)?bin\//, '');
  if (['pwd', 'hostname', 'whoami', 'nproc'].includes(name)) return !args.length;
  if (name === 'uname') return args.every(v => /^-[asnrvmpio]+$/.test(v));
  if (name === 'id') return args.every(v => /^-[ugGn]+$/.test(v));
  if (name === 'find') {
    // Only list names within explicit roots, never follow links or run actions.
    while (args.length && !args[0]!.startsWith('-')) {
      if (!local(cwd, args.shift()!, 'list')) return false;
    }
    return /^(?:-maxdepth [1-9] )?(?:-type [fd] )?-print$/.test(args.join(' '));
  }
  if (name === 'ls' || name === 'wc') {
    const flag = name === 'ls' ? /^-[laAhtrSd1]+$/ : /^-[clwmL]+$/;
    while (args[0] && flag.test(args[0])) args.shift();
  } else if (name === 'head' || name === 'tail') {
    if (args[0] === '-n') args.shift();
    if (/^-?\d{1,5}$/.test(args[0] ?? '')) args.shift();
  } else if (name !== 'cat' && name !== 'stat') return false;
  return (name === 'ls' || !!args.length) &&
    args.every(v => !v.startsWith('-') && local(cwd, v, name === 'ls' ? 'list' : 'read'));
}

// A project preference is consent to run code, not a reason to suppress
// explicit signs of destructive, privileged or credential-related activity.
// This is a veto, not a sandbox or a claim that arbitrary scripts are safe.
export function needsHuman(command: string) {
  return [
    /\b(?:sudo|su|doas|rm|rmdir|unlink|shred|mkfs|wipefs|dd|truncate|chown|chmod|setfacl|shutdown|reboot|poweroff|systemctl|kill(?:all)?|pkill|iptables|nft|ufw|passwd|usermod|mount|umount|chroot|visudo)\b/i,
    /\bgit\s+(?:reset|clean|push)\b|\b(?:DROP|TRUNCATE)\s+(TABLE|DATABASE)\b|\b(?:remove|rmtree|removeSync|rmSync|unlinkSync|exec|eval)\b|-(?:delete|exec)\b/i,
    /\.(?:ssh|gnupg|aws|env|codex|config|claude)\b|private[_-]?key|access[_-]?token|api[_-]?key|password|secret|credentials?|authorized_keys|id_rsa|id_ed25519|authorization:|bearer\s/i,
    /\/(?:etc\/(?!os-release\b)|root\/|proc\/(?:self|\d+)\/|sys\/|dev\/(?:sd|vd|nvme|mem))|(?:curl|wget)\b[^|]*\|\s*(?:bash|sh)\b|\x00/i,
  ].some(pattern => pattern.test(command));
}

export function ordinaryAccess(cwd: string, request: Approval) {
  if (request.operation === 'file') {
    return !!request.files?.length && request.files.every(f =>
      !f.movedTo && (f.operation === 'add' || f.operation === 'update') && local(cwd, f.path, f.operation));
  }
  const text = request.command;
  if (!text || text.length > 8192 || /[^\S ]/u.test(text)) return false;
  const parts = text.split(/&&|;|\|/);
  return parts.length <= 12 && parts.every(v => inspection(cwd, v));
}

// An eligible script still needs a fresh decision by the assigning Bot.
// Never route arbitrary shell, inline code, installs or external paths here.
export function projectRun(cwd: string, command: string) {
  if (command.length > 1024 || !/^[\w./ \p{L}\p{N}\p{M}-]+$/u.test(command)) return false;
  const [bin, ...args] = command.trim().split(/ +/);
  const tail = args.join(' ');
  if (['npm','pnpm','yarn','bun'].includes(bin!))
    return /^(run )?(test|build|check|lint|verify)(:[\w-]+)?$/.test(tail) && local(cwd, 'package.json', 'read');
  if (bin === 'make') return /^(test|check|build)$/.test(tail) && local(cwd, 'Makefile', 'read');
  if (bin === 'cargo') return /^(test|check|build)$/.test(tail) && local(cwd, 'Cargo.toml', 'read');
  if (bin === 'go') return /^(test|build) \.\/\.\.\.$/.test(tail) && local(cwd, 'go.mod', 'read');
  if (bin === 'python' || bin === 'python3') {
    if (tail === '-m pytest' || tail === '-m pytest -q') return true;
    if (!args[0]?.endsWith('.py')) return false;
  } else if (bin === 'node') {
    if (tail === '--test') return true;
    if (!/\.[cm]?js$/.test(args[0] ?? '')) return false;
  } else if (bin === 'pytest') {
    if (!tail || tail === '-q') return true;
  } else return false;
  return args.length === 1 && !tail.startsWith('-') && local(cwd, tail, 'read');
}
