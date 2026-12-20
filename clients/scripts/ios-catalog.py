"""Publish only public, byte-verified iPhone assets. Authentication is confined to Git."""
import hashlib
import json
import os
import re
import runpy
import subprocess
import sys
import tempfile
from pathlib import Path

source = runpy.run_path(str(Path(__file__).with_name("ios-source.py")))
require = source["require"]
repo = "YYYYYangjijjia/BotMeld"
branch = "refs/heads/ios-catalog"


def get(url, maximum):
    # No Git credentials, cookies or personal curl configuration.
    return subprocess.check_output(["curl", "-q", "-fsSL", "--proto", "=https", "--max-time", "60",
                                    "--retry", "3", "--retry-all-errors", "--max-filesize", str(maximum), url])


def git(*args, data=None):
    return subprocess.check_output(["git", *args], input=data).strip()


def release_metadata(tag):
    # A shared runner can hit the anonymous API limit. Use GitHub's own
    # publication event when complete. Asset downloads always stay anonymous.
    if os.getenv("GITHUB_EVENT_NAME") == "release" and os.getenv("GITHUB_EVENT_PATH"):
        event = json.loads(Path(os.environ["GITHUB_EVENT_PATH"]).read_bytes())
        release = event["release"]
        require(event["action"] == "published" and event["repository"]["full_name"] == repo
                and release["tag_name"] == tag, "Mismatched release event")
        assets = {a["name"]: a for a in release.get("assets", [])}
        if any(n.endswith(".ipa") and a.get("digest") and n + ".sha256" in assets for n, a in assets.items()):
            return release
    return json.loads(get(f"https://api.github.com/repos/{repo}/releases/tags/{tag}", 1048576))


def publish(tag):
    require(tag.startswith("ios-v"), "Invalid iOS tag")
    version = tag[5:]
    source["components"](version)
    release = release_metadata(tag)
    require(release["prerelease"] and not release["draft"] and release["tag_name"] == tag, "Expected public iOS pre-release")
    assets = {a["name"]: a for a in release["assets"]}
    name, = [n for n in assets if n.endswith(".ipa")]
    match = re.fullmatch(r"BotMeld-" + re.escape(version) + r"-([1-9]\d*)-iphoneos-unsigned\.ipa", name)
    require(match, "Unexpected IPA name")
    build = match[1]
    site = "https://github.com/" + repo
    url = source["entry_url"](site, version, build)
    require(assets[name]["browser_download_url"] == url and assets[name + ".sha256"]["browser_download_url"] == url + ".sha256",
            "Unexpected download URL")
    ipa = get(url, 256 * 1024 * 1024)
    sha = hashlib.sha256(ipa).hexdigest()
    require(assets[name]["size"] == len(ipa) and assets[name]["digest"] == "sha256:" + sha and
            get(url + ".sha256", 256).decode("ascii").split() == [sha, name], "Release checksum mismatch")
    with tempfile.TemporaryDirectory() as temp:
        path = Path(temp, name)
        path.write_bytes(ipa)
        prior = None
        parents = []
        remote = git("ls-remote", "origin", branch)
        if remote:
            old = remote.split()[0].decode()
            git("fetch", "--no-tags", "origin", branch)
            require(git("rev-parse", "FETCH_HEAD").decode() == old, "Catalog changed, retry")
            require(git("ls-tree", "--name-only", old) == b"source.json", "Unexpected files in catalog")
            prior = Path(temp, "prior.json")
            prior.write_bytes(git("show", old + ":source.json"))
            latest = json.loads(prior.read_bytes())["apps"][0]["versions"][0]
            if latest["version"] == version:
                require(latest["sha256"] == sha and latest["downloadURL"] == url, "Cannot replace published bytes")
                print("Already published", tag)
                return
            parents = ["-p", old]
        else:
            require(version == "0.3.7", "Restore the existing catalog before adding releases")
        notes = (release["body"] or "").split("\n\n")[0][:1500]
        source["generate"](path, repo, version, build, notes, prior)
        result = json.loads(Path(temp, "source.json").read_text())
        result["apps"][0]["versions"][0]["date"] = release["published_at"]
        require(get(result["iconURL"], 4194304).startswith(b"\x89PNG"), "Missing app icon")
        payload = (json.dumps(result, ensure_ascii=False, indent=2) + "\n").encode()
        blob = git("hash-object", "-w", "--stdin", data=payload)
        tree = git("mktree", data=b"100644 blob " + blob + b"\tsource.json\n").decode()
        commit = git("commit-tree", tree, *parents, "-m", "更新 iOS 应用源 " + version).decode()
        # Non-fast-forward pushes are rejected if another publisher won the race.
        git("push", "origin", commit + ":" + branch)
        public = f"https://raw.githubusercontent.com/{repo}/{commit}/source.json"
        require(get(public, 4194304) == payload, "Public verification failed")
        print(tag, build, len(ipa), sha, len(result["apps"][0]["versions"]), "versions")


if __name__ == "__main__":
    publish(sys.argv[1])
