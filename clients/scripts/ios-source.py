"""Inspect the actual device IPA before producing a candidate AltStore-style source."""

import argparse
import hashlib
import json
import os
import plistlib
import re
import stat
import struct
import zipfile
from datetime import datetime, timezone
from pathlib import Path, PurePosixPath

BUNDLE = "app.botmeld.mobile"
APP = "Payload/App.app/"


def require(ok, message):
    if not ok:
        raise ValueError(message)


def components(value):
    require(isinstance(value, str) and re.fullmatch(r"(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)", value),
            "A stable three-component marketing version is required")
    return tuple(map(int, value.split(".")))


def device_binary(data):
    # Both the simulator and a phone can be arm64. LC_BUILD_VERSION is definitive.
    magic, cpu, _, kind, count, size = struct.unpack_from("<6I", data)
    require((magic, cpu, kind) == (0xFEEDFACF, 0x0100000C, 2), "Expected a thin arm64 Mach-O executable")
    start, end = 32, 32 + size
    require(end <= len(data) and 0 < count <= size // 8, "Invalid Mach-O header")
    platforms = []
    for _ in range(count):
        cmd, width = struct.unpack_from("<II", data, start)
        require(width >= 8 and start + width <= end, "Invalid Mach-O command")
        require(cmd != 0x1D, "The main executable already has a code signature")
        if cmd == 0x32:
            require(width >= 24, "Invalid build version command")
            platforms.append(struct.unpack_from("<I", data, start + 8)[0])
        start += width
    require(start == end and platforms == [2], "Expected platform iOS, not an arm64 simulator")


def inspect_ipa(path, version, build):
    components(version)
    require(re.fullmatch(r"[1-9][0-9]*", build), "Invalid build number")
    with zipfile.ZipFile(path) as ipa:
        names = ipa.namelist()
        require(len(names) == len(set(names)) and ipa.testzip() is None, "Damaged IPA")
        for name in names:
            require((name == "Payload/" or name.startswith(APP)) and ".." not in PurePosixPath(name).parts
                    and "\\" not in name, "Unexpected archive structure")
            require(not name.endswith((".mobileprovision", ".p12", ".pfx", ".key", ".env", ".sqlite")),
                    "Unexpected profile or private state")
        info = plistlib.loads(ipa.read(APP + "Info.plist"))
        require(info["CFBundleSupportedPlatforms"] == ["iPhoneOS"] and info["DTPlatformName"] == "iphoneos",
                "Expected an iPhoneOS build")
        require(info["CFBundleIdentifier"] == BUNDLE and info["CFBundleDisplayName"] == "BotMeld"
                and info["CFBundleShortVersionString"] == version and info["CFBundleVersion"] == build,
                "Unexpected product identity or version")
        minimum = info["MinimumOSVersion"]
        require(re.fullmatch(r"[0-9]+\.[0-9]+(?:\.[0-9]+)?", minimum), "Missing deployment target")
        executable = APP + info["CFBundleExecutable"]
        require(ipa.getinfo(executable).external_attr >> 16 & stat.S_IXUSR, "Missing executable bit")
        device_binary(ipa.read(executable))
        for resource in ("Assets.car", "public/index.html", "capacitor.config.json"):
            require(ipa.getinfo(APP + resource).file_size > 0, "Missing " + resource)
        config = json.loads(ipa.read(APP + "capacitor.config.json"))
        require(config["appId"] == BUNDLE and not config.get("server", {}).get("url"), "Invalid app config")
        assets = re.findall(r'(?:src|href)="(?:\./|/)?(assets/[^"]+)"', ipa.read(APP + "public/index.html").decode())
        require(any(a.endswith(".js") for a in assets) and
                all(ipa.getinfo(APP + "public/" + name).file_size for name in assets), "Missing UI bundles")
    return minimum


def file_name(version, build):
    return f"BotMeld-{version}-{build}-iphoneos-unsigned.ipa"


def entry_url(site, version, build):
    return f"{site}/releases/download/ios-v{version}/{file_name(version, build)}"


def history(path, site, version, build):
    if not path:
        return []
    apps = json.loads(path.read_text(encoding="utf-8"))["apps"]
    require(len(apps) == 1 and apps[0]["bundleIdentifier"] == BUNDLE, "Wrong historical source")
    versions = apps[0]["versions"]
    require(isinstance(versions, list) and versions, "Empty source history")
    for old in versions:
        prior = old["version"]
        require(components(prior) < components(version), "Version must advance, including on rebuilds")
        number = old["buildVersion"]
        require(re.fullmatch(r"[1-9][0-9]*", number) and int(number) < int(build), "Build must advance")
        require(old["downloadURL"] == entry_url(site, prior, number) and
                type(old["size"]) is int and old["size"] > 0 and re.fullmatch("[0-9a-f]{64}", old["sha256"]),
                "Unexpected historical URL or metadata")
        datetime.fromisoformat(old["date"].replace("Z", "+00:00"))
        version, build = prior, number
    return versions


def generate(ipa, repository, version, build, notes, previous=None):
    require(re.fullmatch(r"[a-zA-Z0-9-]+/[a-zA-Z0-9][a-zA-Z0-9._-]*", repository), "Invalid repository")
    require(ipa.name == file_name(version, build), "Unexpected IPA filename")
    minimum = inspect_ipa(ipa, version, build)
    site = "https://github.com/" + repository
    icon = f"https://raw.githubusercontent.com/{repository}/ios-v{version}/clients/ios/App/App/Assets.xcassets/AppIcon.appiconset/AppIcon-512@2x.png"
    sha = hashlib.sha256(ipa.read_bytes()).hexdigest()
    latest = {
        "version": version, "buildVersion": build, "minOSVersion": minimum,
        "date": datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z"),
        "localizedDescription": notes.strip() or f"BotMeld {version}",
        "downloadURL": entry_url(site, version, build),
        "size": ipa.stat().st_size, "sha256": sha,
    }
    app = {
        "name": "BotMeld", "bundleIdentifier": BUNDLE, "developerName": repository.split("/")[0],
        "iconURL": icon, "subtitle": "个人助手、团队与项目",
        "localizedDescription": "连接你自己的 BotMeld Server，查看消息、跟进任务和处理请求。",
        # siboot only reads versions[0]. Do not substitute the legacy flat fields.
        "versions": [latest] + history(previous, site, version, build),
    }
    source = {
        "name": "BotMeld", "identifier": BUNDLE + ".source",
        "iconURL": icon, "website": site, "apps": [app], "news": [],
    }
    (ipa.parent / "source.json").write_text(json.dumps(source, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    (ipa.parent / (ipa.name + ".sha256")).write_text(f"{sha}  {ipa.name}\n", encoding="ascii")


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("ipa", type=Path)
    cli.add_argument("--version", required=True)
    cli.add_argument("--build", required=True)
    cli.add_argument("--repository", required=True)
    cli.add_argument("--previous", type=Path)
    args = cli.parse_args()
    generate(args.ipa, args.repository, args.version, args.build, os.environ.get("IOS_NOTES", ""), args.previous)
