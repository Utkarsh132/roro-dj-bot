"""Verify an owner-held RORO recovery folder without changing its files."""
import argparse
import hashlib
import json
from pathlib import Path
import sqlite3


def sha256(path):
    checksum = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            checksum.update(block)
    return checksum.hexdigest()


def verify_files(root, entries):
    for name, info in entries.items():
        relative = Path(name)
        if relative.is_absolute() or ".." in relative.parts:
            raise ValueError(f"Untrusted manifest path: {name}")
        path = root / relative
        if not path.is_file() or path.is_symlink() or not path.resolve().is_relative_to(root):
            raise ValueError(f"Missing or linked recovery file: {name}")
        if path.stat().st_size != info["bytes"] or sha256(path) != info["sha256"]:
            raise ValueError(f"Recovery file failed SHA-256 verification: {name}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("recovery", type=Path)
    root = parser.parse_args().recovery.resolve(strict=True)
    artifact_inventory = root / "artifact-hashes.json"
    manifest = json.loads((Path(__file__).parent / "checkpoint.json").read_text())
    if sha256(artifact_inventory) != manifest["recovery"]["artifact_inventory_sha256"]:
        raise ValueError("Artifact inventory differs from the checkpoint")
    bundle = root / "source-checkpoint-final.bundle"
    if sha256(bundle) != manifest["recovery"]["source_bundle_sha256"]:
        raise ValueError("Source bundle differs from the checkpoint")
    entries = json.loads(artifact_inventory.read_text())
    verify_files(root / "artifacts", entries)
    private_inventory = root / "private-serving-hashes.json"
    if sha256(private_inventory) != manifest["recovery"]["serving_inventory_sha256"]:
        raise ValueError("Private serving inventory differs from the checkpoint")
    serving = json.loads(private_inventory.read_text())
    verify_files(root / "serving", serving)
    with sqlite3.connect((root / "serving/copilot.db").as_uri() + "?mode=ro", uri=True) as db:
        if db.execute("PRAGMA quick_check").fetchone() != ("ok",):
            raise ValueError("Copilot SQLite integrity check failed")
    print(f"Verified the source bundle, {len(entries)} artifacts and {len(serving)} serving files.")
    print("Copied Copilot SQLite integrity check passed.")


if __name__ == "__main__":
    main()
