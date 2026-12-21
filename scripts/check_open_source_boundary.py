# /// script
# requires-python = ">=3.11"
# dependencies = []
# ///
"""Exit non-zero if any tracked or unignored file is a data artifact, local configuration, key store, unsafe link, or contains a secret."""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]

FORBIDDEN_DATA_SUFFIXES = {
    ".csv",
    ".db",
    ".duckdb",
    ".parquet",
    ".sqlite",
    ".sqlite3",
    ".tsv",
    ".xls",
    ".xlsx",
}

LOCAL_CONFIG_NAMES = {".env", ".netrc", ".npmrc", ".pypirc"}

KEY_STORE_SUFFIXES = {".jks", ".keystore", ".p12", ".pfx"}

FORBIDDEN_REGEXES = {
    "API key": re.compile(
        r"\b(?:sk-(?:proj-|ant-)?[A-Za-z0-9_-]{20,}|AIza[\w-]{35}|sk_(?:live|test)_[a-zA-Z0-9]{20,})\b"
    ),
    "JWT": re.compile(r"\beyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{10,}"),
    "private key": re.compile(
        r"-----BEGIN (?:(?:(?:RSA|EC|DSA|OPENSSH|ENCRYPTED) )?PRIVATE KEY|PGP PRIVATE KEY BLOCK)-----"
    ),
    "GitHub token": re.compile(r"\b(?:ghp|github_pat)_[A-Za-z0-9_]{20,}\b"),
    "AWS access key": re.compile(r"\bAKIA[0-9A-Z]{16}\b"),
    "Slack token": re.compile(r"\bxox[baprs]-[A-Za-z0-9-]{10,}\b"),
    "absolute home path": re.compile(r"(?<![A-Za-z0-9])/(?:Users|home)/[^/\s]+/"),
}


def repository_files() -> list[str]:
    output = subprocess.check_output(
        ["git", "ls-files", "--cached", "--others", "--exclude-standard", "-z"],
        cwd=REPO_ROOT,
    )
    return sorted(path for path in output.decode().split("\0") if path)


def visible_text(text: str) -> str:
    """Scan JSON-style escaped Unicode with the same meaning a reader or parser sees."""

    return re.sub(
        r"\\u([0-9a-fA-F]{4})",
        lambda match: chr(int(match.group(1), 16)),
        text,
    )


REVIEWED_IMAGES: dict[str, str] = {}
IMAGE_EXTENSIONS = {".png", ".jpg", ".jpeg", ".gif", ".webp", ".avif", ".bmp", ".heic", ".tiff"}


def reviewed_image(name: str, content: bytes) -> bool:
    return REVIEWED_IMAGES.get(name) == hashlib.sha256(content).hexdigest()


PUBLIC_PLUGIN = {"mcpServers": {"pa": {"type": "http", "url": "http://127.0.0.1:8788/mcp"}}}


def plugin_config(name: str, content: str) -> bool:
    if name != "plugins/pa/.mcp.json":
        return False
    try:
        return json.loads(content) == PUBLIC_PLUGIN
    except ValueError:
        return False


def link_violation(relative_path: str, path: Path) -> str | None:
    """A tracked link must point, relatively, at an existing path inside the repository."""

    target = Path(os.readlink(path))
    if target.is_absolute():
        return f"{relative_path}: symbolic link has an absolute target"
    resolved = (path.parent / target).resolve()
    if not resolved.is_relative_to(REPO_ROOT.resolve()) or not resolved.exists():
        return f"{relative_path}: symbolic link target is missing or outside the repository"
    return None


def file_violations(relative_path: str, path: Path) -> list[str]:
    name, suffix = path.name, path.suffix.lower()
    if path.is_symlink():
        broken = link_violation(relative_path, path)
        if broken or name == ".mcp.json":
            return [broken or f"{relative_path}: local configuration must not be Git-tracked"]
    if not path.exists() or path.is_dir():
        return []
    content = path.read_bytes()
    if suffix in IMAGE_EXTENSIONS:
        if reviewed_image(relative_path, content):
            return []
        return [f"{relative_path}: unreviewed screenshot or image"]
    if suffix in FORBIDDEN_DATA_SUFFIXES:
        return [f"{relative_path}: data-like artifact must not be Git-tracked"]
    if suffix in KEY_STORE_SUFFIXES:
        return [f"{relative_path}: certificate or key store must not be Git-tracked"]
    # A NUL byte marks a binary file; every other file is scanned as text whatever its suffix.
    text = None if b"\0" in content else visible_text(content.decode("utf-8", errors="replace"))
    if (
        (name == ".mcp.json" and not (text and plugin_config(relative_path, text)))
        or name in LOCAL_CONFIG_NAMES
        or (name.startswith(".env.") and name != ".env.example")
    ):
        return [f"{relative_path}: local configuration must not be Git-tracked"]
    if text is None:
        return []
    return [
        f"{relative_path}: contains {label}"
        for label, pattern in FORBIDDEN_REGEXES.items()
        if pattern.search(text)
    ]


def self_test() -> None:
    public = json.dumps(PUBLIC_PLUGIN)
    assert plugin_config("plugins/pa/.mcp.json", public)
    assert not plugin_config("child/.mcp.json", public)
    assert not plugin_config("plugins/pa/.mcp.json", public.replace("127.0.0.1", "example.com"))
    assert not reviewed_image("unreviewed.png", b"example")
    for label, example in (
        ("API key", "sk-" + "a" * 32),
        ("JWT", ".".join(["eyJabc", "eyJdef", "s" * 20])),
        *(
            ("private key", f"-----BEGIN {kind}PRIVATE KEY-----")
            for kind in ("", "RSA ", "EC ", "DSA ", "OPENSSH ", "ENCRYPTED ")
        ),
        ("private key", "-----BEGIN PGP PRIVATE KEY" + " BLOCK-----"),
    ):
        assert FORBIDDEN_REGEXES[label].search(example), example
        assert not FORBIDDEN_REGEXES[label].search("REPLACE_ME")
    assert not FORBIDDEN_REGEXES["private key"].search("-----BEGIN PUBLIC KEY-----")
    assert not FORBIDDEN_REGEXES["private key"].search("-----BEGIN PGP PUBLIC KEY BLOCK-----")

    secret = "ghp_" + "a" * 36
    with tempfile.TemporaryDirectory(dir=REPO_ROOT) as directory:
        root = Path(directory)

        def found(name: str, content: bytes | None = None, link: str | None = None) -> list[str]:
            path = root / name
            if link is None:
                path.write_bytes(content or b"")
            else:
                path.symlink_to(link)
            return file_violations(name, path)

        for suffix in (".txt", ".log", ".cjs", ".mts", ".jsx", ".svg", ".cfg", ".ini", ""):
            assert found(f"leak{suffix}", secret.encode()), f"secret in *{suffix or ' (no suffix)'}"
            assert not found(f"clean{suffix}", b"REPLACE_ME")
        assert found("latin1.txt", b"caf\xe9 " + secret.encode()), "secret beside invalid UTF-8"
        assert not found("blob.bin", b"\0" + secret.encode()), "binary content is skipped"
        for suffix in sorted(KEY_STORE_SUFFIXES):
            assert found(f"identity{suffix}", b"\0\1"), f"*{suffix} rejected"
        (root / "target.md").write_text("public")
        assert not found("inside", link="target.md")
        assert found("dangling", link="missing.md"), "broken symbolic link rejected"
        assert found("absolute", link=str(root / "target.md")), "absolute symbolic link rejected"
        assert found("escaping", link="../.."), "link leaving the repository"
        (root / "leak.md").write_text(secret)
        assert found("to_leak", link="leak.md"), "a link is scanned through to its target"


def scan() -> list[str]:
    return [
        violation
        for relative_path in repository_files()
        for violation in file_violations(relative_path, REPO_ROOT / relative_path)
    ]


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.parse_args()
    self_test()
    violations = scan()
    if violations:
        print("open-source boundary check failed:", file=sys.stderr)
        for violation in violations:
            print(f"- {violation}", file=sys.stderr)
        return 1
    print("open-source boundary check passed")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
