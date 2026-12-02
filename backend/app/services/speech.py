"""Bounded private speech output; never invokes Gemma or appends chat history.

One CPU worker subprocess serves one active job. Its interpreter/dependencies
are separate from the running model environment. Cancellation drains only that
owned process group before another synthesis job may start. Audio is transient
memory, authorized on every access and bounded by bytes, count and lifetime.
"""
from __future__ import annotations

import asyncio
import base64
from collections import deque
from dataclasses import dataclass, field
import hashlib
import io
import json
import logging
import math
import os
from pathlib import Path
import signal
import time
from uuid import uuid4
import wave

logger = logging.getLogger(__name__)
VOICES = {"female": "af_heart", "male": "am_michael"}
ENGINE = "kokoro-82m-local-cpu-v1"


class SpeechError(Exception):
    def __init__(self, code, status_code=503):
        self.code, self.status_code = code, status_code
        super().__init__(code)


def speech_availability(settings):
    worker = Path(settings.speech_worker_path) if settings.speech_worker_path else Path(__file__).resolve().parents[2] / "scripts" / "speech_worker.py"
    assets = Path(settings.speech_assets_path) if settings.speech_assets_path else None
    available = bool(settings.speech_enabled and settings.speech_python
                     and Path(settings.speech_python).is_file() and worker.is_file()
                     and assets and (assets / "manifest.json").is_file())
    return {"available": available, "engine": ENGINE, "language": "en-US",
            "voices": [{"id": key, "label": "RORO " + key.title(), "engine_voice": value}
                       for key, value in VOICES.items()],
            "reason": None if available else "speech_unavailable"}


class SpeechWorker:
    """A private JSON-lines peer; no shell, network listener or inherited keys."""
    def __init__(self, settings):
        self.settings, self.process = settings, None
        self.lock = asyncio.Lock()

    async def _start(self):
        if self.process is not None and self.process.returncode is None:
            return
        path = self.settings.speech_worker_path or str(Path(__file__).resolve().parents[2] / "scripts" / "speech_worker.py")
        env = {k: os.environ[k] for k in ("PATH", "HOME", "TMPDIR") if k in os.environ}
        env.update(HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1", TOKENIZERS_PARALLELISM="false",
                   OMP_NUM_THREADS="1", MKL_NUM_THREADS="1", OPENBLAS_NUM_THREADS="1",
                   PYTHONUNBUFFERED="1", CUDA_VISIBLE_DEVICES="", PYTORCH_ENABLE_MPS_FALLBACK="0")
        creation = asyncio.create_task(asyncio.create_subprocess_exec(
            self.settings.speech_python, "-u", path, "--assets", self.settings.speech_assets_path,
            stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.DEVNULL, env=env, start_new_session=True,
            limit=8 * 1024 * 1024))
        try:
            self.process = await asyncio.shield(creation)
        except asyncio.CancelledError:
            # A cancelled spawn can still create an OS child. Acquire its
            # handle before propagating cancellation so manager cleanup owns
            # and joins exactly that child, never an orphan or inference PID.
            while not creation.done():
                try:
                    await asyncio.shield(creation)
                except asyncio.CancelledError:
                    continue
            self.process = creation.result()
            raise

    async def synthesize(self, identifier, text, voice):
        async with self.lock:
            return await self._synthesize(identifier, text, voice)

    async def _synthesize(self, identifier, text, voice):
        if len(text) > 700 or voice not in VOICES:
            raise SpeechError("speech_invalid_chunk", 422)
        await self._start()
        process = self.process
        body = json.dumps({"id": identifier, "text": text, "voice": VOICES[voice]}, ensure_ascii=False).encode() + b"\n"
        process.stdin.write(body)
        await process.stdin.drain()
        try:
            line = await asyncio.wait_for(process.stdout.readline(), self.settings.speech_chunk_timeout_seconds)
            if not line or len(line) > 6 * 1024 * 1024:
                raise ValueError
            result = json.loads(line)
            if result.get("id") != identifier or result.get("ok") is not True or result.get("coverage_ok") is not True:
                raise ValueError
            data = base64.b64decode(result["audio_base64"], validate=True)
            if len(data) > 4 * 1024 * 1024:
                raise ValueError
            with wave.open(io.BytesIO(data), "rb") as audio:
                if (audio.getframerate() != 24000 or audio.getnchannels() != 1
                        or audio.getsampwidth() != 2 or audio.getnframes() < 240
                        or audio.getnframes() > 24000 * 90):
                    raise ValueError
                duration = audio.getnframes() / audio.getframerate() * 1000
                samples = audio.readframes(audio.getnframes())
                if len(samples) != audio.getnframes() * 2 or not any(samples):
                    raise ValueError
            synthesis_ms = float(result.get("synthesis_ms", 0))
            if not math.isfinite(synthesis_ms) or synthesis_ms < 0:
                raise ValueError
            return data, round(duration, 3), synthesis_ms
        except asyncio.TimeoutError:
            raise SpeechError("speech_synthesis_timeout") from None
        except (ValueError, KeyError, TypeError, wave.Error, EOFError, BrokenPipeError):
            raise SpeechError("speech_worker_failed") from None

    async def close(self):
        async with self.lock:
            await self._close()

    async def _close(self):
        process, self.process = self.process, None
        if process is None:
            return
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
        else:
            await process.wait()
        if process.stdin:
            process.stdin.close()


@dataclass
class SpeechJob:
    id: str
    owner: str
    session_id: str
    selector: dict
    document_hash: str
    session_version: int
    key: str
    voice: str
    repository: object
    created: float = field(default_factory=time.monotonic)
    state: str = "pending"
    chunks: list = field(default_factory=list)
    error: str | None = None
    task: asyncio.Task | None = None
    first_audio_ms: float | None = None
    synthesis_ms: float = 0
    finished: float | None = None
    cache_reused: bool = False
    cancel_requested: bool = False
    cleanup: asyncio.Task | None = None

    @property
    def size(self):
        return sum(len(chunk[0]) for chunk in self.chunks)

    def manifest(self):
        return {"job_id": self.id, "state": self.state, "voice": self.voice,
                "complete": self.state == "ready", "error": self.error,
                "engine": ENGINE, "language": "en-US",
                "cache_reused": self.cache_reused,
                "chunks": [{"index": i, "url": f"/api/v1/speech/jobs/{self.id}/chunks/{i}",
                            "duration_ms": chunk[1]} for i, chunk in enumerate(self.chunks)],
                "first_audio_ms": self.first_audio_ms, "synthesis_ms": round(self.synthesis_ms, 3),
                "audio_duration_ms": round(sum(chunk[1] for chunk in self.chunks), 3),
                "total_ms": round(((self.finished or time.monotonic()) - self.created) * 1000, 3)}


class SpeechManager:
    def __init__(self, settings, *, worker=None, clock=time.monotonic):
        self.settings, self.clock = settings, clock
        self.worker = worker or SpeechWorker(settings)
        self.jobs = {}
        self.active = None
        self.rates = {}
        self.idle = None
        self.request_jobs = {}
        self.tombstones = {}
        self.closed = False
        self.admitting = False
        self.expiry = None

    def _rate(self, owner, lane="create"):
        now = self.clock()
        for key in list(self.rates):
            while self.rates[key] and self.rates[key][0] < now - 60:
                self.rates[key].popleft()
            if not self.rates[key]:
                del self.rates[key]
        identity = (owner, lane)
        if identity not in self.rates and len(self.rates) >= 2048:
            raise SpeechError("speech_busy", 429)
        entries = self.rates.setdefault(identity, deque())
        maximum = 600 if lane == "read" else 120 if lane == "cancel" else self.settings.speech_requests_per_minute
        if len(entries) >= maximum:
            raise SpeechError("speech_rate_limited", 429)
        entries.append(now)

    def _prune(self):
        now = self.clock()
        self.tombstones = {key: deadline for key, deadline in self.tombstones.items() if deadline > now}
        self.request_jobs = {key: identifier for key, identifier in self.request_jobs.items() if identifier in self.jobs}
        for key, job in list(self.jobs.items()):
            if job.id != self.active and (now - (job.finished or job.created) > self.settings.speech_cache_ttl_seconds):
                del self.jobs[key]
        while (len(self.jobs) > self.settings.speech_cache_max_jobs
               or self._cache_size() > self.settings.speech_cache_max_bytes):
            old = next((key for key, job in self.jobs.items() if key != self.active), None)
            if old is None:
                break
            del self.jobs[old]

    def _cache_size(self):
        # Replays share immutable byte objects, not synthesis/playback lifecycle.
        unique = {id(chunk[0]): len(chunk[0]) for job in self.jobs.values() for chunk in job.chunks}
        return sum(unique.values())

    async def _verify(self, job, repository=None):
        repo = repository or job.repository
        doc = await asyncio.to_thread(repo.speech_document, job.session_id, **job.selector)
        if doc["content_sha256"] != job.document_hash or doc["session_version"] != job.session_version:
            raise SpeechError("speech_answer_changed", 409)
        return doc

    async def create(self, repository, session_id, selector, voice, request_id=None):
        if self.closed or not speech_availability(self.settings)["available"]:
            raise SpeechError("speech_unavailable")
        if self.expiry is None:
            self.expiry = asyncio.create_task(self._expire_cache())
        owner = repository.auth.user_id
        self._rate(owner)
        self._prune()
        request_key = (owner, request_id) if request_id else None
        if request_key in self.tombstones:
            raise SpeechError("speech_cancelled", 409)
        doc = await asyncio.to_thread(repository.speech_document, session_id, **selector)
        from app.services.speech_text import prepare_speech
        prepared = prepare_speech(doc["text"], sources=doc["sources"])
        if not prepared.text.strip() or len(prepared.text) > 32000 or not prepared.chunks or len(prepared.chunks) > 64:
            raise SpeechError("speech_text_too_long", 413)
        try:
            model_identity = hashlib.sha256((Path(self.settings.speech_assets_path) / "manifest.json").read_bytes()).hexdigest()
        except OSError:
            raise SpeechError("speech_unavailable") from None
        key = hashlib.sha256(json.dumps([owner, session_id, doc["identity"], doc["content_sha256"],
            doc["session_version"], voice, ENGINE, model_identity, prepared.version], separators=(",", ":")).encode()).hexdigest()
        self._prune()
        if request_key in self.tombstones:
            raise SpeechError("speech_cancelled", 409)
        if request_key and len(self.request_jobs) >= 2048:
            raise SpeechError("speech_busy", 429)
        # A request UUID identifies one playback lifecycle. Reusing that UUID
        # is idempotent, but another playback needs its own cancellation fence.
        previous = self.jobs.get(self.request_jobs.get(request_key)) if request_key else None
        if previous is not None:
            if previous.key != key:
                raise SpeechError("speech_request_changed", 409)
            if previous.state in {"pending", "synthesizing", "ready"}:
                await self._verify(previous, repository)
                if request_key in self.tombstones:
                    raise SpeechError("speech_cancelled", 409)
                return previous
            raise SpeechError("speech_cancelled", 409)
        for existing in list(self.jobs.values()):
            if existing.key == key and existing.state == "ready":
                await self._verify(existing, repository)
                if request_key in self.tombstones:
                    raise SpeechError("speech_cancelled", 409)
                # No await separates this final fence from cloning the ready
                # bytes. Distinct chunk lists keep late old cancellation from
                # clearing a newly requested replay's private audio.
                if existing.state != "ready":
                    break
                self._room_for_job()
                now = self.clock()
                replay = SpeechJob(str(uuid4()), owner, session_id, selector, doc["content_sha256"],
                    doc["session_version"], key, voice, repository, created=now, state="ready",
                    chunks=list(existing.chunks), first_audio_ms=0, finished=now, cache_reused=True)
                self.jobs[replay.id] = replay
                if request_key:
                    self.request_jobs[request_key] = replay.id
                return replay
        if self.active is not None or self.admitting:
            raise SpeechError("speech_busy", 429)
        self._room_for_job()
        self.admitting = True
        try:
            idle, self.idle = self.idle, None
            if idle:
                idle.cancel()
                # An idle reaper may already be draining the previous child.
                # It must finish before a replacement worker can be admitted.
                await asyncio.gather(idle, return_exceptions=True)
            current = await asyncio.to_thread(repository.speech_document, session_id, **selector)
            if (current["content_sha256"], current["session_version"]) != (doc["content_sha256"], doc["session_version"]):
                raise SpeechError("speech_answer_changed", 409)
            if self.closed or request_key in self.tombstones:
                raise SpeechError("speech_cancelled", 409)
            job = SpeechJob(str(uuid4()), owner, session_id, selector, doc["content_sha256"],
                            doc["session_version"], key, voice, repository, created=self.clock())
            self.jobs[job.id], self.active = job, job.id
            if request_key:
                self.request_jobs[request_key] = job.id
            job.task = asyncio.create_task(self._run(job, prepared.chunks))
            return job
        finally:
            self.admitting = False

    def _room_for_job(self):
        while len(self.jobs) >= self.settings.speech_cache_max_jobs:
            old = next((key for key in self.jobs if key != self.active), None)
            if old is None:
                raise SpeechError("speech_busy", 429)
            del self.jobs[old]

    async def _watch(self, job):
        while True:
            await asyncio.sleep(1)
            await self._verify(job)

    async def _run(self, job, chunks):
        watch = asyncio.create_task(self._watch(job))
        try:
            async with asyncio.timeout(self.settings.speech_timeout_seconds):
                job.state = "synthesizing"
                for index, text in enumerate(chunks):
                    if job.cancel_requested:
                        raise asyncio.CancelledError()
                    await self._verify(job)
                    work = asyncio.create_task(self.worker.synthesize(job.id + ":" + str(index), text, job.voice))
                    try:
                        done, _ = await asyncio.wait({work, watch}, return_when=asyncio.FIRST_COMPLETED)
                        if watch in done:
                            watch.result()
                        data, duration, synth_ms = await work
                        await self._verify(job)
                        if job.state != "synthesizing" or self.active != job.id:
                            raise asyncio.CancelledError()
                        if job.size + len(data) > self.settings.speech_job_max_bytes:
                            raise SpeechError("speech_audio_too_long", 413)
                        # Reclaim old private cache entries before retaining the
                        # next chunk; current job is itself bounded separately.
                        while self._cache_size() + len(data) > self.settings.speech_cache_max_bytes:
                            old = next((key for key in self.jobs if key != job.id), None)
                            if old is None:
                                raise SpeechError("speech_cache_full", 429)
                            del self.jobs[old]
                        job.chunks.append((data, duration))
                        job.synthesis_ms += synth_ms
                        if job.first_audio_ms is None:
                            job.first_audio_ms = round((self.clock() - job.created) * 1000, 3)
                    finally:
                        if not work.done():
                            work.cancel()
                        await self._join(work)
                await self._verify(job)
                if job.cancel_requested:
                    raise asyncio.CancelledError()
                job.state = "ready"
        except asyncio.CancelledError:
            job.state, job.error = "cancelled", None
            job.chunks.clear()
        except Exception as exc:
            job.state = "failed"
            job.error = exc.code if isinstance(exc, SpeechError) else "speech_synthesis_timeout" if isinstance(exc, TimeoutError) else "speech_authorization_failed" if type(exc).__name__ in {
                "AuthenticationError", "AuthenticationVerificationUnavailableError", "SessionNotFoundError", "CopilotAccessError"} else "speech_failed"
            job.chunks.clear()
            logger.info("speech.failed", extra={"speech_job_id": job.id, "failure_category": job.error})
        finally:
            await self._finalize(job, watch)

    @staticmethod
    async def _join(task):
        # Shield the join itself, including watch/work cleanup. A second Stop
        # or a disconnected cancellation request must never skip child drain
        # and strand the global synthesis slot.
        completion = asyncio.gather(task, return_exceptions=True)
        while not completion.done():
            try:
                await asyncio.shield(completion)
            except asyncio.CancelledError:
                continue
        return completion.result()[0]

    async def _finalize(self, job, watch=None):
        if job.cleanup is None:
            job.cleanup = asyncio.create_task(self._finish(job, watch))
        result = await self._join(job.cleanup)
        if isinstance(result, BaseException):
            raise result

    async def _finish(self, job, watch):
        if watch is not None:
            watch.cancel()
            await asyncio.gather(watch, return_exceptions=True)
        owns_slot = self.active == job.id
        if owns_slot and job.state != "ready":
            await self._drain_worker()
        job.finished = self.clock()
        if owns_slot:
            self.active = None
            if not self.closed:
                self.idle = asyncio.create_task(self._idle_close())

    async def _drain_worker(self):
        # Repeated cancellation cannot release the slot before owned process
        # cleanup; private speech cancellation never touches inference PID.
        task = asyncio.create_task(self.worker.close())
        while not task.done():
            try:
                await asyncio.shield(task)
            except asyncio.CancelledError:
                continue
        task.result()

    async def _idle_close(self):
        try:
            await asyncio.sleep(60)
            if self.active is None and not self.admitting:
                await self._drain_worker()
        except asyncio.CancelledError:
            return

    async def _expire_cache(self):
        try:
            while not self.closed:
                await asyncio.sleep(min(30, self.settings.speech_cache_ttl_seconds))
                self._prune()
        except asyncio.CancelledError:
            return

    def owned(self, identifier, owner):
        self._prune()
        job = self.jobs.get(identifier)
        if job is None or job.owner != owner:
            raise SpeechError("speech_not_found", 404)
        return job

    async def checked(self, identifier, repository):
        job = self.owned(identifier, repository.auth.user_id)
        try:
            await self._verify(job, repository)
        except BaseException:
            await self.cancel(job)
            raise
        return job

    async def cancel(self, job):
        first = not job.cancel_requested
        job.cancel_requested = True
        job.state, job.error = "cancelled", None
        job.chunks.clear()
        if job.task and not job.task.done():
            if first:
                job.task.cancel()
            await self._join(job.task)
        # Cancellation before _run's first scheduler tick never enters that
        # coroutine's finally block. The same finalizer also owns this case.
        await self._finalize(job)
        return job

    async def cancel_request(self, owner, request_id):
        self._prune()
        key = (owner, request_id)
        if key not in self.tombstones and len(self.tombstones) >= 2048:
            raise SpeechError("speech_busy", 429)
        # Keep this fence for the whole possible POST/synthesis deadline, not
        # merely until the DELETE response has reached the browser.
        self.tombstones[key] = self.clock() + self.settings.speech_timeout_seconds + 30
        identifier = self.request_jobs.get(key)
        if identifier in self.jobs:
            await self.cancel(self.jobs[identifier])

    async def close(self):
        self.closed = True
        if self.expiry:
            self.expiry.cancel()
            await asyncio.gather(self.expiry, return_exceptions=True)
            self.expiry = None
        if self.idle:
            self.idle.cancel()
            await asyncio.gather(self.idle, return_exceptions=True)
            self.idle = None
        for job in list(self.jobs.values()):
            if job.id == self.active or (job.task and not job.task.done()):
                await self.cancel(job)
        await self._drain_worker()
        self.jobs.clear()
        self.request_jobs.clear()
        self.tombstones.clear()
