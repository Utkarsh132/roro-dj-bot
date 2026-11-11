"""Capture real, resumable app responses to a separate semantic challenge set.

No training or automatic semantic pass claims. Run once per frozen runtime:
  .venv/bin/python scripts/evaluate_workflows.py --label base-workflows-20261005
"""
import argparse
import asyncio
from collections import Counter
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
from uuid import uuid4
import re
import time

import httpx

ROOT = Path(__file__).resolve().parents[1]
DIRECT_PROVIDERS = {"theory", "studio", "guided", "planner", "capability", "evidence", "pronunciation"}


def percentile(values, probability):
    values = sorted(values)
    return round(values[round((len(values) - 1) * probability)], 3) if values else None


def summary(rows, label, target):
    model = [row for row in rows if row.get("provider") not in DIRECT_PROVIDERS | {None}]
    return {
        "label": label, "updated_at": datetime.now(timezone.utc).isoformat(),
        "completed_turns": len(rows), "target_turns": target,
        "errors": sum(bool(row.get("error")) for row in rows),
        "truncated": sum(bool(row.get("performance", {}).get("output_truncated")) for row in rows),
        "providers": dict(Counter(row.get("provider") or "error" for row in rows)),
        "first_text_p50_seconds": percentile([row["first_text_seconds"] for row in model
                                               if row.get("first_text_seconds") is not None], .5),
        "first_text_p95_seconds": percentile([row["first_text_seconds"] for row in model
                                               if row.get("first_text_seconds") is not None], .95),
        "total_p50_seconds": percentile([row["total_seconds"] for row in model], .5),
        "total_p95_seconds": percentile([row["total_seconds"] for row in model], .95),
        "response_modes": {mode: {
            "turns": len(group),
            "first_text_p50_seconds": percentile([r['first_text_seconds'] for r in group if r.get('first_text_seconds') is not None], .5),
            "total_p50_seconds": percentile([r['total_seconds'] for r in group], .5),
            "retries": sum((r.get('quality') or r.get('error_details') or {}).get('retry_count', 0) for r in group),
        } for mode, group in {
            'application': [r for r in rows if r.get('provider') in DIRECT_PROVIDERS],
            'ordinary_model': [r for r in model if not (r.get('quality') or {}).get('buffered')],
            'buffered_model': [r for r in model if (r.get('quality') or {}).get('buffered')],
            'failure': [r for r in rows if r.get('error')],
        }.items()},
        "review_status": "Semantic review required; transport completion is not an answer-quality pass.",
        "comparison_limits": "Sequential runs on one host; prompt-cache and host drift affect timing. "
                             "Online source variation, if enabled, affects news comparisons.",
    }


def variants(case, long_ids):
    yield case["id"], case
    if case["id"] in long_ids:
        padded = dict(case)
        note = "Project note: I keep arrangement revisions and compare musical clarity. This is background, not a task or factual source. "
        padding = "\n\nAdditional project context:\n" + (note * 16)[:1800]
        if "prompt" in case:
            padded["prompt"] = case["prompt"] + padding
        else:
            padded["turns"] = [{**turn, "content": turn["content"] + padding} for turn in case["turns"]]
        yield case["id"] + "-long", padded


async def run(args):
    fixture = args.fixture.resolve()
    suite = json.loads(fixture.read_text())
    fixture_hash = hashlib.sha256(fixture.read_bytes()).hexdigest()
    cases = suite["cases"]
    if args.case_ids:
        selected = set(args.case_ids.split(","))
        if selected - {case["id"] for case in cases}:
            raise ValueError("Unknown selected case ID")
        cases = [case for case in cases if case["id"] in selected]
    long_ids = set(args.long_ids.split(",")) if args.long_ids else set()
    all_cases = [variant for case in cases for variant in variants(case, long_ids)]
    target = sum(len(case.get("turns", [case])) for _, case in all_cases)
    out = ROOT / "evaluation" / f"workflows-{args.label}.jsonl"
    rows = [json.loads(line) for line in out.read_text().splitlines()] if out.exists() else []
    done = {row["id"] for row in rows}
    async with httpx.AsyncClient(timeout=httpx.Timeout(120)) as client:
        health = (await client.get(args.url + "/health")).json()
        if any(row.get("runtime") != health or row.get("fixture_sha256") != fixture_hash for row in rows):
            raise RuntimeError("Runtime or challenge changed; use a new label to retain original evidence")
        for case_id, case in all_cases:
            turns = case.get("turns", [{"role": "user", "content": case.get("prompt", "")}])
            session_id = f"{args.session_prefix}-{args.label}-{case_id}"
            if len(session_id) > 100:
                raise ValueError("Label/session ID too long")
            for index, turn in enumerate(turns):
                row_id = f"{case_id}:{index}"
                if row_id in done:
                    continue
                request = {"session_id": session_id, "message": turn["content"],
                           "role": case["role"], "web": args.online, "client_turn_id": str(uuid4())}
                started_at = datetime.now(timezone.utc).isoformat()
                start = time.perf_counter()
                first = None
                parts, answer, error = [], None, None
                error_events, statuses = [], []
                try:
                    async with client.stream("POST", args.url + "/api/v1/chat/stream", json=request) as response:
                        response.raise_for_status()
                        async for line in response.aiter_lines():
                            if not line.strip():
                                continue
                            event = json.loads(line)
                            if event["type"] == "delta":
                                if first is None:
                                    first = time.perf_counter() - start
                                parts.append(event["text"])
                            elif event["type"] == "done":
                                answer = event["response"]
                            elif event["type"] == "status":
                                statuses.append({"stage": event["stage"], "elapsed_seconds": round(time.perf_counter()-start, 3)})
                            elif event["type"] == "error":
                                error = event["message"]
                                error_events.append(event)
                    if not answer and not error:
                        error = "Missing completion event"
                except (httpx.HTTPError, ValueError, KeyError) as exc:
                    error = f"{type(exc).__name__}: {exc}"
                reply = (answer or {}).get("reply", "".join(parts))
                sources = (answer or {}).get("sources", [])
                readback_response = await client.get(args.url + "/api/v1/sessions/" + session_id)
                readback = readback_response.json() if readback_response.status_code == 200 else None
                flags = []
                if answer and reply != "".join(parts).strip():
                    flags.append("stream/completion mismatch")
                groups = re.findall(r"\[([^\[\]\n]{1,100})\]", reply)
                cited = {f"[{marker}]" for group in groups
                         for marker in re.findall(r"\b(?:KB)?[1-9]\d*\b", group)}
                known = {source.get("marker") for source in sources}
                if cited - known:
                    flags.append("unresolved citation marker")
                if answer and (await client.get(args.url + "/api/v1/sessions/" + session_id)).json()["messages"][-1].get("sources", []) != sources:
                    flags.append("stored sources differ from returned sources")
                if answer and readback['messages'][-1].get('tool_evidence', []) != answer.get('tool_evidence', []):
                    flags.append('stored tool evidence differs from returned evidence')
                request_id = (answer or {}).get('quality', {}).get('request_id') or next((e.get('request_id') for e in error_events), None)
                candidates = []
                if args.trace_dir and request_id:
                    for trace in sorted(Path(args.trace_dir).glob(request_id + '-attempt-*.json')):
                        candidates.append(json.loads(trace.read_text()))
                row = {"id": row_id, "case_id": case_id, "category": case["category"],
                       "role": case["role"], "turn_index": index, "rubric": case["rubric"],
                       "session_id": session_id, "message": turn["content"],
                       "input_characters": len(turn["content"]), "web": args.online,
                       "started_at_utc": started_at, "first_text_seconds": round(first, 3) if first is not None else None,
                       "total_seconds": round(time.perf_counter() - start, 3), "reply": reply,
                       "sources": sources, "provider": (answer or {}).get("provider"),
                       "performance": (answer or {}).get("performance", {}),
                       "quality": (answer or {}).get("quality"),
                       "retrieval": (answer or {}).get("retrieval"),
                       "request": request,
                       "pronunciation": (answer or {}).get("pronunciation"),
                       "tool_evidence": (answer or {}).get("tool_evidence", []),
                       "candidate_attempts": candidates,
                       "error_details": next((e for e in error_events), None),
                       "stored_readback": readback,
                       "error": error, "review_flags": flags, "runtime": health,
                       "fixture_sha256": fixture_hash, "statuses": statuses}
                with out.open("a") as handle:
                    handle.write(json.dumps(row, ensure_ascii=False) + "\n")
                rows.append(row)
                out.with_suffix(".summary.json").write_text(json.dumps(summary(rows, args.label, target), indent=2))
                print(json.dumps({key: row[key] for key in ("id", "first_text_seconds", "total_seconds", "error", "review_flags")}), flush=True)
                if error:
                    # A dependent follow-up cannot be evaluated if its seed
                    # response was never completed/persisted.
                    break
    print(json.dumps(summary(rows, args.label, target), indent=2))


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--label", required=True)
    parser.add_argument("--url", default="http://127.0.0.1:8000")
    parser.add_argument("--session-prefix", default="eval")
    parser.add_argument("--trace-dir", default=None, help="Private opt-in synthetic candidate capture directory")
    parser.add_argument("--fixture", type=Path, default=ROOT / "evaluation/music_workflow_challenge_v2.json")
    parser.add_argument("--case-ids")
    parser.add_argument("--long-ids")
    parser.add_argument("--online", action="store_true")
    args = parser.parse_args()
    if not re.fullmatch(r"[A-Za-z0-9_-]{1,35}", args.label):
        parser.error("Use a short simple label")
    asyncio.run(run(args))
