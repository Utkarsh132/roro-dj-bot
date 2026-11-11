"""Capture one app-level model run for the roroDJ comparison matrix.

Start the API against the base model or one LoRA adapter, then invoke this script
once with the matching --run-label. Every run uses the same challenge file, chat
payloads, production prompt construction, and shared temperature/token settings.
Responses are saved for human scoring; no automatic model-quality score is claimed.
"""
import argparse
import json
import sys
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path

import httpx

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_CASES = ROOT / "evaluation" / "industry_challenge.json"
DEFAULT_OUTPUT = ROOT / "evaluation" / "results"


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--api", default="http://localhost:8000")
    parser.add_argument("--run-label", required=True, choices=("base", "v1", "v2", "v3", "v4"))
    parser.add_argument("--cases", type=Path, default=DEFAULT_CASES)
    parser.add_argument("--out-dir", type=Path, default=DEFAULT_OUTPUT)
    args = parser.parse_args()

    suite = json.loads(args.cases.read_text(encoding="utf-8"))
    captured_at = datetime.now(timezone.utc).isoformat()
    records = []
    with httpx.Client(timeout=240) as client:
        try:
            health_response = client.get(f"{args.api.rstrip('/')}/health", timeout=10)
            health_response.raise_for_status()
            health = health_response.json()
        except Exception as exc:
            sys.exit(f"Backend is not reachable at {args.api}: {exc}")
        if health.get("provider") != "mlx":
            sys.exit(f"Expected the MLX provider for base/v1-v4 comparison; /health reported {health!r}")
        if health.get("run_label") != args.run_label:
            sys.exit(f"Run label mismatch: requested {args.run_label!r}, /health reports {health.get('run_label')!r}. "
                     "Restart the API with RORODJ_RUN_LABEL set to this run label.")

        for case in suite["cases"]:
            session_id = f"eval-{args.run_label}-{uuid.uuid4().hex[:12]}"
            turns = case.get("turns") or [case["prompt"]]
            replies = []
            elapsed_seconds = []
            error = None
            for turn in turns:
                payload = {
                    "session_id": session_id,
                    "role": case.get("role", "general"),
                    "message": turn,
                    "studio": case.get("studio"),
                    "web": case.get("web", True),
                }
                started = time.monotonic()
                try:
                    response = client.post(f"{args.api.rstrip('/')}/api/v1/chat", json=payload)
                    response.raise_for_status()
                    body = response.json()
                    replies.append({
                        "prompt": turn,
                        "reply": body["reply"],
                        "provider": body.get("provider"),
                        "sources": body.get("sources", []),
                    })
                except Exception as exc:
                    error = f"{type(exc).__name__}: {exc}"
                    replies.append({"prompt": turn, "error": error})
                    break
                finally:
                    elapsed_seconds.append(round(time.monotonic() - started, 3))
            records.append({
                "suite_id": suite["suite_id"],
                "review_status": suite["status"],
                "run_label": args.run_label,
                "captured_at": captured_at,
                "health": health,
                "case_id": case["id"],
                "category": case["category"],
                "expected_path": case["path"],
                "rubric": case["rubric"],
                "turns": replies,
                "elapsed_seconds": elapsed_seconds,
                "error": error,
            })
            status = "ERROR" if error else "captured"
            print(f"[{status:8}] {case['id']} ({elapsed_seconds[-1] if elapsed_seconds else 0:.1f}s)")

    args.out_dir.mkdir(parents=True, exist_ok=True)
    output = args.out_dir / f"{args.run_label}-{datetime.now():%Y%m%d-%H%M%S}.json"
    output.write_text(json.dumps({
        "run_label": args.run_label,
        "captured_at": captured_at,
        "api": args.api,
        "health": health,
        "suite_id": suite["suite_id"],
        "suite_review_status": suite["status"],
        "generation_contract": suite["run_contract"],
        "records": records,
        "human_scores": None,
    }, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"Saved unscored responses to {output}")


if __name__ == "__main__":
    main()
