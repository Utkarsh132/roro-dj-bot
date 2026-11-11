#!/usr/bin/env python3
"""Plan staged workloads; optionally run strictly bounded loopback smoke checks.

Planning never sends requests. No public or staging origin can be executed.
Large stages require a separate reviewed runner on isolated staging hardware.
"""
import argparse
import asyncio
from datetime import datetime, timezone
import hashlib
import ipaddress
import json
import os
from pathlib import Path
import socket
import time
from urllib.parse import urlsplit
from uuid import uuid4

import httpx

STAGES = (1000, 5000, 10000, 25000, 50000)
LOCAL_LIMITS = {"requests": 20, "concurrency": 2, "rps": 4, "response_bytes": 256 * 1024, "seconds": 30}


def workload_plan(sessions=1000, browse_interval=60, media_fraction=.1, media_bitrate_mbps=1,
                  chat_fraction=.005, chat_interval=60, ai_seconds=30):
    if sessions not in STAGES or min(browse_interval, chat_interval, ai_seconds) <= 0:
        raise ValueError("Use a defined stage and positive timing assumptions.")
    if not 0 <= media_fraction <= 1 or not 0 <= chat_fraction <= 1 or media_bitrate_mbps < 0:
        raise ValueError("Fractions must be in [0,1] and bitrate nonnegative.")
    return {"simultaneous_sessions": sessions, "capacity_verified": False,
        "assumptions": {"browse_interval_seconds": browse_interval, "media_fraction": media_fraction,
            "media_bitrate_mbps": media_bitrate_mbps, "chat_fraction": chat_fraction,
            "chat_interval_seconds": chat_interval, "ai_slot_seconds": ai_seconds},
        "browse_requests_per_second": round(sessions / browse_interval, 3),
        "active_media_transfers": round(sessions * media_fraction),
        "continuous_uncached_media_gbps": round(sessions * media_fraction * media_bitrate_mbps / 1000, 3),
        "chat_requests_per_second": round(sessions * chat_fraction / chat_interval, 3),
        "arithmetic_ai_slots_at_assumed_latency": round(sessions * chat_fraction / chat_interval * ai_seconds, 3)}


def validate_loopback(base_url):
    url = urlsplit(base_url)
    if url.scheme not in {"http", "https"} or url.username or url.password or url.path not in {"", "/"} or url.query or url.fragment:
        raise ValueError("Use a loopback HTTP(S) origin without path/query/credentials.")
    if url.hostname not in {"localhost", "127.0.0.1", "::1"}:
        raise ValueError("Public and staging origins cannot be executed.")
    addresses = socket.getaddrinfo(url.hostname, url.port or (443 if url.scheme == "https" else 80), type=socket.SOCK_STREAM)
    if not addresses or any(not ipaddress.ip_address(entry[4][0]).is_loopback for entry in addresses):
        raise ValueError("Every resolved address must be loopback.")
    return base_url.rstrip("/")


def private_fixture(path):
    source = Path(path).resolve()
    if source.is_relative_to(Path(__file__).resolve().parents[2]) or source.stat().st_mode & 0o077:
        raise ValueError("Use a protected 0600 synthetic fixture outside the repository.")
    data = json.loads(source.read_text())
    if data.get("synthetic") is not True:
        raise ValueError("Fixture must explicitly identify disposable synthetic data.")
    return data


def safe_path(path):
    url = urlsplit(path)
    if not path.startswith("/") or path.startswith("//") or "\\" in path or url.scheme or url.netloc:
        raise ValueError("Workload endpoints must be same-origin paths.")
    return path


def percentile(values, fraction):
    return round(sorted(values)[min(len(values)-1, int((len(values)-1)*fraction))], 3) if values else None


async def smoke(base_url, profile, requests=4, concurrency=1, rps=1, fixture=None, transport=None):
    base_url = validate_loopback(base_url)
    if not 1 <= requests <= 20 or not 1 <= concurrency <= 2 or not 0 < rps <= 4 or requests / rps > 30:
        raise ValueError("Smoke permits at most 20 requests/two transfers/four RPS/30-second schedule.")
    if profile not in {"browse", "authenticated", "media", "ai"}:
        raise ValueError("Unknown profile.")
    if profile != "browse" and (not fixture or fixture.get("synthetic") is not True):
        raise ValueError("Private workloads require a disposable synthetic fixture.")
    if profile == "ai" and (requests > 2 or concurrency != 1):
        raise ValueError("AI smoke allows two sequential requests only.")
    paths = {"browse": ["/", "/beats", "/explore"], "authenticated": ["/api/dj-bot/api/v1/auth/me", "/api/dj-bot/api/v1/sessions"]}.get(profile, [])
    if fixture and fixture.get("paths"): paths = [safe_path(path) for path in fixture["paths"]]
    if profile == "media": paths = [safe_path(fixture["media_path"])]
    if profile == "ai": paths = ["/api/dj-bot/api/v1/chat/stream"]
    headers = {"User-Agent": "RORO-isolated-capacity-smoke/2026-10-12", "Origin": base_url}
    if fixture and fixture.get("cookie"): headers["Cookie"] = fixture["cookie"]
    semaphore, records, start = asyncio.Semaphore(concurrency), [], time.perf_counter()
    async with httpx.AsyncClient(base_url=base_url, headers=headers, timeout=10, trust_env=False,
        follow_redirects=False, limits=httpx.Limits(max_connections=concurrency), transport=transport) as client:
        async def request(index):
            await asyncio.sleep(index / rps)
            async with semaphore:
                before = time.perf_counter()
                path, method, options = paths[index % len(paths)], "GET", {}
                if profile == "media": options = {"headers": {"Range": "bytes=0-65535"}}
                if profile == "ai":
                    method, options = "POST", {"headers": {"x-roro-csrf": fixture.get("csrf", "")}, "json": {
                        "session_id": "capacity-synthetic-"+uuid4().hex, "client_turn_id": str(uuid4()), "role": "producer",
                        "message": "At 120 quarter-note BPM, how long are four bars of 4/4?"}}
                row = {"request": index, "profile": profile}
                if profile == "ai":
                    row["synthetic_session_id"] = options["json"]["session_id"]
                    row["synthetic_client_turn_id"] = options["json"]["client_turn_id"]
                try:
                    async with client.stream(method, path, **options) as response:
                        digest, size, over, events, line_buffer = hashlib.sha256(), 0, False, [], b""
                        async with asyncio.timeout(10):
                            async for chunk in response.aiter_bytes():
                                size += len(chunk)
                                if size > LOCAL_LIMITS["response_bytes"]: over = True; break
                                digest.update(chunk)
                                if profile == "ai":
                                    line_buffer += chunk
                                    while b"\n" in line_buffer:
                                        line, line_buffer = line_buffer.split(b"\n", 1)
                                        if line:
                                            try:
                                                event = json.loads(line)
                                                events.append({"type": event.get("type"), "stage": event.get("stage"), "code": event.get("code")})
                                            except (ValueError, AttributeError): events.append({"type": "invalid_event"})
                        row.update({"status": response.status_code, "bytes_observed": size, "body_limited": over,
                            "sha256": digest.hexdigest(), "content_type": response.headers.get("content-type"),
                            "content_range": response.headers.get("content-range"), "retry_after": response.headers.get("retry-after"), "events": events})
                        if profile == "media":
                            row["byte_range_verified"] = response.status_code == 206 and not over and size == 65536 and response.headers.get("content-range", "").startswith("bytes 0-65535/") and digest.hexdigest() == fixture.get("expected_range_sha256")
                        if profile == "ai": row["completion_seen"] = any(event["type"] == "done" for event in events)
                except (httpx.HTTPError, TimeoutError) as exc: row["failure_category"] = type(exc).__name__
                row["duration_ms"] = round((time.perf_counter()-before)*1000, 3)
                records.append(row)
        await asyncio.gather(*(request(index) for index in range(requests)))
    durations = [row["duration_ms"] for row in records]
    return {"scope": "bounded_loopback_smoke", "capacity_verified": False, "profile": profile,
        "limits": LOCAL_LIMITS, "requests": sorted(records, key=lambda row: row["request"]),
        "elapsed_seconds": round(time.perf_counter()-start, 3),
        "latency_ms": {"p50": percentile(durations,.5), "p95": percentile(durations,.95), "p99": percentile(durations,.99)},
        "ai_workload": "deterministic_transport_smoke" if profile == "ai" else None,
        "note": "AI uses a factual tool prompt and measures authenticated transport, not model throughput. Local smoke is not a capacity claim. No response text is retained. Clean up only attributable capacity-synthetic sessions after AI verification."}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--execute-local", action="store_true")
    parser.add_argument("--base-url", default="http://127.0.0.1:3000")
    parser.add_argument("--profile", choices=["browse", "authenticated", "media", "ai"], default="browse")
    parser.add_argument("--stage", type=int, choices=STAGES, default=1000)
    parser.add_argument("--requests", type=int, default=4)
    parser.add_argument("--concurrency", type=int, default=1)
    parser.add_argument("--rps", type=float, default=1)
    parser.add_argument("--fixture")
    parser.add_argument("--output")
    args = parser.parse_args()
    report = asyncio.run(smoke(args.base_url,args.profile,args.requests,args.concurrency,args.rps,private_fixture(args.fixture) if args.fixture else None)) if args.execute_local else {
        "scope": "plan_only_no_network", "stages": [workload_plan(stage) for stage in STAGES], "selected_stage": args.stage, "capacity_verified": False}
    report["recorded_at_utc"] = datetime.now(timezone.utc).isoformat()
    encoded = json.dumps(report, indent=2)
    if args.output:
        descriptor = os.open(args.output, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(descriptor, "w") as handle: handle.write(encoded+"\n")
    else: print(encoded)


if __name__ == "__main__": main()
