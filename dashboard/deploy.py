"""One-time deploy: creates the dataset repo and the Space, uploads data and app, sets Space variables/secrets.

Run after `hf auth login`. Optional: export HF_READ_TOKEN=<read-only token> so the Space can read a private dataset.
"""
import os
from pathlib import Path

from huggingface_hub import HfApi

here = Path(__file__).parent
api = HfApi()
user = api.whoami()["name"]
space, dataset = f"{user}/rorodj-training-dashboard", f"{user}/rorodj-training-metrics"
api.create_repo(dataset, repo_type="dataset", private=True, exist_ok=True)
api.upload_folder(folder_path=str(here / "data"), repo_id=dataset, repo_type="dataset", commit_message="initial metrics")
api.create_repo(space, repo_type="space", space_sdk="gradio", exist_ok=True)
for name in ("app.py", "requirements.txt", "README.md"):
    api.upload_file(path_or_fileobj=str(here / name), path_in_repo=name, repo_id=space, repo_type="space")
api.add_space_variable(space, "DASH_DATA_REPO", dataset)
if token := os.environ.get("HF_READ_TOKEN"):
    api.add_space_secret(space, "HF_TOKEN", token)
else:
    print("No HF_READ_TOKEN set: add a read-only HF_TOKEN secret in the Space settings (the dataset is private).")
print(f"Space:   https://huggingface.co/spaces/{space}\nDataset: https://huggingface.co/datasets/{dataset}")
