"""Bounded, ephemeral local speech transcription; no remote inference or storage.

Each request owns one short-lived CPU/int8 worker. A non-blocking process-local
lease refuses overlap rather than building a queue. Stopping/disconnecting joins
the worker before releasing its lease or deleting private temporary audio.
"""
from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager
import importlib.util
import json
import os
from pathlib import Path
import signal
import shutil
import sys
import tempfile
import threading

MODEL_REVISION = "d90ca5fe260221311c53c58e660288d3deb8d356"
MODEL_FILES = ("model.bin", "config.json", "tokenizer.json", "vocabulary.txt")
_lease = threading.Lock()
MIME_SUFFIXES = {"audio/webm": ".webm", "audio/mp4": ".m4a", "audio/x-m4a": ".m4a",
                 "audio/ogg": ".ogg", "audio/wav": ".wav", "audio/x-wav": ".wav", "audio/mpeg": ".mp3"}


class VoiceUnavailable(Exception):
    pass


class VoiceBusy(Exception):
    pass


class VoiceInputError(Exception):
    pass


def local_model(settings) -> Path:
    if (not settings.voice_enabled or importlib.util.find_spec("faster_whisper") is None
            or not shutil.which("ffmpeg") or not shutil.which("ffprobe")):
        raise VoiceUnavailable()
    path = (Path(settings.voice_model_path).expanduser() if settings.voice_model_path else
            Path.home() / ".cache/huggingface/hub/models--Systran--faster-whisper-tiny/snapshots" / MODEL_REVISION)
    if not path.is_dir() or any(not (path / name).is_file() for name in MODEL_FILES):
        raise VoiceUnavailable()
    return path.resolve()


def availability(settings) -> dict:
    try:
        local_model(settings)
        ready = True
    except VoiceUnavailable:
        ready = False
    return {"available": ready, "provider": "local-faster-whisper", "remote_audio": False,
            "recording_available": False, "input_mode": "existing_file",
            "max_recording_seconds": settings.voice_max_duration_seconds,
            "max_upload_bytes": settings.voice_max_upload_bytes, "max_inflight": 1,
            "queue_limit": 0, "text_requires_review": True}


@asynccontextmanager
async def voice_permit():
    if not _lease.acquire(blocking=False):
        raise VoiceBusy()
    try:
        yield
    finally:
        _lease.release()


async def _terminate(process):
    if process.returncode is None:
        try:
            os.killpg(process.pid, signal.SIGTERM)
        except ProcessLookupError:
            pass
        try:
            await asyncio.wait_for(process.wait(), 2)
        except asyncio.TimeoutError:
            try:
                os.killpg(process.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
    await process.wait()


async def transcribe_bytes(data: bytes, content_type: str, settings) -> dict:
    """Caller owns admission/auth; raw bytes and results never enter a DB/log."""
    model = local_model(settings)
    mime = content_type.partition(";")[0].strip().lower()
    if mime not in MIME_SUFFIXES or not data or len(data) > settings.voice_max_upload_bytes:
        raise VoiceInputError("Choose a supported short audio recording.")
    with tempfile.TemporaryDirectory(prefix="rorodj-voice-") as temporary:
        root = Path(temporary)
        root.chmod(0o700)
        recording = root / ("recording" + MIME_SUFFIXES[mime])
        with os.fdopen(os.open(recording, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "wb") as stream:
            stream.write(data)
        # Do not pass API credentials, proxy URLs, search keys or private context
        # to a codec/inference child. Imports and model reads are strictly local.
        environment = {"PATH": os.defpath + ":/opt/homebrew/bin", "HOME": str(Path.home()),
                       "HF_HUB_OFFLINE": "1", "TRANSFORMERS_OFFLINE": "1", "HF_DATASETS_OFFLINE": "1",
                       "OMP_NUM_THREADS": "1", "OPENBLAS_NUM_THREADS": "1", "VECLIB_MAXIMUM_THREADS": "1",
                       "TOKENIZERS_PARALLELISM": "false"}
        process = await asyncio.create_subprocess_exec(
            sys.executable, "-m", "app.services.voice_worker", str(recording), str(model),
            str(settings.voice_max_duration_seconds), stdin=asyncio.subprocess.DEVNULL,
            stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL,
            env=environment, cwd=str(Path(__file__).resolve().parents[2]), start_new_session=True)
        try:
            async with asyncio.timeout(settings.voice_timeout_seconds):
                assert process.stdout is not None
                encoded = bytearray()
                while True:
                    chunk = await process.stdout.read(min(4096, 16385 - len(encoded)))
                    if not chunk:
                        break
                    encoded.extend(chunk)
                    if len(encoded) > 16384:
                        raise VoiceInputError("The transcription response exceeded its limit.")
                await process.wait()
            if process.returncode == 3:
                raise VoiceUnavailable()
            if process.returncode == 4:
                raise VoiceInputError("No clear speech was detected. Your draft is unchanged; try a short spoken sentence.")
            if process.returncode != 0:
                raise VoiceInputError("The recording could not be transcribed. Try a clear, short recording.")
            try:
                result = json.loads(encoded)
                text = result["text"]
                duration = result["duration_seconds"]
                if (not isinstance(text, str) or not text.strip() or len(text) > 4000
                        or not isinstance(duration, (int, float)) or not 0 < duration <= settings.voice_max_duration_seconds):
                    raise ValueError()
            except (ValueError, TypeError, KeyError):
                raise VoiceInputError("No clear speech was recognized. Try again closer to the microphone.") from None
            return {"text": text.strip(), "duration_seconds": duration,
                    "provider": "local-faster-whisper", "requires_review": True}
        except TimeoutError:
            raise VoiceInputError("Local transcription timed out. Try a shorter recording.") from None
        finally:
            # Cancellation does not leave inference running or release a lease
            # while the child still has private audio open.
            cleanup = asyncio.create_task(_terminate(process))
            while not cleanup.done():
                try:
                    await asyncio.shield(cleanup)
                except asyncio.CancelledError:
                    continue
            cleanup.result()
