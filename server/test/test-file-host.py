"""Exercises only synthetic projects and the exact stdin transport. No SSH."""
import base64
import fcntl
import hashlib
import json
import mmap
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


source = Path(__file__).with_name("file-host.py")
if not source.exists():
    source = Path(__file__).resolve().parents[1] / "src/work/file-host.py"


class RemoteFiles(unittest.TestCase):
    def call(self, action, prefix="", **kw):
        body = {"root": "disk/Project", "action": action, **kw}
        prefix = f"Path.home = staticmethod(lambda: Path({self.home!r}))\n" + prefix
        encoded = base64.b64encode(json.dumps(body).encode()).decode()
        program = source.read_text() + "\n" + prefix + f"\nhandle(json.loads(base64.b64decode('{encoded}')))\n"
        result = subprocess.run([sys.executable, "-I", "-B", "-"], input=program,
                                capture_output=True, text=True, timeout=10, check=True)
        self.assertEqual(result.stderr, "")
        return json.loads(result.stdout)

    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.home = temp.name
        self.root = Path(self.home, "disk/Project")
        self.root.mkdir(parents=True)
        probe = self.call("probe")
        self.assertEqual(probe["root"], str(self.root))
        self.assertTrue(probe["writable"])
        self.assertGreater(probe["freeBytes"], 0)
        self.identity = probe["hostIdentity"]

    def inspect(self, *names, **kw):
        return self.call("inspect", files=[{"name": n} for n in names], **kw)["items"]

    def delete(self, items, **kw):
        return self.call("delete", identity=self.identity, files=items, **kw)

    def test_exact_shards_and_partial_failures(self):
        folder = self.root / "models"
        folder.mkdir()
        names = [f"shard-{i:05d}-of-00013.bin" for i in range(1, 14)]
        for name in names + ["config.json", "index.json"]:
            (folder / name).write_bytes(name.encode())
        items = self.inspect(*names, path=f"{folder}/")
        self.assertEqual(len(items), 13)
        for item in items:
            self.assertEqual(item["sha256"], hashlib.sha256(item["name"].encode()).hexdigest())
            self.assertIs(item["busy"], False)
            self.assertGreaterEqual(item["allocated"], item["bytes"])
        (folder / names[1]).write_text("changed")
        (folder / names[2]).unlink()
        items[3]["sha256"] = "a" * 64
        items[4]["bytes"] += 1
        os.link(folder / names[5], folder / "alias")
        result = self.delete(items, path="models")
        self.assertIn("freeAfter", result)
        outcomes = result["items"]
        self.assertEqual(sum(bool(i.get("deleted")) for i in outcomes), 8)
        self.assertEqual([i["error"] for i in outcomes[1:6]],
                         ["remote_changed", "remote_missing", "remote_changed", "remote_changed", "remote_unsafe"])
        self.assertEqual(outcomes[5]["links"], 2)
        self.assertEqual({f.name for f in folder.iterdir()},
                         {"config.json", "index.json", "alias", names[1], *names[3:6]})
        self.assertEqual(self.delete([items[0]], path="models")["items"][0]["error"], "remote_missing")

    def test_disallow_active_and_unverifiable_files(self):
        file = self.root / "data.bin"
        file.write_bytes(b"data")
        items = self.inspect(file.name)
        with file.open("rb") as stream:
            self.assertIs(self.inspect(file.name, hash=False)[0]["busy"], True)
            self.assertEqual(self.delete(items)["items"][0]["error"], "remote_busy")
            mapping = mmap.mmap(stream.fileno(), 0, access=mmap.ACCESS_READ)
        with mapping:
            self.assertEqual(self.delete(items)["items"][0]["error"], "remote_busy")
        denied = "fcntl.fcntl = lambda *args: (_ for _ in ()).throw(PermissionError())"
        self.assertEqual(self.delete(items, prefix=denied)["items"][0]["error"], "remote_unverified")
        self.assertEqual(file.read_bytes(), b"data")

    def test_metadata_identity_and_revision_required(self):
        file = self.root / "result"
        file.write_text("yes")
        meta = self.inspect(file.name, hash=False)
        self.assertNotIn("sha256", meta[0])
        self.assertEqual(self.delete(meta)["error"], "remote_invalid")
        items = self.inspect(file.name)
        self.assertEqual(self.call("delete", files=items)["error"], "remote_changed")
        self.assertEqual(self.delete(items, hash=False)["error"], "remote_invalid")
        self.assertEqual(self.delete(items * 2)["error"], "remote_invalid")
        self.assertEqual(self.delete(items + [{"name": "incomplete"}])["error"], "remote_invalid")
        self.assertEqual(self.call("inspect", files=[{"name": str(i)} for i in range(25)])["error"],
                         "remote_invalid")
        other = self.root.with_name("other")
        self.root.rename(other)
        self.root.mkdir()
        self.assertEqual(self.delete(items)["error"], "remote_changed")
        self.assertEqual((other / file.name).read_text(), "yes")

    def test_path_and_link_boundaries(self):
        outside = self.root.with_name("Projects")
        outside.mkdir()
        target = outside / "data"
        target.write_text("private")
        (self.root / "link").symlink_to(outside, target_is_directory=True)
        (self.root / "alias").symlink_to(target)
        os.mkfifo(self.root / "pipe")
        os.link(target, self.root / "duplicate")
        for name in [".env", "auth.json", "api-key.json", "config.pem"]:
            (self.root / name).touch()
        for path in [str(target), "../Projects/data", "link/data", "alias", "pipe", "duplicate",
                     ".env", "auth.json", "api-key.json", "config.pem", "file\\name"]:
            self.assertEqual(self.call("read", path=path)["error"], "remote_unsafe", path)
        self.assertEqual(self.call("list")["items"], [])
        self.assertEqual(self.call("inspect", files=[{"name": "link/file"}])["error"], "remote_invalid")
        self.assertEqual(self.call("probe", root="/")["error"], "remote_unsafe")
        self.assertEqual(self.call("probe", root="disk/Project/link")["error"], "remote_unsafe")
        self.assertEqual(target.read_text(), "private")

    def test_subdirectory_grant_pins_identity_and_scope(self):
        folder = self.root / "source"
        nested = folder / "sub"
        nested.mkdir(parents=True)
        probe = self.call("probe", path="source/")
        grant = dict(identity=self.identity, folder=probe["path"], folderIdentity=probe["folderIdentity"])
        self.assertEqual(self.call("probe", home="/tmp")["error"], "remote_invalid")
        self.assertEqual(self.call("list", path="source/sub", **grant)["items"], [])
        self.assertEqual(self.call("list", path="source2", **grant)["error"], "remote_unsafe")
        self.assertEqual(self.call("read", path="source", **grant)["error"], "remote_unsafe")
        fd = os.open(folder, os.O_DIRECTORY)
        try:
            fcntl.flock(fd, fcntl.LOCK_EX)
            self.assertEqual(self.call("create", path="source/a", content="x", **grant)["error"], "remote_busy")
        finally:
            os.close(fd)
        folder.rename(self.root / "old")
        nested.mkdir(parents=True)
        self.assertEqual(self.call("create", path="source/sub/a", content="x", **grant)["error"], "remote_changed")
        self.assertFalse((nested / "a").exists())

    def test_text_create_replace_and_limit(self):
        path = self.root / "file.txt"
        params = dict(identity=self.identity, path=path.name)
        create = self.call("create", content="你好", **params)
        self.assertEqual(self.call("create", content="no", **params)["error"], "remote_exists")
        read = self.call("read", path=str(path))
        self.assertEqual(read["text"], "你好")
        self.assertEqual(read["revision"], create["revision"])
        changed = self.call("replace", revision=read["revision"], content="done", **params)
        self.assertEqual(self.call("read", **params)["revision"], changed["revision"])
        self.assertEqual(self.call("replace", revision=read["revision"], content="stale", **params)["error"],
                         "remote_changed")
        self.assertEqual(path.read_text(), "done")
        path.write_bytes(b"x\x00")
        self.assertEqual(self.call("read", **params)["error"], "remote_not_text")
        path.write_bytes(b"x" * (128 * 1024 + 1))
        self.assertEqual(self.call("read", **params)["error"], "remote_too_large")
        for i in range(160):
            (self.root / str(i)).touch()
        listing = self.call("list")
        self.assertTrue(listing["truncated"])
        self.assertEqual(len(listing["items"]), 128)


if __name__ == "__main__":
    unittest.main()
