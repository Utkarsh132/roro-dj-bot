"""Sequential loopback-only synthetic latency probes; no model-setting changes.

The direct probe prepares the same application context as the orchestrator,
then sends its complete messages to the existing model. It is a diagnostic,
not browser-visible acceptance evidence. Private output stays outside source.
"""
from __future__ import annotations

import argparse
import asyncio
import copy
from datetime import datetime, timezone
import hashlib
import json
import math
import os
from pathlib import Path
import statistics
import subprocess
import sys
import time
from urllib.parse import urlsplit
from uuid import uuid4


CASES = {
    "short_creative": {
        "message": "Give exactly two short sentences explaining a gentle transition between two house tracks.",
        "role": "dj",
    },
    "titles": {
        "message": 'Give exactly 3 original song titles, 2 words per title, titles only. Exclude "heart".',
        "role": "singer",
    },
    "theory": {"message": "At 120 BPM, how long do 16 bars of 4/4 take?", "role": "dj"},
    "studio": {
        "message": "Read my supplied Studio state: what is the 60 Hz EQ setting? Does that establish the musical key?",
        "role": "producer",
        "studio": {"filename": "synthetic-studio.wav", "eq_db": {"60": -4.0},
                   "playing": False, "position_seconds": 8},
    },
    "history": {
        "message": "Revise the middle ten minutes to build tension using percussion, keeping the opening gentle and the set vocal-free.",
        "role": "dj",
        "history": [
            {"role": "user", "content": "I am planning a 30-minute house warm-up, rising from 122 to 126 BPM, with no vocals. Keep the opening gentle."},
            {"role": "assistant", "content": "Start with sparse drums for ten minutes, introduce layered percussion in the middle ten, then increase rhythmic activity in the final ten. Keep the tracks instrumental and compare transitions at fair playback levels."},
        ],
    },
    "formatting": {
        "message": "Explain a reversible compressor recovery test in exactly 3 numbered steps, with no introduction or conclusion.",
        "role": "producer",
    },
    "audio_context": {
        "message": "No measured audio analysis has been supplied. Can you establish the BPM or musical key from my filename alone?",
        "role": "producer",
        "studio": {"filename": "synthetic-untitled.wav", "eq_db": {},
                   "playing": False, "position_seconds": 0},
    },
}


def private_json(path: Path, value) -> None:
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    with os.fdopen(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "w") as stream:
        json.dump(value, stream, indent=2, ensure_ascii=False)
        stream.write("\n")


def host_snapshot() -> dict:
    result = {"at_utc": datetime.now(timezone.utc).isoformat(), "load_average": list(os.getloadavg()),
              "cpu_count": os.cpu_count()}
    for name, command in [("swap", ["sysctl", "vm.swapusage"]),
                          ("vm", ["vm_stat"]), ("pressure", ["memory_pressure", "-Q"])]:
        try:
            completed = subprocess.run(command, capture_output=True, text=True, timeout=3)
            result[name] = completed.stdout.strip()[:2500] if completed.returncode == 0 else "unavailable"
        except (OSError, subprocess.TimeoutExpired):
            result[name] = "unavailable"
    return result


def require_loopback(value: str, port: int) -> str:
    url = urlsplit(value)
    if (url.scheme != "http" or url.hostname not in {"127.0.0.1", "localhost", "::1"}
            or url.port != port or url.username or url.password or url.query or url.fragment
            or url.path not in {"", "/"}):
        raise ValueError("Only the declared loopback service origin is allowed")
    return value.rstrip("/")


async def prepare(case_name: str):
    from app.config import get_settings
    from app.schemas import ChatRequest, CreativeProfile, CreativeRole
    from app.services.chat import build_messages, GENERATION_TEMPERATURE, MAX_REPLY_TOKENS
    from app.services.chat_orchestrator import ChatOrchestrator
    from app.services.memory import Session

    case = copy.deepcopy(CASES[case_name])
    history = case.pop("history", [])
    request = ChatRequest(session_id="latency-eval-" + uuid4().hex, **case)
    class SyntheticPreparationRepository:
        def load_runtime(self, _session_id, role):
            return Session(CreativeProfile(role=CreativeRole(role)), messages=copy.deepcopy(history)), 0
    settings = get_settings()
    begun = time.perf_counter()
    session, _, direct_reply, direct_provider, _, contract = await ChatOrchestrator(
        settings, SyntheticPreparationRepository())._prepare(request, {})
    body = {"model": "default_model", "messages": build_messages(session), "stream": True,
            "temperature": GENERATION_TEMPERATURE, "max_tokens": MAX_REPLY_TOKENS,
            "stream_options": {"include_usage": True}}
    return body, {"preparation_ms": round((time.perf_counter() - begun) * 1000, 3),
                  "application_direct_provider": direct_provider if direct_reply is not None else None,
                  "application_direct_reply": direct_reply,
                  "prompt_chars": sum(len(m["content"]) for m in body["messages"]),
                  "prompt_messages": len(body["messages"]),
                  "hard_rule_ids": [rule.rule for rule in contract.constraints],
                  "payload_sha256": hashlib.sha256(json.dumps(body, sort_keys=True).encode()).hexdigest()}


async def direct(args):
    import httpx
    from app.config import get_settings
    from app.services.chat import MLXProvider
    model_origin = require_loopback(args.model_origin, 8080)
    api_origin = require_loopback(args.api_origin, 8000)
    output = Path(args.output).resolve()
    source = Path(__file__).resolve().parents[2]
    if output.is_relative_to(source):
        raise ValueError("Detailed synthetic traces must stay outside runtime source")
    report = {"schema_version": 1, "label": args.label, "surface": "model-direct",
              "case": args.case, "condition": args.condition,
              "model_settings_changed": False, "browser_visibility_measured": False,
              "method": "Sequential complete application-prepared payload; first observed is not a cold-start claim.",
              "samples": []}
    body, metadata = await prepare(args.case)
    report["prepared"] = metadata
    private_json(output.with_suffix(".payload.json"), body)
    private_json(output, report)
    async with httpx.AsyncClient(timeout=httpx.Timeout(240, connect=5), trust_env=False) as client:
        for index in range(args.repeat):
            ready = (await client.get(api_origin + "/ready")).json()
            if ready.get("capacity", {}).get("active") != 0:
                raise RuntimeError("Existing application work is active; do not overlap inference")
            sample = {"trial": index + 1, "request_id": uuid4().hex,
                      "host_before": host_snapshot(), "started_at_utc": datetime.now(timezone.utc).isoformat(),
                      "first_content_ms": None, "headers_ms": None, "completed": False,
                      "finish_reason": None, "usage": {}, "reply": ""}
            provider = MLXProvider(get_settings())
            start = time.perf_counter()
            try:
                control_headers = await provider._prepare_control()
                provider._submission_started = True
                async with client.stream("POST", model_origin + "/v1/chat/completions", json=body, headers=control_headers) as response:
                    sample["http_status"] = response.status_code
                    sample["headers_ms"] = round((time.perf_counter() - start) * 1000, 3)
                    response.raise_for_status()
                    async for line in response.aiter_lines():
                        if not line.startswith("data:"):
                            continue
                        data = line[5:].strip()
                        if data == "[DONE]":
                            sample["completed"] = True
                            break
                        event = json.loads(data)
                        if event.get("error"):
                            raise RuntimeError("Model event failure")
                        if isinstance(event.get("usage"), dict):
                            sample["usage"] = event["usage"]
                        for choice in event.get("choices", []):
                            if choice.get("finish_reason"):
                                sample["finish_reason"] = choice["finish_reason"]
                                sample["completed"] = True
                            text = choice.get("delta", {}).get("content", "")
                            if text:
                                if sample["first_content_ms"] is None:
                                    sample["first_content_ms"] = round((time.perf_counter() - start) * 1000, 3)
                                sample["reply"] += text
                if control_headers:
                    sample["engine_settled"] = await provider._wait_control_completion()
                    if not sample["engine_settled"]:
                        sample["completed"] = False
                        sample["failure_category"] = "control_completion_unconfirmed"
            except (httpx.HTTPError, ValueError, RuntimeError) as error:
                sample["failure_category"] = type(error).__name__
                # A transport failure is not proof that native GPU work stopped.
                sample["engine_settled"] = False
            sample["total_ms"] = round((time.perf_counter() - start) * 1000, 3)
            sample["host_after"] = host_snapshot()
            sample["output_truncated"] = sample["finish_reason"] == "length"
            report["samples"].append(sample)
            private_json(output, report)
            print(json.dumps({key: sample.get(key) for key in (
                "trial", "http_status", "first_content_ms", "total_ms", "completed", "output_truncated", "failure_category")}), flush=True)
            if not sample["completed"] or sample["output_truncated"]:
                # Keep the failed sample and stop this sequential batch honestly.
                break
    timings = sorted(s["first_content_ms"] for s in report["samples"] if s["first_content_ms"] is not None)
    report["summary"] = {"sample_count": len(report["samples"]), "first_content_p50_ms": statistics.median(timings) if timings else None,
                         "first_content_p95_nearest_rank_ms": timings[math.ceil(.95 * len(timings)) - 1] if timings else None,
                         "observed_max_ms": max(timings) if timings else None,
                         "failures": sum(not s["completed"] or s["output_truncated"] for s in report["samples"]),
                         "slo_success_claimed": False}
    private_json(output, report)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--env-file", type=Path, required=True, help="Protected saved local API environment JSON")
    parser.add_argument("--output", required=True)
    parser.add_argument("--label", required=True)
    parser.add_argument("--condition", required=True)
    parser.add_argument("--case", choices=CASES, default="short_creative")
    parser.add_argument("--repeat", type=int, choices=range(1, 6), default=2)
    parser.add_argument("--model-origin", default="http://127.0.0.1:8080")
    parser.add_argument("--api-origin", default="http://127.0.0.1:8000")
    args = parser.parse_args()
    if args.env_file.stat().st_mode & 0o077:
        parser.error("Saved environment must be owner-only")
    for name, value in json.loads(args.env_file.read_text()).items():
        if not name.startswith("RORODJ_") or not isinstance(value, str):
            parser.error("Unexpected local environment entry")
        os.environ[name] = value
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
    asyncio.run(direct(args))


if __name__ == "__main__":
    main()
