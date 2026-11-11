#!/usr/bin/env python3
"""Two-account loopback capacity/ownership/Stop/replay proof, using synthetic data.

Requires the completed full-suite log and private credentials outside the
repository. Never runs a load benchmark, changes serving settings, maps legacy
history, or revokes another client's credential. Created tokens are logged out.
"""
import argparse
import asyncio
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import time
from uuid import uuid4

import httpx


def utc():
    return datetime.now(timezone.utc).isoformat()


def write_report(path, report):
    descriptor = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(descriptor, "w") as handle:
        json.dump(report, handle, indent=2, ensure_ascii=False)
        handle.write("\n")


def public_response(response):
    try:
        body = response.json()
    except ValueError:
        body = {"category": "non_json_response"}
    return {"status": response.status_code, "content_type": response.headers.get("content-type"),
            "retry_after": response.headers.get("retry-after"), "body": body}


async def expected_rejection(client, path, body):
    # Inspect headers immediately. A harness/app failure must not accidentally
    # consume another complete model generation while waiting for an error.
    async with client.stream("POST", path, json=body) as response:
        if response.status_code == 200:
            return {"status": 200, "content_type": response.headers.get("content-type"),
                    "retry_after": response.headers.get("retry-after"),
                    "body": {"category": "unexpected_admission_closed_immediately"}}
        await response.aread()
        return public_response(response)


async def run(args):
    full_log = Path(args.test_log)
    tail = full_log.read_text()[-12000:]
    if " passed" not in tail or " failed" in tail:
        raise SystemExit("The completed full backend test log must report passing before live capacity capture.")
    credential_path = Path(args.credentials_file)
    if credential_path.stat().st_mode & 0o077 or credential_path.resolve().is_relative_to(Path(__file__).resolve().parents[2]):
        raise SystemExit("Credentials must be private and outside the repository.")
    credentials = json.loads(credential_path.read_text())
    if credentials["apiURL"].rstrip("/") not in {"http://127.0.0.1:8000", "http://localhost:8000"}:
        raise SystemExit("This capture is restricted to the authenticated loopback API.")
    output = Path(args.output)
    report = {"started_at_utc": utc(), "label": "private-beta-capacity-20261009",
              "test_log": str(full_log.resolve()), "accounts": ["synthetic_A", "synthetic_B"], "checks": {}}
    clients = [httpx.AsyncClient(base_url=credentials["apiURL"], timeout=15) for _ in range(2)]
    check = report["checks"]
    started = time.perf_counter()
    try:
        report["health"] = (await clients[0].get("/health")).json()
        for index, client in enumerate(clients):
            user_key, password_key = ("username", "password") if index == 0 else ("secondUsername", "secondPassword")
            response = await client.post("/api/v1/auth/login", json={"username": credentials[user_key],
                                         "password": credentials[password_key], "client": "native"})
            if response.status_code != 200:
                check["login_" + str(index)] = {"status": response.status_code, "category": "login_failed"}
                raise RuntimeError("Synthetic sign-in failed")
            client.headers["Authorization"] = "Bearer " + response.json()["access_token"]
            check["login_" + str(index)] = {"status": 200, "identity": response.json()["user"]["id"]}
        a, b = clients
        session_id = "beta-capacity-cancel-20261009-" + uuid4().hex[:10]
        turn_id = str(uuid4())
        report["cancelled_session_id"] = session_id
        request = {"message": "Write exactly 24 lyric lines about a midnight train, lyrics only.",
                   "session_id": session_id, "role": "producer", "client_turn_id": turn_id}
        events = []
        generation_started_at = None
        async with a.stream("POST", "/api/v1/chat/stream", json=request) as first:
            check["first_stream_headers"] = {"status": first.status_code,
                                              "content_type": first.headers.get("content-type")}
            if first.status_code != 200:
                raise RuntimeError("Initial constrained stream was not admitted")
            # Retain the iterator when pausing at a progress event. Destroying
            # a temporary aiter_lines generator closes the socket, which would
            # turn the intended overlap into sequential cancelled requests.
            lines = first.aiter_lines()
            async with asyncio.timeout(15):
                async for line in lines:
                    event = json.loads(line)
                    events.append({"type": event.get("type"), "stage": event.get("stage"),
                                   "at_ms": round((time.perf_counter() - started) * 1000, 3)})
                    if event.get("type") == "delta":
                        raise RuntimeError("Constrained provisional text arrived before validation")
                    if event.get("stage") == "generating":
                        generation_started_at = time.perf_counter()
                        break
                    if event.get("type") == "error":
                        raise RuntimeError("Initial request failed before model generation")
            if generation_started_at is None:
                raise RuntimeError("No generation progress observed")
            check["ready_during_generation"] = public_response(await a.get("/ready"))
            if check["ready_during_generation"]["body"]["capacity"]["active"] != 1:
                raise RuntimeError("Initial live admission ended before overlap proof")
            overlap = {"message": "Give exactly three short titles, titles only.", "role": "producer",
                       "session_id": "beta-capacity-reject-20261009-" + uuid4().hex[:10],
                       "client_turn_id": str(uuid4())}
            check["same_user_overlap"] = await expected_rejection(a, "/api/v1/chat/stream", overlap)
            check["other_user_overlap"] = await expected_rejection(b, "/api/v1/chat/stream", overlap)
            check["foreign_get"] = public_response(await b.get("/api/v1/sessions/" + session_id))
            check["foreign_delete"] = public_response(await b.delete("/api/v1/sessions/" + session_id))
            check["foreign_nonstream"] = await expected_rejection(b, "/api/v1/chat", request)
            check["foreign_stream_replay"] = await expected_rejection(b, "/api/v1/chat/stream", request)
            check["cancel_invoked_at_utc"] = utc()
            # Closing the response/socket is the same transport cancellation the
            # native client uses; do not wait for or display a model candidate.
            await first.aclose()
            await lines.aclose()
        check["progress_before_cancel"] = events
        check["buffered_visible_delta_count"] = sum(event["type"] == "delta" for event in events)
        for attempt in range(30):
            ready = await a.get("/ready")
            if ready.json()["capacity"]["active"] == 0:
                break
            await asyncio.sleep(0.1)
        check["ready_after_cancel"] = public_response(ready)
        check["generation_through_capacity_release_ms"] = round((time.perf_counter() - generation_started_at) * 1000, 3)
        check["cancelled_history"] = public_response(await a.get("/api/v1/sessions/" + session_id))
        recovery = {"message": "At 108 quarter-note BPM, how long are 6 bars of 3/4?",
                    "session_id": "beta-capacity-recovery-20261009-" + uuid4().hex[:10],
                    "role": "producer", "client_turn_id": str(uuid4())}
        report["recovery_session_id"] = recovery["session_id"]
        before = time.perf_counter()
        check["calculation_recovery"] = public_response(await a.post("/api/v1/chat", json=recovery))
        check["calculation_recovery_ms"] = round((time.perf_counter() - before) * 1000, 3)
        check["accepted_replay"] = public_response(await a.post("/api/v1/chat", json=recovery))
        check["replay_exact_response"] = check["accepted_replay"]["body"] == check["calculation_recovery"]["body"]
        original_payload = {key: value for key, value in check["calculation_recovery"]["body"].items() if key != "performance"}
        replay_payload = {key: value for key, value in check["accepted_replay"]["body"].items() if key != "performance"}
        check["replay_accepted_payload_equal"] = original_payload == replay_payload
        check["replay_difference_keys"] = [key for key, value in check["calculation_recovery"]["body"].items()
                                           if check["accepted_replay"]["body"].get(key) != value]
        check["recovered_history"] = public_response(await a.get("/api/v1/sessions/" + recovery["session_id"]))
        check["foreign_accepted_replay"] = await expected_rejection(b, "/api/v1/chat", recovery)
        check["foreign_accepted_history"] = public_response(await b.get("/api/v1/sessions/" + recovery["session_id"]))
        check["final_ready"] = public_response(await a.get("/ready"))
        report["accepted"] = (
            check["same_user_overlap"]["status"] == 429
            and check["same_user_overlap"]["body"].get("code") == "per_user_busy"
            and check["other_user_overlap"]["status"] == 503
            and check["other_user_overlap"]["body"].get("code") == "server_busy"
            and all(check[key]["status"] == 404 for key in ["foreign_get", "foreign_delete", "foreign_nonstream", "foreign_stream_replay", "foreign_accepted_replay", "foreign_accepted_history"])
            and check["ready_during_generation"]["body"]["capacity"]["active"] == 1
            and check["ready_after_cancel"]["body"]["capacity"]["active"] == 0
            and check["cancelled_history"]["status"] == 200
            and check["cancelled_history"]["body"]["messages"] == []
            and check["calculation_recovery"]["status"] == 200
            and check["replay_accepted_payload_equal"]
            and len(check["recovered_history"]["body"].get("messages", [])) == 2
            and check["final_ready"]["body"]["capacity"]["active"] == 0
        )
    except (RuntimeError, httpx.HTTPError, TimeoutError, ValueError, KeyError) as exc:
        report["accepted"] = False
        report["failure_category"] = type(exc).__name__
        report["failure_message"] = str(exc)[:250] if isinstance(exc, RuntimeError) else "Capture did not complete"
    finally:
        # Only revoke credentials created by this runner. Existing web/native UI
        # sessions and account credentials remain valid.
        for index, client in enumerate(clients):
            if "Authorization" in client.headers:
                try:
                    check["logout_" + str(index)] = {"status": (await client.post("/api/v1/auth/logout")).status_code}
                except httpx.HTTPError:
                    check["logout_" + str(index)] = {"category": "transport_failed"}
                client.headers.pop("Authorization", None)
            await client.aclose()
        report["completed_at_utc"] = utc()
        report["total_ms"] = round((time.perf_counter() - started) * 1000, 3)
        write_report(output, report)
    print(json.dumps({"output": str(output.resolve()), "accepted": report["accepted"],
                      "total_ms": report["total_ms"], "failure_category": report.get("failure_category")}))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--credentials-file", default=os.environ.get("RORODJ_EVALUATION_CREDENTIAL_FILE"), required=not bool(os.environ.get("RORODJ_EVALUATION_CREDENTIAL_FILE")))
    parser.add_argument("--test-log", default="evaluation/private-beta-backend-complete-2026-10-09.txt")
    parser.add_argument("--output", default="evaluation/private-beta-capacity-live-2026-10-09.json")
    asyncio.run(run(parser.parse_args()))
