"""Write a reproducibility/rights sidecar after a logged MLX training run."""
import argparse
import hashlib
import importlib.metadata
import json
import os
import platform
import re
import subprocess
from datetime import datetime, timezone
from pathlib import Path


BACKEND = Path(__file__).resolve().parents[1]
REPO = BACKEND.parent
OUT_DIR = BACKEND / "training" / "run_provenance"


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for block in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def git_revision() -> str | None:
    try:
        return subprocess.check_output(
            ["git", "-C", str(REPO), "rev-parse", "HEAD"],
            stderr=subprocess.DEVNULL,
            text=True,
        ).strip()
    except (OSError, subprocess.CalledProcessError):
        return None


def package_version(name: str) -> str | None:
    try:
        return importlib.metadata.version(name)
    except importlib.metadata.PackageNotFoundError:
        return None


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--run", required=True)
    parser.add_argument("--model", required=True)
    parser.add_argument("--iterations", required=True, type=int)
    parser.add_argument("--data", required=True, type=Path)
    parser.add_argument("--adapter", required=True, type=Path)
    parser.add_argument("--log", required=True, type=Path)
    args = parser.parse_args()
    if not re.fullmatch(r"[A-Za-z0-9._-]{1,64}", args.run):
        parser.error("--run must use letters, numbers, dot, underscore or hyphen")

    data_dir = args.data if args.data.is_absolute() else BACKEND / args.data
    adapter_dir = args.adapter if args.adapter.is_absolute() else BACKEND / args.adapter
    log_path = args.log if args.log.is_absolute() else BACKEND / args.log
    manifest_path = data_dir / "manifest.json"
    data_manifest = json.loads(manifest_path.read_text(encoding="utf-8")) if manifest_path.is_file() else None
    data_files = [data_dir / name for name in ("train.jsonl", "valid.jsonl", "test.jsonl")]
    if any(not path.is_file() for path in data_files):
        parser.error(f"training data is incomplete: {data_dir}")

    data_hash = hashlib.sha256()
    dataset_file_hashes = {}
    for path in data_files:
        file_hash = sha256(path)
        dataset_file_hashes[path.name] = file_hash
        data_hash.update(path.name.encode("utf-8"))
        data_hash.update(bytes.fromhex(file_hash))
    source_files = [BACKEND / "training" / "build_dataset.py", Path(__file__), REPO / "dashboard" / "train_logged.sh"]
    source_hashes = {str(path.relative_to(REPO)): sha256(path) for path in source_files if path.is_file()}
    artifact = adapter_dir / "adapters.safetensors"
    adapter_config_path = adapter_dir / "adapter_config.json"
    adapter_config = json.loads(adapter_config_path.read_text(encoding="utf-8")) if adapter_config_path.is_file() else None
    review_status = os.environ.get("RORODJ_LICENSE_REVIEW_STATUS", "unreviewed")
    model_license = os.environ.get("RORODJ_MODEL_LICENSE", "UNVERIFIED")
    data_license = os.environ.get("RORODJ_DATA_LICENSE", "UNVERIFIED")

    record = {
        "run_id": args.run,
        "captured_at": datetime.now(timezone.utc).isoformat(),
        "run_status": "training_completed" if artifact.is_file() else "artifact_missing",
        "model": {"id": args.model, "revision": os.environ.get("RORODJ_MODEL_REVISION", "not-pinned"),
                  "license": model_license},
        "dataset": {"path": str(data_dir.relative_to(BACKEND)), "sha256": data_hash.hexdigest(),
                    "file_sha256": dataset_file_hashes, "license": data_license,
                    "manifest": data_manifest or "missing; do not treat this run as release-ready"},
        "training": {
            "iterations": args.iterations,
            "command": ["mlx_lm.lora", "--train", "--model", args.model, "--data", str(data_dir),
                        "--adapter-path", str(adapter_dir), "--iters", str(args.iterations),
                        "--batch-size", "1", "--num-layers", "8", "--max-seq-length", "512", "--grad-checkpoint"],
            "batch_size": 1,
            "num_layers": 8,
            "max_sequence_length": 512,
            "gradient_checkpointing": True,
            "learning_rate": "library_default_not_explicitly_pinned",
            "adapter_config_path": str(adapter_config_path.relative_to(BACKEND)),
            "adapter_config": adapter_config,
        },
        "source": {"git_revision": git_revision(), "file_sha256": source_hashes},
        "runtime": {"python": platform.python_version(), "mlx": package_version("mlx"),
                    "mlx_lm": package_version("mlx-lm")},
        "adapter": {"path": str(adapter_dir.relative_to(BACKEND)),
                    "sha256": sha256(artifact) if artifact.is_file() else None},
        "training_log": str(log_path.relative_to(BACKEND)) if log_path.exists() else None,
        "license_review_status": review_status,
        "release_eligible": bool(review_status == "approved" and model_license != "UNVERIFIED"
                                  and data_license != "UNVERIFIED" and data_manifest),
    }
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    output = OUT_DIR / f"{args.run}.json"
    if output.exists():
        parser.error(f"provenance record already exists and will not be overwritten: {output}")
    output.write_text(json.dumps(record, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"Wrote {output}")


if __name__ == "__main__":
    main()
