"""Summarise the training dataset mix into data/dataset_stats.json."""
from __future__ import annotations

import json
import re
import sys
from collections import Counter
from pathlib import Path

SRC = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).parent.parent / "backend/training/data"
OUT = Path(__file__).parent / "data" / "dataset_stats.json"
RULES = [
    ("Camelot", re.compile(r"\b\d{1,2}[AB]\b")),
    ("Chord check", re.compile(r"chord", re.I)),
    ("Scales", re.compile(r"notes (are )?in|diatonic", re.I)),
    ("Tempo", re.compile(r"\bBPM\b")),
    ("Transpose", re.compile(r"transpos", re.I)),
    ("Studio context", re.compile(r"studio|peak|clipping|dBFS", re.I)),
    ("Set plan", re.compile(r"\bset\b|plan", re.I)),
    ("Unknown track", re.compile(r"\bby\b.*['\"]|['\"].*\bby\b", re.I)),
]


def category(prompt: str) -> str:
    return next((name for name, rx in RULES if rx.search(prompt)), "Role, honesty, other")


stats = {"splits": {}, "categories": {}, "avg_chars": {}}
for f in sorted(SRC.glob("*.jsonl")):
    examples = [json.loads(line) for line in f.open()]
    rows = [row["messages"] for row in examples]
    stats["splits"][f.stem] = len(rows)
    # New datasets carry source-of-truth tags. Keep text inference only for
    # historical JSONL files that predate generation-time metadata.
    stats["categories"][f.stem] = dict(Counter(
        row.get("category") or category(row["messages"][1]["content"])
        for row in examples
    ))
    stats["avg_chars"][f.stem] = round(sum(len(r[-1]["content"]) for r in rows) / max(len(rows), 1))
OUT.parent.mkdir(parents=True, exist_ok=True)
OUT.write_text(json.dumps(stats, indent=2))
print(stats["splits"])
