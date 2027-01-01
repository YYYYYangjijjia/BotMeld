// Operate only on the optional, static method overlay, never on user revisions.
import {
  closeSync,
  existsSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { distribution, method, methodFile, readDistribution } from '../src/methods.ts';
import { Fault } from '../src/common.ts';

const [op, root, ...files] = process.argv.slice(2);
if (!root || !['check', 'install', 'undo'].includes(op!) || (op === 'undo') === !!files.length)
  throw new Error('methods.ts check|install <state-directory> SKILL.md ... or undo <state-directory>');
const path = join(root, 'skills', methodFile);
const previous = path + '.previous';
const lock = path + '.lock';
const fd = openSync(lock, 'wx', 0o600);
function replace(target: string, value: string[]) {
  const tmp = target + '.new-' + process.pid;
  writeFileSync(tmp, JSON.stringify(value), { flag: 'wx', mode: 0o600 });
  renameSync(tmp, target);
}
try {
  const current = readDistribution(path);
  const active = distribution(current);
  let next: string[];
  if (op === 'undo') {
    if (!existsSync(previous)) throw new Fault('no_backup');
    next = readDistribution(previous);
  } else {
    const updates = files.map((file) => method(readFileSync(file, 'utf8')));
    for (const entry of updates)
      if ((active.get(entry.skillId)?.version ?? 0) >= entry.version) throw new Fault('stale_method', 409);
    next = [
      ...current.filter((text) => !updates.some((u) => u.skillId === method(text).skillId)),
      ...updates.map((u) => u.content),
    ];
  }
  const catalog = distribution(next);
  if (op !== 'check') {
    replace(previous, current);
    replace(path, next);
  }
  for (const item of catalog.values()) console.log(item.skillId, item.version);
} finally {
  closeSync(fd);
  unlinkSync(lock);
}
