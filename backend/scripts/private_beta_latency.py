#!/usr/bin/env python3
"""Small authenticated, sequential latency capture using synthetic public tasks.

Run after freezing code/model/settings and finishing competing builds/tests.
This never restarts the model, flushes its cache, changes parameters or creates
accounts. First-observed versus immediate-repeat is reported honestly; this is
not a process-cold-start test. Authentication secrets remain in memory.
"""

from __future__ import annotations

import argparse
import asyncio
from datetime import datetime, timezone
import getpass
import json
import os
from pathlib import Path
import statistics
import subprocess
import time
from urllib.parse import urlparse
from uuid import uuid4

import httpx


CASES = [
    ("ordinary", "Explain gain staging briefly in two sentences."),
    ("calculation_explanation", "At 108 quarter-note BPM, how long are 6 bars of 3/4? Show the calculation and briefly explain it."),
    ("live_source", "Search the official Ableton Live 12.4 announcement. Summarize it under 100 words, cite the underlying page, and give its verified publication date or say unverified."),
    ("constrained", 'Give exactly 3 song titles, 2 words per title, titles only. Exclude the word "heart".'),
]


def utc():
    return datetime.now(timezone.utc).isoformat()


def host_snapshot(model_pid: int | None):
    """Aggregate pressure and named serving PID only, never unrelated arguments."""
    result = {"captured_at_utc": utc(), "cpu_count": os.cpu_count(), "load_average": list(os.getloadavg())}
    for key, command in [("memory_pressure", ["memory_pressure", "-Q"]),
                         ("model_process", ["ps", "-p", str(model_pid), "-o", "pid=,%cpu=,rss=,etime="] if model_pid else [])]:
        if not command:
            continue
        try:
            completed = subprocess.run(command, capture_output=True, text=True, timeout=2)
            result[key] = completed.stdout.strip()[:2000] if completed.returncode == 0 else "unavailable"
        except (OSError, subprocess.TimeoutExpired):
            result[key] = "unavailable"
    return result


def save(output: Path, report: dict):
    output.parent.mkdir(parents=True, exist_ok=True)
    descriptor = os.open(output, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(descriptor, "w") as handle:
        json.dump(report, handle, indent=2, ensure_ascii=False)
        handle.write("\n")


async def request_case(client, case, prompt, phase, label):
    identifier = "beta-latency-" + label + "-" + case + "-" + phase + "-" + uuid4().hex[:8]
    started = time.perf_counter()
    events = []
    deltas = []
    result = {"case": case, "phase": phase, "session_id": identifier, "prompt": prompt,
              "started_at_utc": utc(), "first_text_ms": None, "headers_ms": None, "final": None}
    body = {"message": prompt, "session_id": identifier, "role": "producer", "client_turn_id": str(uuid4())}
    try:
        async with client.stream("POST", "/api/v1/chat/stream", json=body) as response:
            result["status_code"] = response.status_code
            result["headers_ms"] = round((time.perf_counter() - started) * 1000, 3)
            if response.status_code != 200:
                result["error"] = (await response.aread()).decode()[:2000]
            else:
                async for line in response.aiter_lines():
                    if not line.strip():
                        continue
                    event = json.loads(line)
                    elapsed = round((time.perf_counter() - started) * 1000, 3)
                    if event.get("type") == "delta":
                        if result["first_text_ms"] is None:
                            result["first_text_ms"] = elapsed
                        deltas.append(event.get("text", ""))
                    elif event.get("type") in {"done", "final"}:
                        result["final"] = event.get("response", event)
                    elif event.get("type") == "error":
                        result["error"] = event
                    events.append({"type": event.get("type"), "stage": event.get("stage"), "at_ms": elapsed})
    except (httpx.HTTPError, ValueError) as exc:
        result["error"] = {"category": type(exc).__name__, "message": "Capture transport or decoding failed"}
    result["completed_at_utc"] = utc()
    result["total_ms"] = round((time.perf_counter() - started) * 1000, 3)
    result["events"] = events
    result["visible_text"] = "".join(deltas)
    # Read back only this newly created, authenticated synthetic conversation.
    restored = await client.get("/api/v1/sessions/" + identifier)
    result["stored_readback_status"] = restored.status_code
    if restored.status_code == 200:
        messages = restored.json().get("messages", [])
        result["stored_message_count"] = len(messages)
        result["stored_readback"] = restored.json()
    return result


async def run(args):
    parsed = urlparse(args.base_url)
    if parsed.scheme != "https" and not (parsed.scheme == "http" and parsed.hostname in {"localhost", "127.0.0.1", "::1"}):
        raise SystemExit("Use trusted HTTPS or the explicitly configured loopback API.")
    if args.credentials_file:
        path = Path(args.credentials_file)
        if path.resolve().is_relative_to(Path(__file__).resolve().parents[2]):
            raise SystemExit("Keep credentials outside the project and source control.")
        if path.stat().st_mode & 0o077:
            raise SystemExit("Credential file must be private (chmod 600).")
        credentials = json.loads(path.read_text())
        username, password = credentials["username"], credentials["password"]
    else:
        username, password = args.username or input("Synthetic beta username: "), getpass.getpass("Password: ")
    output = Path(args.output)
    report = {"label": args.label, "started_at_utc": utc(), "base_url": args.base_url,
              "method": "Single sequential request, fresh session each sample, first observed then immediate repeated task; no provider restart/cache reset.",
              "cache_warning": "Repeated tasks may reuse prompt-cache prefixes. Only provider-reported cached-token counts establish cache evidence; no cold-process claim.",
              "provider_timing_warning": "First provider content includes network/queue/cache/prefill. Content-to-end is a wall-clock decoding proxy, not accelerator-only timing.",
              "host_before": host_snapshot(args.model_pid), "samples": []}
    async with httpx.AsyncClient(base_url=args.base_url, timeout=150) as client:
        report["health_before"] = (await client.get("/health")).json()
        report["readiness_before"] = (await client.get("/ready")).json()
        login = await client.post("/api/v1/auth/login", json={"username": username, "password": password, "client": "native"})
        del password
        if login.status_code != 200:
            raise SystemExit("Authentication failed; no benchmark requests sent.")
        token = login.json()["access_token"]
        client.headers["Authorization"] = "Bearer " + token
        del token
        try:
            direct = await request_case(client, "calculation_direct", "At 108 quarter-note BPM, how long are 6 bars of 3/4?", "control", args.label)
            report["samples"].append(direct)
            save(output, report)
            for case, prompt in CASES:
                for index in range(args.repeat):
                    phase = "first_observed" if index == 0 else "immediate_repeat_" + str(index)
                    report["samples"].append(await request_case(client, case, prompt, phase, args.label))
                    save(output, report)
            report["health_after"] = (await client.get("/health")).json()
            report["readiness_after"] = (await client.get("/ready")).json()
        finally:
            try:
                logout = await client.post("/api/v1/auth/logout")
                report["logout_status"] = logout.status_code
            except httpx.HTTPError:
                report["logout_status"] = "transport_failed"
            client.headers.pop("Authorization", None)
    report["host_after"] = host_snapshot(args.model_pid)
    report["completed_at_utc"] = utc()
    durations = [sample["total_ms"] for sample in report["samples"] if sample.get("final")]
    report["accepted_samples"] = len(durations)
    report["accepted_total_median_ms"] = round(statistics.median(durations), 3) if durations else None
    save(output, report)
    print(json.dumps({"output": str(output.resolve()), "samples": len(report["samples"]),
                      "accepted": report["accepted_samples"], "median_ms": report["accepted_total_median_ms"]}))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base-url", default="http://127.0.0.1:8000")
    parser.add_argument("--username")
    parser.add_argument("--credentials-file", default=os.environ.get("RORODJ_EVALUATION_CREDENTIAL_FILE"),
                        help="Private 0600 JSON outside the project; defaults to RORODJ_EVALUATION_CREDENTIAL_FILE")
    parser.add_argument("--label", default="private-beta-20261009")
    parser.add_argument("--output", default="evaluation/private-beta-latency-2026-10-09.json")
    parser.add_argument("--repeat", type=int, choices=[1, 2, 3], default=2)
    parser.add_argument("--model-pid", type=int)
    asyncio.run(run(parser.parse_args()))
