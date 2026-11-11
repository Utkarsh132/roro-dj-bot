"""Parse mlx_lm.lora logs into dashboard metrics. Modes: `once` (whole file) and `follow` (live)."""
from __future__ import annotations

import argparse
import csv
import json
import re
import shutil
import time
from pathlib import Path

ANSI = re.compile(r"\x1b\[[0-9;?]*[A-Za-z]")
NEW_TRAIN = re.compile(r"^\s*(\d+)\s+(\d+\.\d+)\s*[▲▼]?\s+(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)\s*([kM]?)\s*$")
NEW_VAL = re.compile(r"^\s*(\d+)\s+val\s+(\d+\.\d+)\s+(\d+(?:\.\d+)?)s")
OLD_TRAIN = re.compile(r"Iter (\d+): Train loss (\d+\.\d+).*?Tokens/sec (\d+(?:\.\d+)?).*?Trained Tokens (\d+)")
OLD_VAL = re.compile(r"Iter (\d+): Val loss (\d+\.\d+)")
FIELDS = ["iter", "train_loss", "val_loss", "tok_s", "tokens", "val_time", "ts"]


def parse_line(line: str) -> dict | None:
    line = ANSI.sub("", line)
    if m := NEW_VAL.match(line):
        return {"iter": int(m[1]), "val_loss": float(m[2]), "val_time": float(m[3])}
    if m := NEW_TRAIN.match(line):
        scale = {"k": 1e3, "M": 1e6}.get(m[5], 1)
        return {"iter": int(m[1]), "train_loss": float(m[2]), "tok_s": float(m[3]), "tokens": round(float(m[4]) * scale)}
    if m := OLD_VAL.search(line):
        return {"iter": int(m[1]), "val_loss": float(m[2])}
    if m := OLD_TRAIN.search(line):
        return {"iter": int(m[1]), "train_loss": float(m[2]), "tok_s": float(m[3]), "tokens": int(m[4])}
    return None


def write_status(out: Path, run: str, total: int | None, state: str, note: str = "") -> None:
    (out / "status.json").write_text(json.dumps({"run": run, "total_iters": total, "state": state, "note": note, "updated": time.time()}))


def split_lines(text: str) -> list[str]:
    return [p for p in re.split(r"[\r\n]+", text) if p.strip()]


def once(args) -> None:
    out = Path(args.data) / "runs" / args.run
    out.mkdir(parents=True, exist_ok=True)
    rows = [r for line in split_lines(Path(args.log).read_text(errors="ignore")) if (r := parse_line(line))]
    with (out / "metrics.csv").open("w", newline="") as f:
        w = csv.DictWriter(f, FIELDS)
        w.writeheader()
        w.writerows(rows)
    last = max((r["iter"] for r in rows), default=0)
    state = "finished" if args.total and last >= args.total else "partial"
    write_status(out, args.run, args.total, state, args.note)
    print(f"{args.run}: {len(rows)} rows, last iter {last}")


def follow(args) -> None:
    out = Path(args.data) / "runs" / args.run
    out.mkdir(parents=True, exist_ok=True)
    log, csv_path = Path(args.log), out / "metrics.csv"
    with csv_path.open("w", newline="") as f:
        csv.DictWriter(f, FIELDS).writeheader()
    write_status(out, args.run, args.total, "waiting")
    pos, carry, config_copied = 0, "", False
    try:
        while True:
            if args.config and not config_copied and Path(args.config).exists():
                shutil.copy(args.config, out / "config.json")
                config_copied = True
            if log.exists():
                with log.open("r", errors="ignore") as f:
                    f.seek(pos)
                    chunk = f.read()
                    pos = f.tell()
                text = carry + chunk
                carry = "" if text.endswith(("\n", "\r")) else re.split(r"[\r\n]", text)[-1]
                lines = split_lines(text)[:-1] if carry else split_lines(text)
                rows = [dict(r, ts=time.time()) for line in lines if (r := parse_line(line))]
                if rows:
                    with csv_path.open("a", newline="") as f:
                        csv.DictWriter(f, FIELDS).writerows(rows)
                    done = args.total and max(r["iter"] for r in rows) >= args.total
                    write_status(out, args.run, args.total, "finished" if done else "running")
                    if done:
                        time.sleep(3)
                        return
            time.sleep(args.poll)
    except KeyboardInterrupt:
        write_status(out, args.run, args.total, "stopped")


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("mode", choices=["once", "follow"])
    ap.add_argument("--run", required=True)
    ap.add_argument("--log", required=True)
    ap.add_argument("--total", type=int)
    ap.add_argument("--data", default=str(Path(__file__).parent / "data"))
    ap.add_argument("--config")
    ap.add_argument("--note", default="")
    ap.add_argument("--poll", type=float, default=1.0)
    a = ap.parse_args()
    once(a) if a.mode == "once" else follow(a)
