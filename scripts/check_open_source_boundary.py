# /// script
# requires-python = ">=3.11"
# dependencies = []
# ///
"""Exit non-zero if any tracked or unignored file is a data artifact, local configuration, key store, unsafe link, or contains a secret."""

from __future__ import annotations

import argparse
import codecs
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
    ".arrow",
    ".bak",
    ".csv",
    ".db",
    ".db-shm",
    ".db-wal",
    ".duckdb",
    ".dump",
    ".feather",
    ".jsonl",
    ".ndjson",
    ".parquet",
    ".sql",
    ".sqlite",
    ".sqlite-shm",
    ".sqlite-wal",
    ".sqlite3",
    ".sqlite3-shm",
    ".sqlite3-wal",
    ".tsv",
    ".wal",
    ".xls",
    ".xlsx",
}

# SQL is source code only as a schema migration; anywhere else it may be a dump.
MIGRATION_DIRECTORIES = {"server/src/storage/migrations", "server/src/storage/auth_migrations"}

LOCAL_CONFIG_NAMES = {
    ".env",
    ".envrc",
    ".mcp.local.json",
    ".netrc",
    ".npmrc",
    ".pypirc",
    ".secrets",
    "credentials.json",
}

KEY_STORE_SUFFIXES = {".jks", ".keystore", ".p12", ".pfx"}

FORBIDDEN_REGEXES = {
    "API key": re.compile(
        r"\b(?:sk-(?:proj-|ant-)?[A-Za-z0-9_-]{20,}|AIza[\w-]{35}|sk_(?:live|test)_[a-zA-Z0-9]{20,})\b"
    ),
    "JWT": re.compile(r"\beyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{10,}"),
    "private key": re.compile(
        r"-----BEGIN (?:(?:(?:RSA|EC|DSA|OPENSSH|ENCRYPTED) )?PRIVATE KEY|PGP PRIVATE KEY BLOCK)-----"
    ),
    "GitHub token": re.compile(r"\b(?:gh[pousr]|github_pat)_[A-Za-z0-9_]{20,}\b"),
    "GitLab token": re.compile(r"\bglpat-[A-Za-z0-9_-]{20,}"),
    "npm token": re.compile(r"\bnpm_[A-Za-z0-9]{36}\b"),
    "AWS access key": re.compile(r"\bAKIA[0-9A-Z]{16}\b"),
    "Slack token": re.compile(r"\bxox[baprs]-[A-Za-z0-9-]{10,}\b"),
    "absolute home path": re.compile(
        r"(?<![A-Za-z0-9])/(?:Users|home)/[^/\s]+/"
        # Source code and JSON write each backslash twice.
        r"|(?<![A-Za-z0-9])[A-Za-z]:[\\/]+Users[\\/]+[^\\/\s]+[\\/]"
    ),
}


def repository_files() -> list[str]:
    output = subprocess.check_output(
        ["git", "ls-files", "--cached", "--others", "--exclude-standard", "-z"],
        cwd=REPO_ROOT,
    )
    return sorted(path for path in output.decode().split("\0") if path)


BYTE_ORDER_MARKS = (
    # UTF-32 comes first: its little-endian mark starts with the UTF-16 one.
    (codecs.BOM_UTF32_LE, "utf-32-le"),
    (codecs.BOM_UTF32_BE, "utf-32-be"),
    (codecs.BOM_UTF16_LE, "utf-16-le"),
    (codecs.BOM_UTF16_BE, "utf-16-be"),
)


def decoded(content: bytes) -> str | None:
    """The text of a file in any Unicode encoding; None when it is binary."""

    for mark, encoding in BYTE_ORDER_MARKS:
        if content.startswith(mark):
            return content[len(mark) :].decode(encoding, errors="replace")
    if b"\0" not in content:
        return content.decode("utf-8", errors="replace")
    # Without a mark, UTF-16 shows as a NUL beside every ASCII letter: after it in little-endian.
    encoding = "utf-16-le" if content[1::2].count(0) > content[::2].count(0) else "utf-16-be"
    try:
        return content[: len(content) // 2 * 2].decode(encoding)
    except UnicodeDecodeError:
        return None


def visible_text(text: str) -> str:
    """Read `\\uXXXX` and `\\xXX` escapes with the meaning they have to a parser."""

    return re.sub(
        r"\\(?:u([0-9a-fA-F]{4})|x([0-9a-fA-F]{2}))",
        lambda match: chr(int(match.group(1) or match.group(2), 16)),
        text,
    )


def leaks(text: str) -> list[str]:
    """What `text` gives away, as written or once its escapes are read."""

    readings = (text, visible_text(text))
    return [
        label
        for label, pattern in FORBIDDEN_REGEXES.items()
        if any(pattern.search(reading) for reading in readings)
    ]


REVIEWED_IMAGES: dict[str, str] = {
    "web/public/apple-touch-icon.png": "395a60a377d2291c4674ec47c657fd1844dc19910a7eaa9e9ddee95c92d41e9c",
    "web/public/icon-192.png": "d2656aa8b2c83ccc9496db69664b89a62a24a4918a36681520375438fa2ab611",
    "web/public/icon-512.png": "8d12adc678427e10a6e0bb000f5a44186ef6d870f89cb22c10a6b2e7d86704c8",
}
IMAGE_EXTENSIONS = {".png", ".jpg", ".jpeg", ".gif", ".webp", ".avif", ".bmp", ".heic", ".tiff"}


def reviewed_image(name: str, content: bytes) -> bool:
    return REVIEWED_IMAGES.get(name) == hashlib.sha256(content).hexdigest()


PUBLIC_PLUGIN = {"mcpServers": {"pa-studio": {"type": "http", "url": "http://127.0.0.1:8788/mcp"}}}


def plugin_config(name: str, content: str) -> bool:
    if name != "plugins/pa-studio/.mcp.json":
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
    migration = suffix == ".sql" and Path(relative_path).parent.as_posix() in MIGRATION_DIRECTORIES
    if suffix in FORBIDDEN_DATA_SUFFIXES and not migration:
        return [f"{relative_path}: data-like artifact must not be Git-tracked"]
    if suffix in KEY_STORE_SUFFIXES:
        return [f"{relative_path}: certificate or key store must not be Git-tracked"]
    # Every file that reads as text is scanned, whatever its suffix.
    text = decoded(content)
    if (
        (name == ".mcp.json" and not (text and plugin_config(relative_path, text)))
        or name in LOCAL_CONFIG_NAMES
        or (name.startswith(".env.") and name != ".env.example")
    ):
        return [f"{relative_path}: local configuration must not be Git-tracked"]
    return [f"{relative_path}: contains {label}" for label in leaks(text or "")]


def self_test() -> None:
    public = json.dumps(PUBLIC_PLUGIN)
    assert plugin_config("plugins/pa-studio/.mcp.json", public)
    assert not plugin_config("child/.mcp.json", public)
    assert not plugin_config(
        "plugins/pa-studio/.mcp.json", public.replace("127.0.0.1", "example.com")
    )
    assert not reviewed_image("unreviewed.png", b"example")
    for label, example in (
        ("API key", "sk-" + "a" * 32),
        ("JWT", ".".join(["eyJabc", "eyJdef", "s" * 20])),
        *(
            ("private key", f"-----BEGIN {kind}PRIVATE KEY-----")
            for kind in ("", "RSA ", "EC ", "DSA ", "OPENSSH ", "ENCRYPTED ")
        ),
        ("private key", "-----BEGIN PGP PRIVATE KEY" + " BLOCK-----"),
        *(
            ("GitHub token", prefix + "_" + "a" * 36)
            for prefix in ("ghp", "gho", "ghu", "ghs", "ghr", "github_pat")
        ),
        ("GitLab token", "glpat-" + "a-1_" * 5),
        ("npm token", "npm_" + "a" * 36),
        *(
            ("absolute home path", root + path)
            for root, path in (
                ("/Users", "/someone/notes"),
                ("/home", "/someone/notes"),
                ("C:", "\\Users\\someone\\notes"),
                ("d:/Users", "/someone/notes"),
                ("C:", "\\\\Users\\\\someone\\\\notes"),
                # A name after a backslash can look like an escape.
                ("C:", "\\Users\\xabier\\notes"),
            )
        ),
    ):
        assert leaks(f'"{example}"') == [label], example
        escaped = "".join(f"\\x{ord(char):02x}" for char in example)
        assert leaks(escaped) == [label], f"\\x-escaped {example}"
        assert leaks(escaped.replace("\\x", "\\u00")) == [label], f"\\u-escaped {example}"
    for harmless in (
        "REPLACE_ME",
        "npm_config_registry",
        "ghx_" + "a" * 36,
        "glpat-REPLACE_ME",
        "C:" + "\\Windows\\System32\\",
        "\\x41\\u0042",
    ):
        assert not leaks(harmless), harmless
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
        for encoding in ("utf-16-le", "utf-16-be", "utf-32-le", "utf-32-be"):
            text = f"发布说明\ntoken = {secret}\n"
            marked = f"\ufeff{text}".encode(encoding)
            assert found(f"marked-{encoding}.txt", marked), f"secret in marked {encoding}"
            assert not found(f"public-{encoding}.txt", "\ufeff发布说明 REPLACE_ME".encode(encoding))
            if encoding.startswith("utf-16"):
                plain = text.encode(encoding)
                assert found(f"plain-{encoding}.txt", plain), f"secret in unmarked {encoding}"
                assert found(f"cut-{encoding}.txt", plain + b"\n"), "a trailing odd byte is ignored"
        for binary in (b"\0" + secret.encode(), b"\x7fELF\0\xd8\0\xd8" + secret.encode()):
            assert not found("blob.bin", binary), "binary content is skipped"
        for suffix in sorted(FORBIDDEN_DATA_SUFFIXES):
            assert found(f"export{suffix}", b"public"), f"*{suffix} rejected"
        for name in sorted(LOCAL_CONFIG_NAMES | {".env.local"}):
            assert found(name, b"public"), f"{name} rejected"
        assert not found(".env.example", b"PA_PORT=8788")
        migration = root / "0001_schema.sql"
        for content, violations in ((b"CREATE TABLE t(id);", 0), (secret.encode(), 1)):
            migration.write_bytes(content)
            for directory_name in MIGRATION_DIRECTORIES:
                listed = file_violations(f"{directory_name}/{migration.name}", migration)
                assert len(listed) == violations, (
                    "a migration is SQL source, scanned like any other"
                )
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
