"""Only synthetic ZIPs and Mach-O headers. No Xcode or provisioning state."""
import hashlib
import json
import plistlib
import runpy
import struct
import tempfile
import unittest
from unittest.mock import patch
import zipfile
from pathlib import Path

source = runpy.run_path(str(Path(__file__).resolve().parents[1] / "scripts" / "ios-source.py"))
repo = "example/BotMeld"
app = "Payload/App.app/"


class Ipa(unittest.TestCase):
    def test_catalog_uses_only_matching_publication_metadata(self):
        catalog = runpy.run_path(str(Path(__file__).resolve().parents[1] / "scripts" / "ios-catalog.py"))
        tag = "ios-v0.3.7"
        release = dict(tag_name=tag, assets=[dict(name="test.ipa", digest="sha256:test"), dict(name="test.ipa.sha256")])
        event = dict(action="published", repository=dict(full_name=catalog["repo"]), release=release)
        path = self.root / "event.json"
        path.write_text(json.dumps(event))
        with patch.dict("os.environ", GITHUB_EVENT_NAME="release", GITHUB_EVENT_PATH=str(path)), \
                patch("subprocess.check_output", return_value=b'{"source":"api"}') as request:
            self.assertEqual(catalog["release_metadata"](tag), release)
            with self.assertRaises(ValueError):
                catalog["release_metadata"]("ios-v0.3.8")
            request.assert_not_called()
            release["assets"].pop()
            path.write_text(json.dumps(event))
            self.assertEqual(catalog["release_metadata"](tag), {"source": "api"})
            request.assert_called_once()

    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.catalog = self.root / "source.json"

    def fixture(self, version="0.3.7", build="8", platform=2, cpu=0x0100000C, profile=False,
                omit=None, signed=False, **metadata):
        path = self.root / source["file_name"](version, build)
        info = dict(CFBundleIdentifier="app.botmeld.mobile", CFBundleDisplayName="BotMeld",
                    CFBundleShortVersionString=version, CFBundleVersion=build, CFBundleExecutable="App",
                    MinimumOSVersion="15.0", DTPlatformName="iphoneos", CFBundleSupportedPlatforms=["iPhoneOS"])
        info.update(metadata)
        commands = struct.pack("<6I", 0x32, 24, platform, 0, 0, 0)
        if signed:
            commands += struct.pack("<4I", 0x1D, 16, 0, 0)
        header = struct.pack("<8I", 0xFEEDFACF, cpu, 0, 2, 1 + int(signed), len(commands), 0, 0)
        with zipfile.ZipFile(path, "w") as z:
            entry = zipfile.ZipInfo(app + "App")
            entry.external_attr = 0o100755 << 16
            z.writestr(entry, header + commands)
            z.writestr(app + "Info.plist", plistlib.dumps(info, fmt=plistlib.FMT_BINARY))
            z.writestr(app + "Assets.car", b"fixture")
            z.writestr(app + "capacitor.config.json", '{"appId":"app.botmeld.mobile"}')
            z.writestr(app + "public/index.html", '<script src="./assets/start.js"></script>')
            if omit != "ui":
                z.writestr(app + "public/assets/start.js", "void 0")
            if profile:
                z.writestr(app + "embedded.mobileprovision", "fixture")
        return path

    def test_fields_derived_from_bytes_and_plist(self):
        path = self.fixture()
        source["generate"](path, repo, "0.3.7", "8", "An update")
        item = json.loads(self.catalog.read_text())["apps"][0]
        self.assertEqual(item["bundleIdentifier"], "app.botmeld.mobile")
        self.assertTrue(item["iconURL"].startswith("https://raw.githubusercontent.com/"))
        latest = item["versions"][0]
        self.assertEqual((latest["version"], latest["buildVersion"], latest["minOSVersion"]),
                         ("0.3.7", "8", "15.0"))
        self.assertEqual(latest["size"], path.stat().st_size)
        self.assertEqual(latest["sha256"], hashlib.sha256(path.read_bytes()).hexdigest())
        self.assertEqual(Path(str(path) + ".sha256").read_text(), latest["sha256"] + "  " + path.name + "\n")
        self.assertEqual(latest["downloadURL"], f"https://github.com/{repo}/releases/download/ios-v0.3.7/{path.name}")

    def test_invalid_device_resource_or_version(self):
        for changes in (dict(platform=7), dict(cpu=0x01000007), dict(signed=True),
                        dict(DTPlatformName="iphonesimulator"), dict(CFBundleShortVersionString="1.0"),
                        dict(CFBundleIdentifier="other"), dict(CFBundleVersion="1"), dict(omit="ui"),
                        dict(profile=True)):
            with self.subTest(**changes), self.assertRaises((ValueError, KeyError)):
                source["generate"](self.fixture(**changes), repo, "0.3.7", "8", "")
            self.assertFalse(self.catalog.exists())

    def test_update_history_and_same_version_conflict(self):
        for i, version in enumerate(("0.9.9", "0.10.0", "0.11.0"), 1):
            source["generate"](self.fixture(version, str(i)), repo, version, str(i), "",
                               self.catalog if i > 1 else None)
        prior = self.catalog.read_text()
        entries = json.loads(prior)["apps"][0]["versions"]
        self.assertEqual([v["version"] for v in entries], ["0.11.0", "0.10.0", "0.9.9"])
        for candidate, build in (("0.11.0", "4"), ("0.10.1", "4"), ("0.12.0", "3"), ("0.12.0-beta", "4")):
            with self.subTest(candidate=candidate), self.assertRaises(ValueError):
                source["generate"](self.fixture(candidate, build), repo, candidate, build, "", self.catalog)
            self.assertEqual(self.catalog.read_text(), prior)
        self.catalog.write_text(prior.replace("https://github.com", "https://example.org"))
        with self.assertRaises(ValueError):
            source["generate"](self.fixture("0.12.0"), repo, "0.12.0", "8", "", self.catalog)


if __name__ == "__main__":
    unittest.main()
