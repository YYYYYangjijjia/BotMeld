// Also works before the first upgrade to a Server with maintenance mode.
// Open the existing database directly. Constructing a Store would run migrations.
import { DatabaseSync } from 'node:sqlite';
import { lstatSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';

export function inspectUpgrade(root: string) {
  const file = join(root, 'server.sqlite');
  const dir = lstatSync(root),
    state = lstatSync(file);
  if (
    !isAbsolute(root) ||
    !dir.isDirectory() ||
    !state.isFile() ||
    state.nlink !== 1 ||
    realpathSync(file) !== file ||
    [dir, state].some((s) => s.uid !== process.getuid?.() || (s.mode & 0o077) !== 0)
  )
    throw Error('private_database_required');
  const db = new DatabaseSync(file, { readOnly: true, allowExtension: false });
  try {
    db.exec('PRAGMA query_only=ON; BEGIN');
    const count = (sql: string) => Number(db.prepare(sql).get()?.n ?? 0);
    const has = (name: string) =>
      db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(name);
    const sessions = (condition: string) => count('SELECT count(*) n FROM sessions WHERE ' + condition);
    const foreground = sessions(
      "json_extract(state,'$.active') IS NOT NULL OR json_extract(state,'$.background') IS NOT NULL OR json_extract(state,'$.flight') IS NOT NULL",
    );
    const queued = count("SELECT sum(json_array_length(state,'$.queue')) n FROM sessions");
    const decisions = sessions(
      "json_array_length(state,'$.followups')>0 OR json_array_length(state,'$.active.questions')>0",
    );
    const commands = count('SELECT count(*) n FROM commands WHERE outcome IS NULL');
    const native = has('native_receipts') ? count('SELECT count(*) n FROM native_receipts WHERE done=0') : 0;
    const jobs = has('work_jobs') ? count('SELECT count(*) n FROM work_jobs WHERE pending=1') : 0;
    const outstanding = has('work_jobs')
      ? count(
          "SELECT count(*) n FROM work_jobs WHERE pending=1 AND json_extract(data,'$.status') IN ('starting','unknown')",
        )
      : 0;
    const tasks = db
      .prepare("SELECT number,json_extract(data,'$.status') status FROM tasks WHERE open=1 ORDER BY seq DESC")
      .all();
    // No readiness promise. A live process can admit new work after the snapshot.
    return {
      blocked: !!(foreground || decisions || native || commands || outstanding || queued),
      foreground,
      queued,
      decisions,
      commands,
      native,
      jobs,
      outstanding,
      tasks: tasks.map((row) => ({ number: Number(row.number), status: String(row.status) })),
    };
  } finally {
    db.close();
  }
}

if (import.meta.main) {
  try {
    const result = inspectUpgrade(
      process.env.BOTMELD_STATE_DIR ?? join(homedir(), '.local', 'state', 'botmeld'),
    );
    console.log(JSON.stringify(result));
    if (result.blocked) process.exitCode = 2;
  } catch (err) {
    if (err instanceof Error && 'errcode' in err && err.errcode === 5) {
      console.log(JSON.stringify({ blocked: true, reason: 'database_in_use' }));
      process.exitCode = 2;
    } else {
      console.error('无法核对现有私有数据库。请检查服务账户、状态目录及数据库版本。');
      process.exitCode = 1;
    }
  }
}
