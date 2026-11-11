"""Synthetic voice boundaries, authenticated transport and owned child cleanup."""
import asyncio
from datetime import timedelta
import json
import os
from pathlib import Path
import sys
from unittest.mock import AsyncMock

from fastapi.testclient import TestClient
import pytest

from app.main import app, get_current_auth, settings
from app.services import voice
import app.voice_routes as routes
from app.db.models import AuthSessionModel, utc_now
from app.services.exceptions import AuthenticationError


@pytest.fixture
def local_speech(monkeypatch):
    monkeypatch.setattr(routes, "availability", lambda _: {"available": True})
    work = AsyncMock(return_value={"text": "Synthetic recognized words", "duration_seconds": 1.0,
                                  "provider": "local-faster-whisper", "requires_review": True})
    monkeypatch.setattr(routes, "transcribe_bytes", work)
    return work


def test_voice_result_uses_existing_identity_and_does_not_store_transcript(local_speech, isolated_api_storage):
    # Voice can run while a chat generation has admission; it never overlaps
    # another speech worker and does not consume a second text-generation slot.
    permit = app.state.admission.acquire(isolated_api_storage.auth.user_id)
    try:
        with TestClient(app, base_url="https://testserver") as client:
            response = client.post("/api/v1/voice/transcribe", files={"file": ("synthetic.wav", b"synthetic", "audio/wav")})
        assert response.status_code == 200
        assert response.json()["requires_review"] is True
        assert response.headers["cache-control"] == "no-store"
        assert app.state.admission.capacity()["active"] == 1
        local_speech.assert_awaited_once()
        assert isolated_api_storage.list_sessions() == []
    finally:
        permit.release()


def test_guest_cannot_access_voice_status_or_transcription(local_speech):
    app.dependency_overrides.pop(get_current_auth)
    with TestClient(app, base_url="https://testserver") as client:
        for method, path in [("get", "status"), ("post", "transcribe")]:
            response = getattr(client, method)("/api/v1/voice/" + path)
            assert response.status_code == 401
            assert response.headers["cache-control"] == "no-store"
    local_speech.assert_not_awaited()


def test_cookie_voice_requires_existing_csrf_and_own_origin(local_speech, isolated_api_storage):
    from app.services.auth import token_digest
    context = isolated_api_storage.auth
    with isolated_api_storage.session_factory() as db, db.begin():
        db.add(AuthSessionModel(token_hash=token_digest("s" * 43), user_id=context.user_id,
            client="web", csrf_token="c" * 43, expires_at=utc_now() + timedelta(hours=1)))
    app.dependency_overrides.pop(get_current_auth)
    with TestClient(app, base_url="https://testserver") as client:
        client.cookies.set(settings.auth_cookie_name, "s" * 43)
        for headers in [{"Origin": "https://testserver"}, {"Origin": "https://foreign.invalid", "X-CSRF-Token": "c" * 43}]:
            response = client.post("/api/v1/voice/transcribe", files={"file": ("a.wav", b"synthetic", "audio/wav")}, headers=headers)
            assert response.status_code == 403
        response = client.post("/api/v1/voice/transcribe", files={"file": ("a.wav", b"synthetic", "audio/wav")},
            headers={"Origin": "https://testserver", "X-CSRF-Token": "c" * 43})
        assert response.status_code == 200
    local_speech.assert_awaited_once()


@pytest.mark.parametrize("expired", [True, False])
def test_expiry_or_revocation_before_voice_returns_no_result(local_speech, isolated_api_storage, expired):
    with isolated_api_storage.session_factory() as db, db.begin():
        row = db.get(AuthSessionModel, isolated_api_storage.auth.token_hash)
        if expired:
            row.expires_at = utc_now() - timedelta(seconds=1)
        else:
            row.revoked_at = utc_now()
    with TestClient(app, base_url="https://testserver") as client:
        response = client.post("/api/v1/voice/transcribe", files={"file": ("a.wav", b"synthetic", "audio/wav")})
    assert response.status_code == 401 and "text" not in response.json()
    local_speech.assert_not_awaited()


def test_expiry_after_processing_rejects_private_transcript(local_speech, monkeypatch, isolated_api_storage):
    async def expire(*args):
        with isolated_api_storage.session_factory() as db, db.begin():
            db.get(AuthSessionModel, isolated_api_storage.auth.token_hash).revoked_at = utc_now()
        return {"text": "Never release this synthetic result", "duration_seconds": 1, "requires_review": True}
    monkeypatch.setattr(routes, "transcribe_bytes", expire)
    with TestClient(app, base_url="https://testserver") as client:
        response = client.post("/api/v1/voice/transcribe", files={"file": ("a.wav", b"synthetic", "audio/wav")})
    assert response.status_code == 401 and "Never release" not in response.text


def test_unavailable_voice_does_not_ask_a_text_model_to_transcribe(local_speech, monkeypatch):
    monkeypatch.setattr(routes, "availability", lambda _: {"available": False})
    with TestClient(app, base_url="https://testserver") as client:
        response = client.post("/api/v1/voice/transcribe", files={"file": ("a.wav", b"synthetic", "audio/wav")})
    assert response.status_code == 503
    local_speech.assert_not_awaited()


@pytest.mark.parametrize("files", [[], [("wrong", ("a.wav", b"synthetic", "audio/wav"))],
                                    [("file", ("a.wav", b"synthetic", "audio/wav")), ("file", ("b.wav", b"synthetic", "audio/wav"))]])
def test_malformed_or_multiple_uploads_rejected(local_speech, files):
    with TestClient(app, base_url="https://testserver") as client:
        response = client.post("/api/v1/voice/transcribe", files=files)
    assert response.status_code in {400, 415, 422}
    local_speech.assert_not_awaited()


def test_voice_upload_bounded_before_multipart_parser(local_speech, monkeypatch):
    monkeypatch.setattr(settings, "voice_max_upload_bytes", 16)
    monkeypatch.setattr(settings, "multipart_overhead_bytes", 1)
    with TestClient(app, base_url="https://testserver") as client:
        response = client.post("/api/v1/voice/transcribe", content=b"a" * 18,
            headers={"Content-Type": "multipart/form-data; boundary=synthetic"})
    assert response.status_code == 413
    assert response.json()["code"] == "request_too_large"
    local_speech.assert_not_awaited()


@pytest.mark.asyncio
async def test_single_speech_permit_has_no_queue_and_recovers():
    async with voice.voice_permit():
        with pytest.raises(voice.VoiceBusy):
            async with voice.voice_permit():
                raise AssertionError("overlapping speech job")
    async with voice.voice_permit():
        pass


@pytest.fixture
def child_factory(monkeypatch, tmp_path):
    monkeypatch.setattr(voice, "local_model", lambda _: tmp_path)
    original = asyncio.create_subprocess_exec
    children, paths = [], []
    def install(code):
        async def launch(*args, **kwargs):
            paths.append(Path(args[3]))
            assert paths[-1].is_file() and paths[-1].stat().st_mode & 0o777 == 0o600
            assert paths[-1].parent.stat().st_mode & 0o777 == 0o700
            assert kwargs["env"]["HF_HUB_OFFLINE"] == "1"
            assert not any("SECRET" in key or "TOKEN" in key and key != "TOKENIZERS_PARALLELISM" or "PROXY" in key for key in kwargs["env"])
            process = await original(sys.executable, "-c", code, **kwargs)
            children.append(process)
            return process
        monkeypatch.setattr(voice.asyncio, "create_subprocess_exec", launch)
    return install, children, paths


@pytest.mark.asyncio
async def test_child_result_and_fragmented_stdout_cleanup(child_factory):
    install, children, paths = child_factory
    install("import sys,time;sys.stdout.write('{\"text\":\"synthetic');sys.stdout.flush();time.sleep(.02);sys.stdout.write(' speech\",\"duration_seconds\":1}')")
    result = await voice.transcribe_bytes(b"synthetic", "audio/wav", settings)
    assert result["text"] == "synthetic speech" and result["requires_review"]
    assert children[0].returncode == 0 and not paths[0].parent.exists()


@pytest.mark.asyncio
async def test_timeout_terminates_and_reaps_before_private_cleanup(child_factory, monkeypatch):
    install, children, paths = child_factory
    install("import time;time.sleep(20)")
    monkeypatch.setattr(settings, "voice_timeout_seconds", .05)
    with pytest.raises(voice.VoiceInputError, match="timed out"):
        await voice.transcribe_bytes(b"synthetic", "audio/wav", settings)
    assert children[0].returncode is not None and not paths[0].parent.exists()


@pytest.mark.asyncio
async def test_cancellation_reaps_child_and_keeps_lease_until_cleanup(child_factory, monkeypatch):
    install, children, paths = child_factory
    install("import time;time.sleep(20)")
    gate = asyncio.Event(); original = voice._terminate
    async def delayed(process):
        await gate.wait()
        await original(process)
    monkeypatch.setattr(voice, "_terminate", delayed)
    async def run():
        async with voice.voice_permit():
            await voice.transcribe_bytes(b"synthetic", "audio/wav", settings)
    task = asyncio.create_task(run())
    while not children:
        await asyncio.sleep(.001)
    task.cancel(); await asyncio.sleep(.01); task.cancel(); await asyncio.sleep(.01)
    with pytest.raises(voice.VoiceBusy):
        async with voice.voice_permit():
            pass
    assert paths[0].exists() and not task.done()
    gate.set()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert children[0].returncode is not None and not paths[0].parent.exists()
    async with voice.voice_permit():
        pass


@pytest.mark.asyncio
@pytest.mark.parametrize("code", ["print('a'*17000)", "print('{}')", "print('{\"text\":\"\",\"duration_seconds\":1}')", "raise SystemExit(2)"])
async def test_bad_child_output_is_bounded_and_private_files_cleaned(child_factory, code):
    install, children, paths = child_factory; install(code)
    with pytest.raises(voice.VoiceInputError):
        await voice.transcribe_bytes(b"synthetic", "audio/wav", settings)
    assert children[0].returncode is not None and not paths[0].parent.exists()


@pytest.mark.asyncio
async def test_unavailable_worker_is_a_service_failure_and_cleans_private_audio(child_factory):
    install, children, paths = child_factory; install("raise SystemExit(3)")
    with pytest.raises(voice.VoiceUnavailable):
        await voice.transcribe_bytes(b"synthetic", "audio/wav", settings)
    assert children[0].returncode == 3 and not paths[0].parent.exists()


@pytest.mark.asyncio
async def test_non_speech_worker_has_specific_error_and_cleans_private_audio(child_factory):
    install, children, paths = child_factory; install("raise SystemExit(4)")
    with pytest.raises(voice.VoiceInputError, match="No clear speech was detected"):
        await voice.transcribe_bytes(b"synthetic", "audio/wav", settings)
    assert children[0].returncode == 4 and not paths[0].parent.exists()


@pytest.mark.asyncio
async def test_disconnect_cancels_owned_work_before_returning(monkeypatch):
    class Request:
        async def is_disconnected(self): return True
    class Repository:
        def authorize_identity(self): pass
    stopped = asyncio.Event()
    async def work(*args):
        try:
            await asyncio.sleep(20)
        finally:
            stopped.set()
    monkeypatch.setattr(routes, "transcribe_bytes", work)
    with pytest.raises(asyncio.CancelledError):
        await routes.owned_transcription(Request(), Repository(), b"synthetic", "audio/wav", settings)
    assert stopped.is_set()


@pytest.mark.asyncio
async def test_revocation_guard_cancels_work_and_never_returns_transcript(monkeypatch):
    class Request:
        async def is_disconnected(self): return False
    class Repository:
        def authorize_identity(self): raise AuthenticationError("synthetic revoke")
    stopped = asyncio.Event()
    async def work(*args):
        try:
            await asyncio.sleep(20)
        finally:
            stopped.set()
    monkeypatch.setattr(routes, "transcribe_bytes", work)
    with pytest.raises(AuthenticationError):
        await routes.owned_transcription(Request(), Repository(), b"synthetic", "audio/wav", settings)
    assert stopped.is_set()


@pytest.mark.asyncio
async def test_voice_chunked_body_and_slow_read_rejected_before_parser():
    from types import SimpleNamespace
    from app.middleware.request_limits import RequestBodyLimitMiddleware
    values = SimpleNamespace(voice_max_upload_bytes=16, max_upload_mb=1, multipart_overhead_bytes=4,
                             json_body_limit_bytes=16, body_read_timeout_seconds=.01)
    called = []
    async def inner(scope, receive, send):
        called.append(True)
    middleware = RequestBodyLimitMiddleware(inner, values)
    scope = {"type": "http", "path": "/api/v1/voice/transcribe", "headers": [(b"content-type", b"multipart/form-data; boundary=x")]}
    for slow, expected in [(False, 413), (True, 408)]:
        messages = []
        async def send(message): messages.append(message)
        async def receive():
            if slow:
                await asyncio.sleep(1)
            return {"type": "http.request", "body": bytes(21), "more_body": True}
        await middleware(scope, receive, send)
        assert messages[0]["status"] == expected
    assert not called
