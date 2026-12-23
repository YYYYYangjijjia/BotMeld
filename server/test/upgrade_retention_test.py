import hashlib
import json
import os
from pathlib import Path
import shutil
import sqlite3
import subprocess
import sys
import tarfile
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
import upgrade_retention as u


def row(n, month='2025-02', previous='0.4.1', version='0.4.2'):
    return dict(verifiedAt=n, month=month, name=str(n), previous=previous, version=version)


class Retention(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.base = Path(tmp.name)
        self.root = self.base / 'runs'
        self.root.mkdir(mode=0o700)
        self.external = self.base / 'external'
        self.external.mkdir()
        (self.external / 'keep').write_text('untouched')
        # Use only test files. The host may restrict /proc in its test container.
        busy = patch.object(u, 'references', return_value=set())
        self.addCleanup(busy.stop)
        self.busy = busy.start()

    def snapshot(self, n, instance='sample', success=True):
        d = self.root / f'upgrade-v042-202501{n:02}-abc'
        d.mkdir(mode=0o700)
        for sub in ('state', 'workspace', 'server/src', 'shared', 'services'):
            (d / sub).mkdir(parents=True)
        for name in ('ssh.json', 'service.private', 'desktop.env', 'job-nodes.json', 'verification.md'):
            (d / name).write_text('{}')
        (d / 'shared/asset.txt').write_text('asset')
        for name in ('package.json', 'package-lock.json'):
            (d / 'server' / name).write_text('{"name":"@botmeld/server","version":"0.4.1"}')
        (d / 'server/src/main.ts').write_text('throw Error("must never run")')
        with tarfile.open(d / 'source.tar', 'w') as archive:
            for name in ('server', 'shared'):
                archive.add(d / name, arcname=name)
        (d / 'server/node_modules').symlink_to(self.external)
        db = sqlite3.connect(d / 'state/server.sqlite')
        db.execute('CREATE TABLE meta(key,value)')
        db.execute("INSERT INTO meta VALUES('instance',?)", (instance,))
        for table in ('devices', 'members', 'sessions', 'messages'):
            db.execute(f'CREATE TABLE {table}(id)')
        db.commit()
        db.close()
        if success:
            u.record(d, '0.4.1', '0.4.2', u.datetime.now(u.timezone.utc))
        return d

    def test_union_and_months_are_based_on_usable_points(self):
        rows = [row(7), row(1,'2024-12'), row(3,'2024-12'), row(6), row(5),
                row(2,version='0.4.0'), row(4,previous='0.4.0'), row(8), row(0)]
        u.policy(rows, '5')
        self.assertEqual({r['name'] for r in rows if not r['keep']}, {'0','1'})
        self.assertEqual([r['name'] for r in rows if 'recent' in r['keep']], ['7','6','8'])
        self.assertEqual({r['name'] for r in rows if 'month' in r['keep']}, {'3','8'})

    def test_preview_confirm_apply_repeat_and_no_follow(self):
        old, *_, current = [self.snapshot(i) for i in range(1, 5)]
        outside = self.root / 'published'
        outside.mkdir()
        link = self.root / 'upgrade-v041-20241231-link'
        link.symlink_to(self.external)
        with u.locked(self.root) as fd:
            data = u.plan(self.root, current.name)
            self.assertTrue(data['ready'])
            self.assertEqual([r['name'] for r in data['snapshots'] if not r['keep']], [old.name])
            self.assertTrue(old.exists())
            with self.assertRaises(ValueError):
                u.apply(self.root, fd, data, 'wrong')
            u.apply(self.root, fd, data, u.digest(data))
            self.assertFalse(old.exists())
            self.assertTrue(link.is_symlink() and outside.exists() and (self.external / 'keep').exists())
            self.assertTrue(all(r['keep'] for r in u.plan(self.root, current.name)['snapshots']))

    def test_pending_newer_incomplete_and_insufficient_points_block_cleanup(self):
        a, b, c, d = [self.snapshot(i) for i in range(1, 5)]
        self.assertFalse(u.plan(self.root, c.name)['ready'])
        (b / 'state/server.sqlite').write_text('changed')
        (c / 'verification.md').unlink()
        self.assertFalse(u.plan(self.root, d.name)['ready'])
        self.snapshot(5)
        e = self.snapshot(6)
        self.assertTrue(u.plan(self.root, e.name)['ready'])
        newer = self.snapshot(7, success=False)
        for name in (newer.name, e.name):
            data = u.plan(self.root, name)
            self.assertFalse(data['ready'])
            self.assertTrue(all(r['keep'] for r in data['snapshots']))
        self.assertTrue(a.exists())

    def test_exclusions_and_foreign_instance_do_not_reduce_recent_count(self):
        for n, marker in enumerate(sorted(u.MARKERS), 1):
            (self.snapshot(n) / marker).touch()
        (self.snapshot(7) / 'unknown').touch()
        self.snapshot(8, instance='other')
        self.snapshot(9, success=False)
        self.busy.return_value = {self.snapshot(10).name}
        old = self.snapshot(11)
        self.snapshot(12)
        self.snapshot(13)
        current = self.snapshot(14)
        data = u.plan(self.root, current.name)
        self.assertEqual([r['name'] for r in data['snapshots'] if not r['keep']], [old.name])
        self.assertNotIn('other', json.dumps(data))

    def test_recheck_active_target_and_retained_source(self):
        a, b, c, d = [self.snapshot(i) for i in range(1, 5)]
        with u.locked(self.root) as fd:
            data = u.plan(self.root, d.name)
            self.busy.return_value = {a.name}
            with self.assertRaisesRegex(ValueError, 'in use'):
                u.apply(self.root, fd, data, u.digest(data))
            self.busy.return_value = set()
            (b / 'server/src/main.ts').write_text('updated')
            with self.assertRaisesRegex(ValueError, 'preview changed'):
                u.apply(self.root, fd, data, u.digest(data))
        self.assertTrue(a.exists())

    def test_missing_config_bad_db_and_changed_source_cannot_be_recorded(self):
        for i, name in enumerate(('desktop.env', 'state/server.sqlite', 'server/src/main.ts'), 1):
            d = self.snapshot(i, success=False)
            (d / name).write_bytes(b'')
            with self.assertRaises((ValueError, sqlite3.Error)):
                u.record(d, '0.4.1', '0.4.2', u.datetime.now(u.timezone.utc))

    @unittest.skipUnless(shutil.which('zstd'), 'zstd unavailable')
    def test_compressed_snapshot_uses_final_checksum_list_and_rejects_tampering(self):
        d = self.snapshot(1, success=False)
        before = 'before-stop-123.sqlite.zst'
        (d / 'before-stop.sqlite.zst').write_text('stale attempt')
        subprocess.run(['zstd','-q',d/'state/server.sqlite','-o',d/before],check=True)
        archive = 'state-workspace.tar.zst'
        subprocess.run(['tar','--zstd','-cf',d/archive,'-C',d,'state','workspace'],check=True)
        for sub in ('state', 'workspace'):
            shutil.rmtree(d / sub)
        (d/'SHA256SUMS').write_text(''.join(
            hashlib.sha256((d / name).read_bytes()).hexdigest()+'  '+name+'\n'
            for name in (archive, before, 'source.tar')))
        self.assertEqual(u.verify(d, '0.4.1'), 'sample')
        (d / archive).write_bytes(b'truncated')
        with self.assertRaisesRegex(ValueError, 'checksum'):
            u.verify(d, '0.4.1')


if __name__ == '__main__':
    unittest.main()
