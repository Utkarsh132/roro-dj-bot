#!/usr/bin/env python3
"""Verify approved data and prepare a small offline MLX LoRA experiment."""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import platform
import re
import shutil
import stat
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parent
VALIDATOR = REPO / "backend/training/collaboration/dataset.py"
MODEL_PIN = HERE / "base-model.json"
RUNTIME_LOCK = HERE / "requirements-mlx-arm64.txt"
GIB = 1024**3
MIN_RAM = 24 * GIB
MIN_DISK = 12 * GIB
TRAINER_OPTIONS = {
    "train": True, "test": False, "fine_tune_type": "lora", "optimizer": "adam",
    "seed": 17, "num_layers": 2, "batch_size": 1, "iters": 3,
    "val_batches": 1, "learning_rate": 1e-5, "steps_per_report": 1,
    "steps_per_eval": 3, "save_every": 3, "max_seq_length": 256,
    "grad_checkpoint": True, "grad_accumulation_steps": 1, "mask_prompt": True,
    "lora_parameters": {"rank": 4, "dropout": 0.0, "scale": 8.0},
    "trust_remote_code": False, "report_to": None, "resume_adapter_file": None,
}
# Checks the pinned trainer's own chat encoding, without loading model weights.
TRAINER_PROBE = r"""
import importlib.metadata
import json
from pathlib import Path
import sys

model_path, data_path, lock_path, length = sys.argv[1:]
if tuple(sys.version_info[:3]) != (3, 12, 14) or sys.prefix == sys.base_prefix:
    raise SystemExit("Required training environment: Python 3.12.14 in a dedicated venv.")
for requirement in Path(lock_path).read_text().splitlines():
    name, expected = requirement.split("==", 1)
    try:
        version = importlib.metadata.version(name)
    except importlib.metadata.PackageNotFoundError:
        raise SystemExit(f"Training package is missing: {name}") from None
    if version != expected:
        raise SystemExit(f"Training package version mismatch: {name} has {version}, expected {expected}")
import mlx.core as mx
from mlx_lm.models import gemma4
from mlx_lm.tuner.datasets import ChatDataset
from mlx_lm.utils import load_tokenizer
if not mx.metal.is_available() or not hasattr(gemma4, "Model"):
    raise SystemExit("Pinned training stack requires Apple Metal and Gemma 4 support.")
tokenizer = load_tokenizer(Path(model_path), {"trust_remote_code": False, "local_files_only": True})
tokenizer_dataset = ChatDataset([], tokenizer, mask_prompt=True)
for name in ("train.jsonl", "valid.jsonl"):
    for row_number, line in enumerate((Path(data_path) / name).read_text().splitlines(), 1):
        try:
            tokens, offset = tokenizer_dataset.process(json.loads(line))
        except Exception:
            raise SystemExit(f"{name}:{row_number} failed the pinned tokenizer/template check.") from None
        if not 0 < offset < len(tokens) <= int(length):
            raise SystemExit(f"{name}:{row_number} has no unmasked target or exceeds {length} tokens.")
print("Pinned environment, Gemma 4 support, Metal, and chat-template lengths verified.")
"""


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(8 * 1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def stamp() -> str:
    return datetime.now(timezone.utc).isoformat()


def isolated_environment(home: Path) -> dict[str, str]:
    return {
        "PATH": os.defpath, "HOME": str(home), "LC_ALL": "C",
        "HF_HOME": str(home / "huggingface"), "XDG_CACHE_HOME": str(home / "cache"),
        "HF_HUB_OFFLINE": "1", "HF_HUB_DISABLE_TELEMETRY": "1",
        "TRANSFORMERS_OFFLINE": "1", "DO_NOT_TRACK": "1",
    }


def is_within(path: Path, parent: Path) -> bool:
    return path == parent or parent in path.parents


def hardware_preflight(run_root: Path) -> dict:
    report = {"os": platform.system(), "machine": platform.machine(), "ram_bytes": None,
              "free_disk_bytes": shutil.disk_usage(run_root).free, "gaps": []}
    if (report["os"], report["machine"]) != ("Darwin", "arm64"):
        report["gaps"].append("Training requires native Apple Silicon macOS. Data and evaluation work still run here.")
    else:
        raw = subprocess.check_output(["/usr/sbin/sysctl", "-n", "hw.memsize"], text=True).strip()
        report["ram_bytes"] = int(raw)
        if int(raw) < MIN_RAM:
            report["gaps"].append("The conservative training floor for this recipe is 24 GiB unified memory.")
    if report["free_disk_bytes"] < MIN_DISK:
        report["gaps"].append("The run location needs at least 12 GiB free disk space.")
    return report


def protected_run_root(run_root: Path, roots: tuple[Path, ...]) -> None:
    if not run_root.is_dir():
        raise ValueError("Create the dedicated private run-root directory first.")
    if any(is_within(run_root, protected) or is_within(protected, run_root) for protected in roots):
        raise ValueError("Choose a dedicated run root separate from Git, the dataset, the model and the training venv.")
    if os.name == "posix":
        info = run_root.stat()
        if info.st_uid != os.getuid() or stat.S_IMODE(info.st_mode) & 0o077:
            raise ValueError("The run-root directory must be owned by you and private (chmod 700).")


def source_commit() -> tuple[str | None, bool]:
    try:
        revision = subprocess.check_output(
            ["git", "-C", str(REPO), "rev-parse", "HEAD"], stderr=subprocess.DEVNULL, text=True,
        ).strip()
        changes = subprocess.check_output(
            ["git", "--no-optional-locks", "-C", str(REPO), "status", "--porcelain"], stderr=subprocess.DEVNULL, text=True,
        )
        return revision, not bool(changes.strip())
    except (OSError, subprocess.CalledProcessError):
        return None, False


def verify_bundle(dataset: Path, expected: str) -> dict:
    manifest_path = dataset / "manifest.json"
    if not re.fullmatch(r"[a-f0-9]{64}", expected) or sha256(manifest_path) != expected:
        raise ValueError("Dataset manifest SHA-256 does not match the reviewed pin.")
    subprocess.run([sys.executable, "-I", "-B", str(VALIDATOR), "verify-bundle", str(dataset)], check=True)
    return json.loads(manifest_path.read_text(encoding="utf-8"))


def verify_base(model_dir: Path, pin: dict) -> None:
    tracked_suffixes = {".json", ".safetensors", ".jinja", ".py", ".bin", ".npz"}
    files = {path.name for path in model_dir.iterdir() if path.suffix in tracked_suffixes}
    if files != set(pin["files"]):
        raise ValueError("The model directory does not have the exact expected model and tokenizer files.")
    for name in sorted(files):
        if sha256(model_dir / name) != pin["files"][name]:
            raise ValueError(f"Pinned base model hash mismatch: {name}")


def check_trainer_path(python: Path) -> Path:
    venv = python.parent.parent.resolve()
    if not python.is_file() or python.parent.name not in {"bin", "Scripts"} or not (venv / "pyvenv.cfg").is_file():
        raise ValueError("Point --trainer-python to the interpreter inside a dedicated training venv.")
    if is_within(venv, REPO) or venv == Path(sys.prefix).resolve():
        raise ValueError("Use a new training venv outside the repository and separate from the controller interpreter.")
    return venv


def write_json(path: Path, data: dict) -> None:
    temporary = path.with_suffix(".tmp")
    with temporary.open("x", encoding="utf-8") as file:
        json.dump(data, file, indent=2, sort_keys=True)
        file.write("\n")
    temporary.replace(path)


def execute(args, dataset: Path, report: dict) -> None:
    run = Path(report["run"])
    run.mkdir(mode=0o700, exist_ok=False)
    manifest_path = run / "experiment.json"
    report.update({"status": "preparing", "started_at": stamp()})
    write_json(manifest_path, report)
    try:
        bundle = run / "reviewed-bundle"
        bundle.mkdir()
        for name in ("manifest.json", *report["dataset"]["files"]):
            shutil.copyfile(dataset / name, bundle / name)
        verify_bundle(bundle, args.dataset_manifest_sha256)
        training_data = run / "training-input"
        training_data.mkdir()
        for name in ("train.jsonl", "valid.jsonl"):
            shutil.copyfile(bundle / name, training_data / name)

        home = run / "sandbox-home"
        home.mkdir()
        environment = isolated_environment(home)
        subprocess.run(
            [str(args.trainer_python), "-I", "-c", TRAINER_PROBE, str(args.model_dir), str(training_data),
             str(RUNTIME_LOCK), str(TRAINER_OPTIONS["max_seq_length"])],
            cwd=run, env=environment, timeout=120, check=True,
        )
        config = {**TRAINER_OPTIONS, "model": str(args.model_dir), "data": str(training_data),
                  "adapter_path": str(run / "adapter")}
        config_path = run / "trainer-config.json"
        write_json(config_path, config)
        command = [str(args.trainer_python), "-I", "-m", "mlx_lm", "lora", "--config", str(config_path)]
        report.update({"status": "running", "command": command, "config_sha256": sha256(config_path)})
        write_json(manifest_path, report)
        print(f"Training log: {run / 'training.log'}", flush=True)
        with (run / "training.log").open("xb") as log:
            subprocess.run(command, cwd=run, env=environment, stdout=log, stderr=subprocess.STDOUT, check=True)
        expected = ["adapters.safetensors", "adapter_config.json"]
        if not all((run / "adapter" / name).is_file() and (run / "adapter" / name).stat().st_size
                   for name in expected):
            raise ValueError("The trainer returned without the adapter and adapter config.")
        report["status"] = "candidate_created"
    except (Exception, KeyboardInterrupt) as error:
        report["status"] = "interrupted" if isinstance(error, KeyboardInterrupt) else "failed"
        report["error_type"] = type(error).__name__
        raise
    finally:
        report["finished_at"] = stamp()
        report["artifact_sha256"] = {
            str(path.relative_to(run)): sha256(path)
            for path in sorted(run.rglob("*"))
            if path.is_file() and (path.parent.name == "adapter" or path.name in {"training.log", "trainer-config.json"})
        }
        write_json(manifest_path, report)


def main() -> None:
    cli = argparse.ArgumentParser(description=__doc__)
    mode = cli.add_mutually_exclusive_group(required=True)
    mode.add_argument("--dry-run", action="store_true", help="Verify inputs and report capability; write nothing.")
    mode.add_argument("--execute", action="store_true", help="Run the later smoke recipe on a supported training host.")
    cli.add_argument("--isolated-host-confirmed", action="store_true", help="Confirm this host is reserved for training.")
    cli.add_argument("--dataset", type=Path, required=True, help="Fresh, approved assembly outside Git.")
    cli.add_argument("--dataset-manifest-sha256", required=True, help="Hash recorded during maintainer review.")
    cli.add_argument("--run-root", type=Path, required=True, help="Existing, private, dedicated output directory.")
    cli.add_argument("--run-id", required=True, help="Unique, human-readable experiment ID.")
    cli.add_argument("--model-dir", type=Path, help="Local snapshot directory. No download is performed.")
    cli.add_argument("--trainer-python", type=Path, help="Interpreter inside the separate pinned training venv.")
    args = cli.parse_args()
    try:
        if not re.fullmatch(r"[a-z0-9][a-z0-9_-]{2,62}", args.run_id):
            raise ValueError("Run ID must be 3–63 lowercase letters, digits, hyphens or underscores.")
        dataset = args.dataset.expanduser().resolve()
        run_root = args.run_root.expanduser().resolve()
        args.model_dir = args.model_dir.expanduser().resolve() if args.model_dir else None
        args.trainer_python = args.trainer_python.expanduser().absolute() if args.trainer_python else None
        training_venv = check_trainer_path(args.trainer_python) if args.trainer_python else None
        protected = (REPO, dataset) + tuple(path for path in (args.model_dir, training_venv) if path)
        protected_run_root(run_root, protected)
        run = run_root / args.run_id
        if os.path.lexists(run):
            raise ValueError("Experiment output already exists. Keep it and choose a new run ID.")
        if args.execute and is_within(dataset, REPO):
            raise ValueError("Assemble the approved dataset outside the Git checkout.")

        hardware = hardware_preflight(run_root)
        gaps = hardware["gaps"]
        if not args.isolated_host_confirmed:
            gaps.append("Confirm this is a dedicated training host with --isolated-host-confirmed.")
        if not args.trainer_python:
            gaps.append("Supply --trainer-python from the separate pinned training venv.")
        if not args.model_dir:
            gaps.append("Supply --model-dir for the verified local pinned snapshot.")
        commit, clean = source_commit()
        if not clean:
            gaps.append("Only a clean Git checkout may start training.")
        bundle = verify_bundle(dataset, args.dataset_manifest_sha256)
        base = json.loads(MODEL_PIN.read_text(encoding="utf-8"))
        if args.model_dir:
            verify_base(args.model_dir, base)

        report = {"experiment_id": args.run_id, "run": str(run), "source_commit": commit,
                  "source_file_sha256": {str(path.relative_to(REPO)): sha256(path)
                                         for path in (Path(__file__).resolve(), VALIDATOR, MODEL_PIN, RUNTIME_LOCK)},
                  "hardware": hardware, "base": base, "base_bytes_verified": bool(args.model_dir),
                  "dataset_manifest_sha256": args.dataset_manifest_sha256, "dataset": bundle,
                  "trainer_packages": RUNTIME_LOCK.read_text(encoding="utf-8").splitlines(),
                  "trainer_python_version": "3.12.14", "options": TRAINER_OPTIONS, "candidate": True}
        if args.dry_run:
            report["status"] = "dry_run_only"
            report["training_environment_probe"] = "Runs after input staging and before model loading on execution."
            print(json.dumps(report, indent=2, sort_keys=True))
            return
        if gaps:
            raise ValueError("Training preflight blocked: " + " ".join(gaps))
        execute(args, dataset, report)
    except (ValueError, OSError, subprocess.SubprocessError) as error:
        cli.exit(2, f"{error}\n")
    except KeyboardInterrupt:
        cli.exit(130, "Interrupted. Any experiment files are retained.\n")


if __name__ == "__main__":
    main()
