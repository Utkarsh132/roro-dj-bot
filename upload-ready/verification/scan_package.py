#!/usr/bin/env python3
"""Read-only source-release inventory, sanitization and archive parity checks.

No network, subprocess, database connection, extraction or deletion is performed.
Only finding categories and package-relative paths are reported: never matching
secret text. A clean heuristic scan does not replace human secret/data review.
Use --allow-build-artifacts only for intermediate verification; final archives
must pass without it. --source-root checks the export's recorded source hashes
and completeness of the maintained runtime source trees, without modifying them.
"""
from __future__ import annotations

import argparse
from collections import Counter
import hashlib
import io
import json
import os
from pathlib import Path, PurePosixPath
import re
import stat
import sys
import tarfile
import tempfile
import zipfile


BUILD_DIRECTORIES = {"node_modules", ".next", "dist", "compiled", "__pycache__", ".pytest_cache", ".ruff_cache", "coverage", "test-results", "playwright-report"}
PRIVATE_DIRECTORIES = {".git", ".hg", ".svn", ".storage", ".mail", ".local", ".codex", ".refactor-backups", "backups", "training", "evaluation", "weights", "adapters", "checkpoints"}
PRIVATE_NAMES = {"cookies.json", "accounts.json", "runtime.env", "api-env.json", "credentials.json", "auth-fixture-ledger.json", ".DS_Store"}
PRIVATE_SUFFIX = re.compile(r"(?:\.db(?:-[\w]+)?|\.sqlite[\w.-]*|\.dump|\.log|\.pyc|\.pyo|\.safetensors|\.gguf|\.onnx|\.pt|\.pth|\.ckpt|\.pem|\.key|\.p12|\.pfx|\.tar(?:\.gz)?|\.tgz|\.zip|\.7z|\.sql\.gz|\.tsbuildinfo)$", re.I)
SECRET_PATTERNS = {
    "private_key_material": re.compile(rb"-----BEGIN (?:RSA |EC |OPENSSH |DSA |ENCRYPTED )?PRIVATE KEY-----"),
    "aws_access_key_literal": re.compile(rb"\b(?:AKIA|ASIA)[A-Z0-9]{16}\b"),
    "live_payment_key_literal": re.compile(rb"\b(?:sk|rk)_live_[A-Za-z0-9]{16,}\b"),
    "provider_key_literal": re.compile(rb"\bsk-(?:proj-|svcacct-)[A-Za-z0-9_-]{32,}\b"),
    "github_token_literal": re.compile(rb"\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,})\b"),
    "google_api_key_literal": re.compile(rb"\bAIza[A-Za-z0-9_-]{35}\b"),
}
TEXT_EXTENSIONS = {".py", ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".json", ".md", ".txt", ".yml", ".yaml", ".toml", ".ini", ".html", ".css", ".sql", ".svg", ".example", ".sh", ".mts", ".cts"}
REQUIRED = [
    "README.md", "DEPLOYMENT.md", "MIGRATIONS.md", "BACKUP-RESTORE.md", "ROLLBACK.md", "RELEASE-STATUS.md",
    "website/Dockerfile", "website/.dockerignore", "website/package.json", "website/package-lock.json", "website/next.config.ts", "website/tsconfig.json",
    "website/prisma.config.ts", "website/prisma/schema.prisma", "website/prisma/migrations/migration_lock.toml",
    "website/src/app/layout.tsx", "website/src/lib/env.ts", "website/content/blog", "website/public",
    "website/scripts/build-dj-integration.mjs", "website/scripts/verify-native-copilot.mjs",
    "copilot-api/Dockerfile", "copilot-api/.dockerignore", "copilot-api/pyproject.toml", "copilot-api/alembic.ini", "copilot-api/app/main.py", "copilot-api/migrations/env.py",
    "copilot-client/package.json", "copilot-client/package-lock.json", "copilot-client/index.html", "copilot-client/src/App.tsx", "copilot-client/vite.config.ts",
    "deployment/local-validation.compose.yml", "deployment/production.compose.example.yml", "deployment/production.env.example",
    "verification/local_release.py", "evidence/export-inventory.json",
]
RUNTIME_TREES = [
    ("main website/src", "website/src"), ("main website/public", "website/public"),
    ("main website/content/blog", "website/content/blog"),
    ("main website/integrations/dj-bot/src", "website/integrations/dj-bot/src"),
    ("backend/app", "copilot-api/app"), ("backend/migrations", "copilot-api/migrations"),
    ("frontend/src", "copilot-client/src"), ("frontend/public", "copilot-client/public"),
]


def digest(path):
    value = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            value.update(chunk)
    return value.hexdigest()


def safe_relative(value):
    if not isinstance(value, str) or not value or "\\" in value:
        return None
    path = PurePosixPath(value)
    if path.is_absolute() or any(part in {"", ".", ".."} for part in path.parts):
        return None
    return path


def walk(root):
    """Yield entries without following even a directory symlink."""
    pending = [root]
    while pending:
        directory = pending.pop()
        for entry in sorted(os.scandir(directory), key=lambda item: item.name):
            path = Path(entry.path)
            relative = path.relative_to(root).as_posix()
            mode = entry.stat(follow_symlinks=False).st_mode
            yield path, relative, mode
            if stat.S_ISDIR(mode):
                # Report prohibited roots once without reading their contents.
                if entry.name in BUILD_DIRECTORIES | PRIVATE_DIRECTORIES or entry.name.startswith(".venv"):
                    continue
                if relative == "website/src/generated":
                    continue
                pending.append(path)


def secrets_in(data):
    return [name for name, expression in SECRET_PATTERNS.items() if expression.search(data)]


def is_runtime(relative):
    path = PurePosixPath(relative)
    return not (any(part in BUILD_DIRECTORIES or part == "generated" for part in path.parts)
                or path.name == ".DS_Store" or path.suffix in {".pyc", ".pyo"}
                or ".test." in path.name or ".spec." in path.name)


def scan(package, *, source=None, allow_build=False):
    findings, warnings, files, ignored = [], [], {}, []

    def report(category, path):
        findings.append({"category": category, "path": path})

    for path, relative, mode in walk(package):
        name = path.name
        if stat.S_ISLNK(mode):
            if allow_build and name in BUILD_DIRECTORIES:
                ignored.append(relative)
                continue
            report("symlink_refused", relative)
            continue
        if not stat.S_ISREG(mode) and not stat.S_ISDIR(mode):
            report("special_file_refused", relative)
            continue
        if stat.S_ISDIR(mode):
            if name in BUILD_DIRECTORIES or relative == "website/src/generated":
                if not allow_build:
                    report("build_artifact_directory", relative)
                else:
                    ignored.append(relative)
            elif name in PRIVATE_DIRECTORIES or name.startswith(".venv"):
                report("private_or_runtime_directory", relative)
            continue
        files[relative] = {"bytes": path.stat().st_size, "sha256": digest(path)}
        if name in PRIVATE_NAMES or PRIVATE_SUFFIX.search(name):
            if not (allow_build and (name.endswith((".pyc", ".pyo", ".tsbuildinfo")))):
                report("private_or_generated_file", relative)
        if name.startswith(".env") and not (name.endswith(".example") or name.endswith(".template")):
            report("runtime_environment_file", relative)
        if relative.endswith(("/deploy.sh", "/restore-db.sh", "/seed.ts")):
            report("unsafe_operational_entrypoint", relative)
        if path.suffix in TEXT_EXTENSIONS or name in {"Dockerfile", ".dockerignore"} or name.startswith(".env"):
            # All current text files are small; do not silently skip oversized
            # text or read an unexpectedly huge candidate into memory.
            if path.stat().st_size > 16 * 1024 * 1024:
                report("text_file_too_large_for_secret_review", relative)
                continue
            data = path.read_bytes()
            for category in secrets_in(data):
                report(category, relative)
            if (b"/Users/" + b"utkarshrv/") in data or (b"64.226." + b"74.113") in data:
                warnings.append({"category": "machine_or_historical_host_reference_review", "path": relative})

    for required in REQUIRED:
        candidate = package / required
        if not candidate.exists() or candidate.is_symlink():
            report("required_package_path_missing", required)
        elif candidate.is_dir() and not any(candidate.iterdir()):
            report("required_directory_empty", required)

    inventory = None
    inventory_path = package / "evidence/export-inventory.json"
    if inventory_path.is_file() and not inventory_path.is_symlink():
        try:
            inventory = json.loads(inventory_path.read_text())
        except (ValueError, UnicodeError):
            report("invalid_export_inventory", "evidence/export-inventory.json")
    compared = 0
    transformed = []
    if inventory is not None:
        seen = set()
        for row in inventory.get("files", []):
            exported = safe_relative(row.get("path"))
            if exported is None:
                report("invalid_inventory_path", "evidence/export-inventory.json")
                continue
            name = str(exported)
            if name in seen:
                report("duplicate_inventory_path", name)
            seen.add(name)
            actual = files.get(name)
            if actual is None:
                report("export_inventory_file_missing", name)
            elif actual["sha256"] != row.get("export_sha256"):
                report("export_inventory_hash_mismatch", name)
            if row.get("transformed"):
                transformed.append(name)
            source_name = safe_relative(row.get("source")) if row.get("source") else None
            if source is not None and row.get("source"):
                if source_name is None:
                    report("invalid_source_inventory_path", name)
                    continue
                original = source / str(source_name)
                if not original.is_file() or original.is_symlink() or not original.resolve().is_relative_to(source):
                    report("original_source_missing_or_symlink", name)
                    continue
                compared += 1
                original_hash = digest(original)
                if original_hash != row.get("source_sha256"):
                    report("source_changed_since_export_inventory", name)
                if not row.get("transformed") and actual and actual["sha256"] != original_hash:
                    report("untransformed_source_parity_mismatch", name)
        for name in files:
            if name.startswith(("website/", "copilot-api/", "copilot-client/")) and name not in seen:
                if not (allow_build and (name.endswith(".tsbuildinfo") or name.startswith("website/src/generated/"))):
                    report("application_file_not_in_export_inventory", name)

    if source is not None:
        for original_name, export_name in RUNTIME_TREES:
            original_root = source / original_name
            if not original_root.is_dir() or original_root.is_symlink():
                report("original_runtime_tree_missing", export_name)
                continue
            for original, relative, mode in walk(original_root):
                if stat.S_ISREG(mode) and is_runtime(relative):
                    target = export_name + "/" + relative
                    if target not in files:
                        report("runtime_source_file_omitted", target)

    # Defaults must be explicit, regardless of compatibility defaults in code.
    for template, key in [("website/.env.example", "RORO_DJ_COPILOT_ENABLED"),
                          ("website/.env.production.example", "RORO_DJ_COPILOT_ENABLED"),
                          ("copilot-api/.env.example", "RORODJ_COPILOT_ENABLED")]:
        path = package / template
        if not path.is_file() or path.is_symlink():
            report("disabled_default_template_missing", template)
        elif not re.search(r"^" + key + r"\s*=\s*(?:false|0)\s*$", path.read_text(), re.M):
            report("copilot_not_explicitly_disabled_by_default", template)
    production_compose = package / "deployment/production.compose.example.yml"
    if production_compose.is_file() and not production_compose.is_symlink():
        if not re.search(r'^\s+RORO_DJ_COPILOT_ENABLED:\s*[\"\x27]?false[\"\x27]?\s*$', production_compose.read_text(), re.M):
            report("production_compose_copilot_default_not_disabled", "deployment/production.compose.example.yml")

    return {"schema_version": 1, "scope": "Read-only package/filesystem scan; no service or database operation",
            "mode": "intermediate_build_artifacts_ignored" if allow_build else "final_no_build_artifacts",
            "passed": not findings, "file_count": len(files), "total_bytes": sum(row["bytes"] for row in files.values()),
            "file_counts_by_root": dict(sorted(Counter(name.split("/")[0] for name in files).items())),
            "source_files_compared": compared, "reviewed_export_transformations": sorted(transformed),
            "ignored_intermediate_build_artifacts": sorted(ignored),
            "findings": sorted(findings, key=lambda row: (row["path"], row["category"])),
            "review_warnings": sorted(warnings, key=lambda row: row["path"]),
            "limitations": ["High-confidence credential patterns and prohibited file types are checked; human secret/private-data review is still required.",
                            "Recorded source hashes only establish parity for listed source files; they do not prove preservation of unlisted databases or private data.",
                            "Buildability, dynamic imports, runtime workflows and device behavior require separate test/build/browser evidence."],
            "files": files}


def check_archive(archive, files, *, prefix="upload-ready/"):
    """Compare every regular member to the checked tree without extracting it."""
    findings, observed = [], {}
    total = 0

    def member(name, size, kind, stream=None):
        nonlocal total
        if kind == "directory" and name.rstrip("/") == prefix.rstrip("/"):
            return
        safe = safe_relative(name.rstrip("/"))
        if safe is None or not name.startswith(prefix):
            findings.append({"category": "unsafe_or_unexpected_archive_path", "path": "[redacted archive entry]"})
            return
        relative = name[len(prefix):].rstrip("/")
        if not relative:
            return
        if safe_relative(relative) is None:
            findings.append({"category": "unsafe_archive_member", "path": "[redacted archive entry]"})
            return
        if kind == "directory":
            return
        if kind != "file":
            findings.append({"category": "archive_link_or_special_file_refused", "path": relative})
            return
        if relative in observed:
            findings.append({"category": "duplicate_archive_member", "path": relative})
            return
        total += size
        if size > 256 * 1024 * 1024 or total > 1024 * 1024 * 1024:
            raise ValueError("archive_size_budget_refused")
        value, actual_size = hashlib.sha256(), 0
        while True:
            chunk = stream.read(1024 * 1024)
            if not chunk:
                break
            actual_size += len(chunk)
            if actual_size > size:
                raise ValueError("archive_member_size_mismatch")
            value.update(chunk)
        observed[relative] = {"bytes": actual_size, "sha256": value.hexdigest()}
        if actual_size != size or observed[relative] != files.get(relative):
            findings.append({"category": "archive_tree_parity_mismatch", "path": relative})

    if zipfile.is_zipfile(archive):
        with zipfile.ZipFile(archive) as handle:
            for item in handle.infolist():
                unix_kind = (item.external_attr >> 16) & 0o170000
                kind = "directory" if item.is_dir() else "file" if unix_kind in {0, stat.S_IFREG} else "special"
                with handle.open(item) as stream:
                    member(item.filename, item.file_size, kind, stream)
    else:
        with tarfile.open(archive, "r:*") as handle:
            for item in handle:
                kind = "directory" if item.isdir() else "file" if item.isfile() else "special"
                stream = handle.extractfile(item) if kind == "file" else None
                try:
                    member(item.name, item.size, kind, stream)
                finally:
                    if stream is not None:
                        stream.close()
    for name in sorted(set(files) - set(observed)):
        findings.append({"category": "archive_file_missing", "path": name})
    return {"passed": not findings, "member_files": len(observed), "total_bytes": total,
            "archive_sha256": digest(archive), "findings": findings}


def self_test():
    checks = 0
    for name in ["../escape", "/absolute", "a/../../escape", "a\\escape"]:
        assert safe_relative(name) is None
        checks += 1
    assert safe_relative("website/src/app.tsx") is not None
    checks += 1
    key = b"-----BEGIN " + b"PRIVATE KEY-----"
    assert secrets_in(key) == ["private_key_material"]
    assert not secrets_in(b"AUTH_SECRET=\nPAYMENT_PROVIDER=simulated\n")
    checks += 2
    with tempfile.TemporaryDirectory(prefix="roro-package-scan-selftest-") as temporary:
        root = Path(temporary)
        expected = {"README.md": {"bytes": 4, "sha256": hashlib.sha256(b"safe").hexdigest()}}
        archive = root / "safe.tar.gz"
        with tarfile.open(archive, "w:gz") as handle:
            directory = tarfile.TarInfo("upload-ready")
            directory.type = tarfile.DIRTYPE
            handle.addfile(directory)
            item = tarfile.TarInfo("upload-ready/README.md")
            item.size = 4
            handle.addfile(item, io.BytesIO(b"safe"))
        assert check_archive(archive, expected)["passed"]
        checks += 1
        with tarfile.open(archive, "w:gz") as handle:
            item = tarfile.TarInfo("upload-ready/../escape")
            item.size = 4
            handle.addfile(item, io.BytesIO(b"safe"))
        assert not check_archive(archive, expected)["passed"]
        checks += 1
        with tarfile.open(archive, "w:gz") as handle:
            item = tarfile.TarInfo("upload-ready/link")
            item.type, item.linkname = tarfile.SYMTYPE, "/private"
            handle.addfile(item)
        assert not check_archive(archive, expected)["passed"]
        checks += 1
        with zipfile.ZipFile(root / "safe.zip", "w") as handle:
            handle.writestr("upload-ready/README.md", b"safe")
        assert check_archive(root / "safe.zip", expected)["passed"]
        checks += 1
        candidate = root / "candidate"
        candidate.mkdir()
        (candidate / ".env").write_text("AUTH_SECRET=synthetic-fixture-never-publish\n")
        (candidate / "key.py").write_bytes(key)
        (candidate / "node_modules").mkdir()
        (candidate / "link").symlink_to(root / "unreadable-target")
        receipt = scan(candidate)
        categories = {row["category"] for row in receipt["findings"]}
        assert {"runtime_environment_file", "private_key_material", "build_artifact_directory", "symlink_refused"} <= categories
        assert "synthetic-fixture-never-publish" not in json.dumps(receipt)
        checks += 2
    return {"self_test_passed": True, "checks": checks}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--package-root", type=Path, default=Path(__file__).resolve().parents[1])
    parser.add_argument("--source-root", type=Path)
    parser.add_argument("--allow-build-artifacts", action="store_true")
    parser.add_argument("--archive", type=Path)
    parser.add_argument("--archive-prefix", default="upload-ready/")
    parser.add_argument("--output", type=Path, help="Optional receipt, preferably outside the package to avoid changing its inventory")
    parser.add_argument("--self-test", action="store_true")
    args = parser.parse_args()
    if args.self_test:
        print(json.dumps(self_test(), sort_keys=True))
        return 0
    package = args.package_root.resolve()
    if not package.is_dir():
        print(json.dumps({"passed": False, "failure_category": "package_directory_missing"}))
        return 1
    if args.archive and args.allow_build_artifacts:
        print(json.dumps({"passed": False, "failure_category": "archive_requires_final_scan"}))
        return 1
    if args.output and (args.output.resolve().is_relative_to(package)
                        or args.source_root and args.output.resolve().is_relative_to(args.source_root.resolve())):
        print(json.dumps({"passed": False, "failure_category": "receipt_output_must_be_outside_package_and_original_source"}))
        return 1
    try:
        result = scan(package, source=args.source_root.resolve() if args.source_root else None,
                      allow_build=args.allow_build_artifacts)
        files = result.pop("files")
        result["inventory_sha256"] = hashlib.sha256(json.dumps(files, sort_keys=True, separators=(",", ":")).encode()).hexdigest()
        if args.archive:
            result["archive"] = check_archive(args.archive, files, prefix=args.archive_prefix)
            result["passed"] = result["passed"] and result["archive"]["passed"]
    except (OSError, ValueError, tarfile.TarError, zipfile.BadZipFile):
        # Exception text can contain sensitive paths/data. Do not echo it.
        result = {"passed": False, "failure_category": "scan_input_or_archive_error"}
    encoded = json.dumps(result, indent=2, sort_keys=True) + "\n"
    if args.output:
        args.output.write_text(encoded)
    print(encoded, end="")
    return 0 if result["passed"] else 1


if __name__ == "__main__":
    sys.exit(main())
