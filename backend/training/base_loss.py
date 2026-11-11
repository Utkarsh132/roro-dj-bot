"""Compare validation loss: base model vs LoRA adapter.

Run from backend/ with the training venv:
    python training/base_loss.py                       # base and adapter
    python training/base_loss.py --adapter training/adapters/v1
"""
import argparse
import json
from pathlib import Path

import mlx.core as mx
import mlx.nn as nn
from mlx_lm import load

MODEL = "unsloth/gemma-4-E4B-it-UD-MLX-4bit"
MAX_LEN = 512


def eval_loss(model, tok, path):
    total, count = 0.0, 0
    for line in Path(path).read_text().splitlines():
        if not line.strip():
            continue
        msgs = json.loads(line)["messages"]
        ids = tok.apply_chat_template(msgs, tokenize=True)[:MAX_LEN]
        if len(ids) < 2:
            continue
        x = mx.array(ids)[None]
        logits = model(x[:, :-1])
        loss = nn.losses.cross_entropy(logits, x[:, 1:], reduction="mean")
        mx.eval(loss)
        total += loss.item() * (len(ids) - 1)
        count += len(ids) - 1
    return total / count


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--model", default=MODEL)
    ap.add_argument("--adapter", default="training/adapters/smoke")
    ap.add_argument("--data", default="training/data/valid.jsonl")
    args = ap.parse_args()

    model, tok = load(args.model)
    base = eval_loss(model, tok, args.data)
    print(f"base loss:    {base:.4f}")
    del model

    model, tok = load(args.model, adapter_path=args.adapter)
    tuned = eval_loss(model, tok, args.data)
    print(f"adapter loss: {tuned:.4f}  ({args.adapter})")
    print(f"difference:   {base - tuned:+.4f} (positive = adapter better)")


if __name__ == "__main__":
    main()
