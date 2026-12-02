"""Versioned synthetic evaluation primitives; no effects or inference on import.

The immutable HTTP/browser runner uses normal website identity and admission.
Application acceptance is deliberately independent of semantic review.
"""
from __future__ import annotations

import hashlib
import json
import math
import os
from pathlib import Path
import subprocess
import time
import wave

import numpy as np


def write_new_json(path: Path, value) -> None:
    """Never overwrite an arm, baseline or the only result receipt."""
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, "w") as stream:
        json.dump(value, stream, indent=2, ensure_ascii=False)
        stream.write("\n")


def create_pcm_fixture(path: Path) -> dict:
    """Actual signed-16-bit PCM, not IEEE float bytes with a PCM header.

    RMS/peak targets retain scenario10's historical declared values. Quantized
    decoded values (rather than desired targets) become the frozen truth.
    """
    rate, duration = 44100, 12.5
    count = round(rate * duration)
    columns = []
    for hz, rms_db, peak_db in ((440, -18.4, -6.2), (880, -18.1, -5.9)):
        sine = np.sin(2 * np.pi * hz * np.arange(count) / rate)
        peak = 10 ** (peak_db / 20)
        amplitude = math.sqrt((count * 10 ** (rms_db / 10) - peak ** 2) / np.sum(sine ** 2))
        samples = amplitude * sine
        samples[0] = peak
        columns.append(np.rint(samples * 32768).astype("<i2"))
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, "wb") as stream, wave.open(stream, "wb") as wav:
        wav.setnchannels(2)
        wav.setsampwidth(2)
        wav.setframerate(rate)
        wav.writeframes(np.column_stack(columns).tobytes())
    return inspect_pcm_fixture(path)


def inspect_pcm_fixture(path: Path) -> dict:
    """Independent FFmpeg decode plus standard WAV header/sample verification."""
    with wave.open(str(path), "rb") as wav:
        channels, rate, count = wav.getnchannels(), wav.getframerate(), wav.getnframes()
        if wav.getcomptype() != "NONE" or wav.getsampwidth() != 2:
            raise ValueError("Only the declared signed16 PCM fixture is supported")
        header_samples = np.frombuffer(wav.readframes(count), dtype="<i2").reshape(-1, channels)
    result = subprocess.run(["ffmpeg", "-v", "error", "-i", str(path), "-f", "s16le", "-acodec", "pcm_s16le", "-"],
                            capture_output=True, check=True, timeout=15)
    decoded = np.frombuffer(result.stdout, dtype="<i2").reshape(-1, channels)
    if not np.array_equal(decoded, header_samples) or len(decoded) != count:
        raise ValueError("Independent decoder disagrees with WAV samples")
    probe = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "a:0", "-show_entries",
                            "stream=sample_rate,channels,duration", "-of", "json", str(path)],
                           capture_output=True, check=True, timeout=15)
    stream = json.loads(probe.stdout)["streams"][0]
    if (int(stream["sample_rate"]) != rate or int(stream["channels"]) != channels
            or abs(float(stream["duration"]) - count / rate) > 1e-6):
        raise ValueError("Independent stream metadata disagrees with WAV header")
    values = decoded.astype(np.float64) / 32768
    return {"sha256": hashlib.sha256(path.read_bytes()).hexdigest(), "encoding": "PCM_S16LE",
            "sample_rate_hz": rate, "sample_count": count, "duration_seconds": count / rate,
            "channel_count": channels, "independent_decode": "FFmpeg and standard WAV PCM agree sample-for-sample",
            "independent_probe": stream,
            "channels": [{"channel_index": i, "sample_peak_dbfs": float(20 * np.log10(np.max(np.abs(values[:, i])))),
                          "rms_dbfs": float(20 * np.log10(np.sqrt(np.mean(values[:, i] ** 2))))} for i in range(channels)]}


def request_for_scenario(scenario: dict, session_id: str, *, audio_id: str | None = None) -> dict:
    needs_audio = scenario.get("requires_audio") is True
    if needs_audio and not audio_id:
        raise ValueError("Owned evidence binding required only for the declared audio task")
    return {"session_id": session_id, "message": scenario["prompt"], "role": "dj", "web": False,
            "audio_analysis_id": audio_id if needs_audio else None,
            **({"studio": scenario["studio"]} if scenario.get("studio") else {})}


def response_metrics(response: dict) -> dict:
    p, q = response.get("performance") or {}, response.get("quality") or {}
    return {"provider_first_content_ms": p.get("provider_first_content_ms"),
            "retry_count": q.get("retry_count"), "initial_generation_ms": p.get("initial_generation_ms"),
            "correction_ms": p.get("correction_ms"), "validation_ms": p.get("validation_ms"),
            "persistence_ms": p.get("persistence_ms"), "prompt_tokens": p.get("prompt_eval_count"),
            "application_quality_status": q.get("status"), "application_provider": response.get("provider")}


def browser_response_metrics(stored_response: dict, trace: dict) -> dict:
    """Use completed browser observations for stages finalized after DB commit.

    The atomic replay row is serialized before persistence completes, so its
    persistence_ms can still be zero. Keep that raw receipt and use the matched
    accepted DOM trace for completed timings; never call the stored zero a
    measured zero-cost commit. This does not grade the visible text's usefulness.
    """
    request_id = (stored_response.get("quality") or {}).get("request_id")
    if (not request_id or trace.get("accepted_request_id") != request_id
            or trace.get("outcome") != "accepted"):
        raise ValueError("Matched accepted browser trace required")
    result = response_metrics(stored_response)
    completed = trace.get("backend_ms") or {}
    for name in ("provider_first_content_ms", "initial_generation_ms", "validation_ms",
                 "correction_ms", "persistence_ms"):
        result[name] = completed.get(name)  # Missing is unavailable, not stored zero.
    result["first_accepted_text_visible_ms"] = trace.get("first_accepted_answer_text_visible_ms")
    result["accepted_reply_visible_ms"] = trace.get("accepted_reply_visible_ms")
    result["timing_source"] = "matched completed browser DOM trace"
    return result


def classify_result(*, response=None, error=None, control=None, semantic=None) -> dict:
    """Explicit review only; unchecked and fallback text never auto-pass."""
    if error:
        return {"execution": "INFRASTRUCTURE_ERROR", "application_accepted": False, "semantic": "NOT_RUN", "error": error}
    if control is not None:
        return {"execution": "CONTROL", "application_accepted": False, "semantic": "NOT_APPLICABLE",
                "control_outcome": control}
    if response is None:
        return {"execution": "NOT_RUN", "application_accepted": False, "semantic": "NOT_RUN"}
    if semantic not in {None, "PASS", "PARTIAL", "FAIL"}:
        raise ValueError("Explicit rubric-based semantic review required")
    return {"execution": "ANSWER", "application_accepted": bool(response.get("reply", "").strip()),
            "semantic": semantic or "UNREVIEWED", **response_metrics(response)}


def verify_evidence_isolation(request: dict, prepared: dict) -> None:
    evidence = prepared.get("audio_evidence") or []
    requested = request.get("audio_analysis_id")
    ids = [item["analysis_id"] for item in evidence]
    if ids != ([requested] if requested else []):
        raise ValueError("Unexpected or missing outbound audio evidence")


def collect_stream(client, request: dict) -> dict:
    """Controlled-testable transport capture, with current correlation fields."""
    record = {"status": None, "events": [], "first_delta_ms": None,
              "first_useful_visible_ms": None, "browser_timing": "NOT_MEASURED_HTTP"}
    start = time.perf_counter()
    try:
        with client.stream("POST", "/api/dj-bot/api/v1/chat/stream", json=request) as response:
            record.update(status=response.status_code, headers_ms=(time.perf_counter()-start)*1000,
                          request_id=response.headers.get("X-Roro-Request-ID"),
                          server_timing=response.headers.get("Server-Timing"))
            for line in response.iter_lines():
                if not line.strip():
                    continue
                event = json.loads(line)
                ms = round((time.perf_counter()-start)*1000, 3)
                record["events"].append({"at_ms": ms, **event})
                if event.get("type") == "delta" and record["first_delta_ms"] is None:
                    record["first_delta_ms"] = ms
                if event.get("type") == "done":
                    record["response"] = event["response"]
                    record["request_id"] = (event["response"].get("quality") or {}).get("request_id") or record["request_id"]
                if event.get("type") == "error" and event.get("request_id"):
                    record["request_id"] = event["request_id"]
    except Exception as exc:
        record["infrastructure_error"] = type(exc).__name__
    record["total_ms"] = round((time.perf_counter()-start)*1000, 3)
    return record
