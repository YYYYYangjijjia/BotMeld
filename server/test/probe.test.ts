import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { leaf, probeRoot } from '../scripts/probe.ts';

test('live test cleanup refuses another working directory, a moved or pinned thread, or any family', () => {
  assert.throws(() => probeRoot('../invalid'), /bad_test_label/);
  const index = new DatabaseSync(':memory:');
  try {
    index.exec(`CREATE TABLE threads(
      id TEXT PRIMARY KEY, rollout_path TEXT, cwd TEXT,
      archived INTEGER DEFAULT 0, is_pinned INTEGER DEFAULT 0,
      thread_section_id TEXT, attached_thread_parent_id TEXT
    );
    CREATE TABLE thread_spawn_edges(parent_thread_id TEXT, child_thread_id TEXT);
    INSERT INTO threads(id, rollout_path, cwd) VALUES ('probe', 'owned-file', 'fresh-directory');`);
    const allowed = () => leaf(index, 'probe', 'owned-file', 'fresh-directory');
    assert.ok(allowed());
    assert.equal(leaf(index, 'another', 'owned-file', 'fresh-directory'), false);
    assert.equal(leaf(index, 'probe', 'other-file', 'fresh-directory'), false);
    assert.equal(leaf(index, 'probe', 'owned-file', 'fresh-directory-also'), false);
    for (const change of [
      'UPDATE threads SET is_pinned=1',
      'UPDATE threads SET archived=1',
      "UPDATE threads SET thread_section_id='user-list'",
      "UPDATE threads SET attached_thread_parent_id='parent'",
      "INSERT INTO threads(id, attached_thread_parent_id) VALUES('attached','probe')",
      "INSERT INTO thread_spawn_edges VALUES('probe','child')",
      "INSERT INTO thread_spawn_edges VALUES('parent','probe')",
    ]) {
      index.exec('BEGIN');
      index.exec(change);
      assert.equal(allowed(), false);
      index.exec('ROLLBACK');
    }
    assert.ok(allowed());
  } finally {
    index.close();
  }
});
