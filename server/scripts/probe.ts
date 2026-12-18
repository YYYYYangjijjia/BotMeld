// Live tests only. Cleanup takes IDs from this run's new threads or its fresh
// database. Never enumerate a user's history, guess by title or resume a thread.
import { existsSync, lstatSync, mkdtempSync, realpathSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { codeOf, Fault, object, string } from '../src/common.ts';
import { Host, codexEnvironment } from '../src/codex/host.ts';
import { Wire } from '../src/codex/wire.ts';
import { writerState } from '../src/native/codex.ts';

// thread/delete can also delete descendants. The protocol cannot attest that
// the thread has none. Only delete with a matching leaf in the local index.
// This code never writes the native database, even on older Codex versions.
export function leaf(index: DatabaseSync, id: string, path: string, cwd: string) {
  const row = index
    .prepare(
      `SELECT 1 FROM threads
    WHERE id=? AND rollout_path=? AND cwd=? AND archived=0 AND is_pinned=0
    AND thread_section_id IS NULL AND attached_thread_parent_id IS NULL
    AND NOT EXISTS(SELECT 1 FROM threads WHERE attached_thread_parent_id=?)
    AND NOT EXISTS(SELECT 1 FROM thread_spawn_edges WHERE parent_thread_id=? OR child_thread_id=?)`,
    )
    .get(id, path, cwd, id, id, id);
  return !!row;
}

export function probeRoot(label: string) {
  if (!/^[a-z-]+$/.test(label)) throw new Fault('bad_test_label');
  const since = Math.floor(Date.now() / 1000);
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'botmeld-' + label + '-'));
  const original = lstatSync(root);
  const home = realpathSync(process.env.CODEX_HOME || join(homedir(), '.codex'));
  async function discard(wire: Pick<Wire, 'request'>, threadId: string) {
    const dir = lstatSync(root);
    if (
      !dir.isDirectory() ||
      dir.uid !== process.getuid!() ||
      dir.mode & 0o077 ||
      dir.dev !== original.dev ||
      dir.ino !== original.ino
    )
      throw new Fault('test_root_changed');
    const t = object(object(await wire.request('thread/read', { threadId })).thread);
    const path = string(t.path);
    const cwd = string(t.cwd);
    if (
      t.id !== threadId ||
      !/^[a-zA-Z0-9-]+$/.test(threadId) ||
      typeof t.createdAt !== 'number' ||
      t.createdAt < since ||
      (cwd !== root && !cwd.startsWith(root + sep)) ||
      realpathSync(cwd) !== cwd ||
      t.parentThreadId ||
      t.forkedFromId ||
      t.attachedToThreadId ||
      t.section ||
      !['idle', 'notLoaded'].includes(string(object(t.status).type)) ||
      !path.startsWith(join(home, 'sessions') + sep) ||
      !path.endsWith('-' + threadId + '.jsonl') ||
      realpathSync(path) !== path ||
      !lstatSync(path).isFile() ||
      lstatSync(path).uid !== dir.uid
    )
      throw new Fault('unverified_test_thread');
    const { known, foreign } = writerState(new Set([path]));
    if (!known || foreign.size) throw new Fault('test_thread_in_use');
    const db = new DatabaseSync(join(home, 'state_5.sqlite'), { readOnly: true });
    try {
      if (!leaf(db, threadId, path, cwd)) throw new Fault('test_thread_changed');
      try {
        await wire.request('thread/delete', { threadId });
      } catch (e) {
        if (codeOf(e) !== 'unsupported_method') throw e;
        await wire.request('thread/archive', { threadId });
        console.warn('Deletion unavailable. The verified test thread was archived.');
        return;
      }
      if (existsSync(path) || db.prepare('SELECT 1 FROM threads WHERE id=?').get(threadId))
        throw new Fault('test_thread_retained');
    } finally {
      db.close();
    }
  }
  async function cleanup(ids: Iterable<string | undefined>) {
    const own = new Set([...ids].filter((id): id is string => !!id));
    if (!own.size) return;
    const host = new Host({
      bin: 'codex',
      args: ['app-server', '--stdio'],
      cwd: root,
      env: codexEnvironment(),
    });
    const wire: Wire = new Wire(
      host.child,
      (_method, _data, id) => {
        if (id !== undefined) wire.decline(id);
      },
      () => {},
    );
    try {
      await wire.request('initialize', {
        clientInfo: { name: 'botmeld_test_cleanup', version: '1.0' },
        capabilities: { experimentalApi: true },
      });
      wire.notify('initialized');
      let failed = 0;
      for (const id of own) {
        try {
          await discard(wire, id);
        } catch (e) {
          console.error('Kept an unverified test thread', codeOf(e));
          failed++;
        }
      }
      if (failed) throw new Fault('test_cleanup_incomplete');
      console.log('PASS  verified test thread cleanup', own.size);
    } finally {
      wire.end();
      await host.close();
    }
  }
  return { root, cleanup };
}
