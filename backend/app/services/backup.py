"""Local SQLite recovery primitives. Backups contain private data and hashes."""
import base64
import hashlib
import json
import os
from pathlib import Path
import sqlite3


def _quote(name):
    return '"' + name.replace('"', '""') + '"'


def _value(value):
    return {"bytes": base64.b64encode(value).decode()} if isinstance(value, bytes) else value


def database_manifest(path, *, columns=None):
    """Digest ordered rows, all columns by default; never return their content.

    Supplying baseline columns allows additive migration preservation checks.
    These SHA256 values are integrity evidence, not encryption.
    """
    path = Path(path).resolve()
    with sqlite3.connect(path.as_uri() + "?mode=ro", uri=True) as db:
        if db.execute("PRAGMA integrity_check").fetchone()[0] != "ok":
            raise ValueError("Database integrity check failed")
        if db.execute("PRAGMA foreign_key_check").fetchall():
            raise ValueError("Database foreign key check failed")
        names = [r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")]
        result = {}
        for table in (columns or {n: None for n in names}):
            if table not in names:
                raise ValueError("A baseline table is missing")
            available = [r[1] for r in db.execute(f"PRAGMA table_info({_quote(table)})")]
            selected = columns[table] if columns else available
            if not set(selected) <= set(available):
                raise ValueError("A baseline column is missing")
            fields = ",".join(_quote(c) for c in selected)
            rows = db.execute(f"SELECT {fields} FROM {_quote(table)} ORDER BY {fields}").fetchall()
            encoded = json.dumps([[_value(v) for v in row] for row in rows], ensure_ascii=False,
                                 separators=(",", ":"), sort_keys=True).encode()
            result[table] = {"columns": selected, "count": len(rows), "sha256": hashlib.sha256(encoded).hexdigest()}
        return result


def consistent_backup(source, destination):
    """SQLite online backup (also captures committed WAL), never overwrite."""
    source, destination = Path(source).resolve(), Path(destination).resolve()
    if source == destination or not source.is_file():
        raise ValueError("Choose an existing source and a different backup destination")
    destination.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    os.chmod(destination.parent, 0o700)
    descriptor = os.open(destination, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    os.close(descriptor)
    try:
        with sqlite3.connect(source.as_uri() + "?mode=ro", uri=True) as origin, sqlite3.connect(destination) as target:
            origin.backup(target)
        os.chmod(destination, 0o600)
        return database_manifest(destination)
    except BaseException:
        # Preserve any partial artifact for inspection rather than deleting data.
        os.chmod(destination, 0o600)
        raise


def restore_drill(backup, destination):
    """Restore into a NEW isolated file and verify every table, including auth."""
    baseline = database_manifest(backup)
    restored = consistent_backup(backup, destination)
    if baseline != restored:
        raise ValueError("Restore digest mismatch")
    return {"verified": True, "tables": restored}
