"""Select the CI jobs affected by a GitHub push."""
import json
import os
import subprocess
from fnmatch import fnmatchcase
from pathlib import Path

DESKTOP = ("macos", "windows", "linux")
MOBILE = ("ios", "android")
NATIVE = DESKTOP + MOBILE
ALL = NATIVE + ("wechat",)
RUNNERS = dict(macos="macos-15", windows="windows-2025", linux="ubuntu-24.04",
               ios="macos-15", android="ubuntu-24.04")

# First match wins. Unclassified native sources are shared across native targets.
RULES = [
    ((".github/workflows/cross-platform-ci.yml", ".github/scripts/ci-platforms.py",
      "shared/*", "nsh.json", "package.json"), ALL),
    (("wechat-miniprogram/*",), ("wechat",)),
    (("assets/icons/icon-macos.png",), ("macos", "wechat")),
    (("assets/icons/icon.png",), ("windows", "linux", "wechat")),
    (("assets/icons/icon.icns", "assets/icons/SmartLink.icon/*"), ("macos",)),
    (("assets/icons/icon.ico", "assets/icons/Square*Logo.png", "assets/icons/StoreLogo.png"), ("windows",)),
    (("crates/smartlink-core/src/host/network_manager.rs",), ("linux",)),
    (("assets/icons/ios/*", "crates/smartlink-core/src/host/ios_hotspot.m"), ("ios",)),
    (("assets/icons/android/*", "scripts/android/*", "crates/smartlink-core/src/host/android.rs"), ("android",)),
    *((("crates/smartlink-core/src/wifi/provisioning/platform/" + platform + ".rs",), (platform,))
      for platform in NATIVE),
    (("src/mobile/*",), MOBILE),
    (("src/desktop.tsx",), DESKTOP),
    (("tests/*", "scripts/release.ts"), DESKTOP),
    (("App.tsx", "src/*", "crates/*", "assets/*", "Cargo.toml", "Cargo.lock",
      "bun.lock", "nsh.lock", "theme*.json", "tsconfig.json", "locales/*",
      "release-notes/*", ".github/actions/setup-nsh/*"), NATIVE),
]


def platforms(paths):
    selected = set()
    for path in paths:
        for patterns, targets in RULES:
            if any(fnmatchcase(path, pattern) for pattern in patterns):
                selected.update(targets)
                break
    return selected


def pushed_paths(event):
    before = event["before"]
    after = event["after"]
    if before == "0" * 40:
        # New ref: compare from the parent of the earliest pushed commit.
        commits = event.get("commits", [])
        if not commits or len(commits) >= 2048:
            return None
        before = commits[0]["id"] + "^"
    if subprocess.run(["git", "cat-file", "-e", before], stderr=subprocess.DEVNULL).returncode:
        return None
    diff = subprocess.check_output(["git", "diff", "--no-renames", "--name-only", "-z", before, after, "--"])
    return os.fsdecode(diff).split("\0")


if __name__ == "__main__":
    event = json.loads(Path(os.environ["GITHUB_EVENT_PATH"]).read_text())
    paths = pushed_paths(event) if os.environ["GITHUB_EVENT_NAME"] == "push" else None
    selected = set(ALL) if paths is None else platforms(paths)
    matrix = [dict(platform=p, runner=RUNNERS[p]) for p in NATIVE if p in selected]
    with open(os.environ["GITHUB_OUTPUT"], "a") as output:
        print("native=" + json.dumps(matrix, separators=(",", ":")), file=output)
        print("wechat=" + json.dumps("wechat" in selected), file=output)
