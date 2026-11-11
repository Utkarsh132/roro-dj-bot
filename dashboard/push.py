"""Keep the local data/ folder synced to a Hugging Face dataset repo so the Space shows live metrics."""
import argparse
import hashlib
import time
from pathlib import Path

from huggingface_hub import HfApi


def fingerprint(folder: Path) -> str:
    parts = [f"{f}:{f.stat().st_mtime_ns}:{f.stat().st_size}" for f in sorted(folder.rglob("*")) if f.is_file()]
    return hashlib.md5("".join(parts).encode()).hexdigest()


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--repo", required=True, help="e.g. yourname/rorodj-training-metrics")
    ap.add_argument("--data", default=str(Path(__file__).parent / "data"))
    ap.add_argument("--every", type=int, default=20)
    ap.add_argument("--public", action="store_true")
    a = ap.parse_args()
    api, folder, last = HfApi(), Path(a.data), ""
    api.create_repo(a.repo, repo_type="dataset", private=not a.public, exist_ok=True)
    print(f"syncing {folder} -> {a.repo} every {a.every}s (Ctrl+C to stop)")
    while True:
        fp = fingerprint(folder)
        if fp != last:
            api.upload_folder(folder_path=str(folder), repo_id=a.repo, repo_type="dataset", commit_message="metrics update")
            last = fp
            print(time.strftime("%H:%M:%S"), "pushed")
        time.sleep(a.every)
