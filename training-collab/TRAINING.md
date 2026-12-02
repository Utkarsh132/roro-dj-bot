# Try a LoRA experiment later

Start with reviewed examples and evaluation. Ashu and Snehil can write and validate contributions on macOS, Linux or Windows with Python 3.10+ and Git. Utkarsh approves a dataset and runs the full-answer comparisons. This guide's MLX training path requires native Apple Silicon macOS.

The current base is `unsloth/gemma-4-E4B-it-UD-MLX-4bit` at revision `549bd405037d98ba91de026f851569932fd73d3b`. [The base pin](base-model.json) identifies the exact weight shards, model configuration, tokenizer and chat template by SHA-256. A LoRA adapter is a small additional set of learned weights kept separately from that base. A training run's loss measures fit to targets. To judge improvement, compare separate answers from the same base with and without the candidate and score both technical and creative work.

## Prepare a dataset

Run commands from the root of a fresh checkout. The paths in these examples reserve a private directory outside the checkout. Use a fresh dataset and run name for each experiment. The maintainer keeps `final-holdout.jsonl` outside Git and supplies it to the assembler for overlap checks. Contributors should never receive it in their training data. The runner receives a locally assembled dataset directly from Utkarsh.

```bash
TRAINING_ROOT="$HOME/.rorodj-training"
mkdir -p "$TRAINING_ROOT/runs" "$TRAINING_ROOT/datasets"
chmod 700 "$TRAINING_ROOT" "$TRAINING_ROOT/runs" "$TRAINING_ROOT/datasets"

DATASET="$TRAINING_ROOT/datasets/approved-2026-12-02"
python3 backend/training/collaboration/dataset.py assemble \
  --holdout "$TRAINING_ROOT/final-holdout.jsonl" --output "$DATASET"

shasum -a 256 "$DATASET/manifest.json"
```

Record the manifest checksum (the 64 hexadecimal characters printed on the left) alongside the approval. Use that recorded value for subsequent commands. Initial contributed rows are drafts and will not produce an approved training bundle before review. Keep prompt families together within splits, and have the owner review for semantic duplicates. The assembled bundle can include a shared test split. The smoke trainer receives only the training and validation files.

## Perform a dry run

A dry run needs no MLX installation or GPU. It verifies the approved bundle and prints the candidate settings and eligibility gaps without writing experiment files. The commands below use macOS or Linux shell syntax. On Windows run the same Python commands with quoted Windows paths, create the directories in File Explorer, and measure the checksum with `Get-FileHash -Algorithm SHA256` in PowerShell.

```bash
MANIFEST_SHA="<paste-the-maintainer-recorded-64-character-hash>"
RUN_ID="smoke-2026-12-02-01"
python3 training-collab/run_training.py --dry-run \
  --dataset "$DATASET" --dataset-manifest-sha256 "$MANIFEST_SHA" \
  --run-root "$TRAINING_ROOT/runs" --run-id "$RUN_ID"
```

A successful dry run confirms the file contract. Check `hardware.gaps` in its output before scheduling execution. Existing run IDs are refused, including for a dry run. The guard checks for 24 GiB or more of unified memory, Apple Silicon macOS, and 12 GiB free disk space in the output location. These are conservative entry requirements for this small recipe. Memory pressure and actual throughput still depend on the machine. On the 16 GiB development Mac, stop at the data and evaluation workflow. Keep serving work separate from training.

## Run a small smoke experiment on a supported host

1. Have Utkarsh confirm the dataset, license, snapshot hash, and a dedicated training host. Use a separate machine or reserve a suitable machine for training.
2. Install Python 3.12.14 in a separate environment. Use the reviewed package pins in [requirements-mlx-arm64.txt](requirements-mlx-arm64.txt). The downloaded base snapshot should be the pinned revision, or a verified copy from the private checkpoint recovery instructions.
3. Add the absolute local snapshot directory to the commands below. The runner verifies every pinned artifact and blocks network downloads at the standard Hugging Face and Transformers clients. The trainer receives no inherited token, production configuration or tracking credentials. It rejects a dirty Git checkout and can only write to a new run directory. The training subprocess uses the verified local snapshot as input and writes the adapter into the new run directory. Its trainer inputs exclude the shared test split.

```bash
python3.12 -m venv "$TRAINING_ROOT/mlx-env"
TRAINER_PYTHON="$TRAINING_ROOT/mlx-env/bin/python"
"$TRAINER_PYTHON" -m pip install -r training-collab/requirements-mlx-arm64.txt
MODEL_DIR="/absolute/path/to/verified/snapshot-directory"

python3 training-collab/run_training.py --dry-run --isolated-host-confirmed \
  --dataset "$DATASET" --dataset-manifest-sha256 "$MANIFEST_SHA" \
  --run-root "$TRAINING_ROOT/runs" --run-id "$RUN_ID" \
  --model-dir "$MODEL_DIR" --trainer-python "$TRAINER_PYTHON"
```

When the dry run has no gaps and Utkarsh gives execution approval, use the same command with `--execute` instead of `--dry-run`. The execution first verifies the exact Python and package versions, Metal support, and every chat's length and final assistant target against the real tokenizer without loading weights. It then uses a fixed three-iteration LoRA smoke recipe with a 256-token sequence limit, batch size 1, two adapted layers, rank 4, gradient checkpointing, final-assistant-only loss masking, and seed 17. This recipe was checked against the installed trainer's config and tokenizer interfaces. It has not been run on model weights. A successful smoke attempt is evidence that the hardware and data pipeline can run the recipe.

## Read the results and recover

Each run has an `experiment.json` with the source commit, base and dataset digests, hardware, runtime package pins, options, status, and output hashes. The trainer writes `training.log` and any candidate adapter inside that same experiment directory. Keep these records private and keep the original base and serving configuration intact.

- **Dataset failure.** Re-open the validator error, fix the contributor example or provenance, get review and assemble a new directory. Update the approved SHA after review. If the tokenizer reports an overlength row, shorten the original reviewed conversation and reassemble.
- **Package or Metal failure.** Check the exact runtime pins and use a supported host. Continue preparing examples and evaluating answers on your current machine.
- **Interrupted run or out of memory.** Keep the log, partial candidate, and manifest. They describe a failed experiment. Use a new run ID after resolving the cause. Never rename a partial adapter into a serving location.
- **Candidate created.** Evaluate against the unchanged base, using the same parameters and prompts. Compare full answers, assess both tracks, check privacy, conversations, Stop and recovery. Have Utkarsh explicitly approve and select a candidate in a separate release decision. A Git pull request merges source and data files. Blending trained weights is a separate model experiment with its own validation.
