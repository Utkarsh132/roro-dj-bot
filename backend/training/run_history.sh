#!/usr/bin/env bash
set -euo pipefail
BACK=$(cd "$(dirname "$0")/.." && pwd)
cd "$BACK"
RUN=v5-history
MODEL=/Users/utkarshrv/.cache/huggingface/hub/models--unsloth--gemma-4-E4B-it-UD-MLX-4bit/snapshots/549bd405037d98ba91de026f851569932fd73d3b
if [[ -e training/adapters/$RUN || -e training/logs/$RUN.log ]]; then
  echo "Run already exists; preserving it." >&2
  exit 2
fi
mkdir -p training/logs
PYTHON="$BACK/.venv-train/bin/python"
export PYTHONUNBUFFERED=1
"$PYTHON" - <<'PY'
import json
from pathlib import Path
m=json.loads(Path('training/data_history_v5/manifest.json').read_text())
assert not any(m['exact_prompt_overlap_counts'].values())
assert not any(m['concept_overlap_counts'].values())
print('Validated history dataset:',m['counts'])
PY
"$PYTHON" -m mlx_lm.lora --model "$MODEL" --train --data training/data_history_v5 \
  --adapter-path training/adapters/$RUN --iters 400 --batch-size 1 --num-layers 8 \
  --max-seq-length 512 --grad-checkpoint --mask-prompt --learning-rate 0.00001 \
  --seed 17 --val-batches 20 --steps-per-eval 100 --save-every 100 --steps-per-report 10 \
  2>&1 | tee training/logs/$RUN.log
export RORODJ_MODEL_REVISION=549bd405037d98ba91de026f851569932fd73d3b
export RORODJ_DATA_LICENSE="Project-authored factual summaries and examples; linked source materials retain their own rights"
"$PYTHON" training/write_run_provenance.py --run "$RUN" --model unsloth/gemma-4-E4B-it-UD-MLX-4bit \
  --iterations 400 --data training/data_history_v5 --adapter training/adapters/$RUN --log training/logs/$RUN.log
"$PYTHON" - <<'PY'
import json,hashlib
from pathlib import Path
p=Path('training/run_provenance/v5-history.json');r=json.loads(p.read_text())
r['training']['mask_prompt']=True
r['training']['learning_rate']=0.00001
r['training']['seed']=17
r['training']['val_batches']=20
r['training']['command']='Exact command saved in training/run_history.sh; adapter_config.json contains resolved arguments'
for file in ['training/run_history.sh','training/build_history_dataset.py','training/sources/music_history_2026-10-04.json']:
 r['source']['file_sha256']['backend/'+file]=hashlib.sha256(Path(file).read_bytes()).hexdigest()
r['model']['license']='UNVERIFIED; existing model card/terms require independent review before release'
p.write_text(json.dumps(r,indent=2)+'\n')
PY
