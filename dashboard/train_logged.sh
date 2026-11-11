#!/usr/bin/env bash
# Usage: dashboard/train_logged.sh v5 800 [training/data_candidate]
set -euo pipefail
RUN=${1:?run name, e.g. v5}; ITERS=${2:?iterations, e.g. 800}
DATA_DIR=${3:-training/data_candidate}
MODEL=unsloth/gemma-4-E4B-it-UD-MLX-4bit
if [[ ! "$RUN" =~ ^[A-Za-z0-9._-]{1,64}$ ]]; then
  echo "Invalid run name: use letters, numbers, dot, underscore or hyphen." >&2
  exit 2
fi
ROOT=$(cd "$(dirname "$0")/.." && pwd); BACK="$ROOT/backend"
LOG="$BACK/training/logs/$RUN.log"
ADAPTER_DIR="$BACK/training/adapters/$RUN"
if [[ -e "$LOG" || -e "$ADAPTER_DIR/adapters.safetensors" || -e "$BACK/training/run_provenance/$RUN.json" ]]; then
  echo "Run label '$RUN' already has output. Choose a new label to preserve prior artifacts." >&2
  exit 2
fi
mkdir -p "$BACK/training/logs"
: > "$LOG"
source "$BACK/.venv-train/bin/activate"
export PYTHONUNBUFFERED=1
cd "$BACK"
python - "$DATA_DIR/manifest.json" <<'PY'
import json, sys
from pathlib import Path
path = Path(sys.argv[1])
if not path.is_file():
    raise SystemExit(f"Refusing to train without a dataset manifest: {path}")
manifest = json.loads(path.read_text())
exact_overlaps = manifest.get("exact_prompt_overlap_counts")
concept_overlaps = manifest.get("concept_overlap_counts")
if not exact_overlaps or not concept_overlaps:
    raise SystemExit("Refusing to train: dataset manifest is missing prompt/concept overlap checks")
if any(value != 0 for value in exact_overlaps.values()):
    raise SystemExit("Refusing to train: dataset manifest reports exact prompt overlap")
if any(value != 0 for value in concept_overlaps.values()):
    raise SystemExit("Refusing to train: dataset manifest reports concept overlap")
print(f"Training data manifest accepted: {manifest.get('dataset_version')} ({manifest.get('counts')})")
PY
mkdir -p "$ADAPTER_DIR"
python "$ROOT/dashboard/mlx_log.py" follow --run "$RUN" --log "$LOG" --total "$ITERS" \
  --config "$ADAPTER_DIR/adapter_config.json" &
FOLLOW=$!
trap 'kill $FOLLOW 2>/dev/null || true' EXIT
mlx_lm.lora --model "$MODEL" --train \
  --data "$DATA_DIR" --adapter-path "training/adapters/$RUN" \
  --iters "$ITERS" --batch-size 1 --num-layers 8 --max-seq-length 512 --grad-checkpoint 2>&1 | tee "$LOG"
python "$BACK/training/write_run_provenance.py" --run "$RUN" --model "$MODEL" \
  --iterations "$ITERS" --data "$DATA_DIR" --adapter "training/adapters/$RUN" \
  --log "training/logs/$RUN.log"
cp "$BACK/training/run_provenance/$RUN.json" "$ROOT/dashboard/data/runs/$RUN/provenance.json"
