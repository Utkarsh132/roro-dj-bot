"""Owned DSP references never confer access across accounts or after revocation."""
import copy
import hashlib
import json
from datetime import timedelta
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import numpy as np
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import func, select

from app.db.models import AudioAnalysisModel, AuthSessionModel, ChatMessageModel, UserModel, utc_now
from app.main import app, settings
from app.schemas import AudioAnalysisResponse, AudioMetrics, ChatRequest, CreativeRole, StudioContext
from app.services.audio import measure_audio_channels
from app.services.auth import AuthContext, DUMMY_HASH
from app.services.chat_orchestrator import ChatOrchestrator
from app.services.exceptions import AudioAnalysisUnavailableError
from app.services.owned_audio import evidence_context, safe_filename


@pytest.fixture
def result():
    samples = np.sin(2 * np.pi * 100 * np.arange(8000) / 8000).reshape(-1, 1) * 0.25
    measurements = measure_audio_channels(samples, 8000, 22050)
    return AudioAnalysisResponse(filename="synthetic.wav", metrics=AudioMetrics(
        duration_seconds=1, sample_rate_hz=8000, bpm=None, key_estimate=None,
        rms_dbfs=-15, peak_dbfs=-12, clipping_percent=0, silence_percent=0,
        spectral_centroid_hz=100), warnings=[], suggestions=[], measurements=measurements)


@pytest.fixture
def owned(isolated_api_storage, result):
    repository = isolated_api_storage
    evidence = repository.store_audio_analysis(result, hashlib.sha256(b"synthetic-input").hexdigest())
    context = AuthContext("foreign-audio-owner", "foreign-account", "b" * 64, "native",
                          utc_now() + timedelta(hours=1))
    with repository.session_factory() as db, db.begin():
        db.add(UserModel(id=context.user_id, username=context.username, password_hash=DUMMY_HASH))
        db.flush()
        db.add(AuthSessionModel(token_hash=context.token_hash, user_id=context.user_id,
                               client=context.client, expires_at=context.expires_at))
    return SimpleNamespace(repository=repository, evidence=evidence,
                           foreign=repository.scoped(context))


def message_count(repository):
    with repository.session_factory() as db:
        return db.scalar(select(func.count()).select_from(ChatMessageModel))


def test_upload_returns_owned_complete_evidence(monkeypatch, isolated_api_storage, result):
    import app.main as module
    monkeypatch.setattr(module, "analyze_audio_isolated", AsyncMock(return_value=result))
    data = b"synthetic-upload"
    response = TestClient(app).post("/api/v1/audio/analyze",
        files={"file": ("synthetic.wav", data, "audio/wav")})
    assert response.status_code == 200
    evidence = response.json()
    assert evidence["asset_sha256"] == hashlib.sha256(data).hexdigest()
    assert evidence["analysis_version"] == "dsp-bands-v1"
    assert evidence["measurements"]["source"]["channel_count"] == 1
    assert evidence["expires_at"] > evidence["created_at"]
    assert isolated_api_storage.resolve_audio_analysis(evidence["analysis_id"]) == evidence
    assert response.headers["cache-control"] == "no-store"
    with isolated_api_storage.session_factory() as db:
        row = db.get(AudioAnalysisModel, evidence["analysis_id"])
        assert row.owner_id == isolated_api_storage.auth.user_id
        assert "synthetic-upload" not in json.dumps(row.response_data)


def test_owned_get_returns_detached_snapshot_and_foreign_uniform_404(owned):
    client = TestClient(app)
    key = owned.evidence["analysis_id"]
    assert client.get(f"/api/v1/audio/analyses/{key}").json() == owned.evidence
    other = owned.foreign.store_audio_analysis(AudioAnalysisResponse.model_validate(owned.evidence),
                                             owned.evidence["asset_sha256"])
    for verb in (client.get, client.delete):
        foreign = verb(f"/api/v1/audio/analyses/{other['analysis_id']}")
        missing = verb(f"/api/v1/audio/analyses/{uuid4()}")
        assert foreign.status_code == missing.status_code == 404
        assert foreign.json() == missing.json()
    loaded = owned.repository.resolve_audio_analysis(key)
    loaded["measurements"]["source"]["duration_seconds"] = 99
    assert owned.repository.resolve_audio_analysis(key) == owned.evidence


@pytest.mark.parametrize("route", ["/api/v1/chat", "/api/v1/chat/stream"])
def test_foreign_reference_denied_before_generation_and_stream_headers(owned, monkeypatch, route):
    import app.services.chat_orchestrator as module
    evidence = owned.foreign.store_audio_analysis(AudioAnalysisResponse.model_validate(owned.evidence),
                                                owned.evidence["asset_sha256"])
    monkeypatch.setattr(module, "get_provider", lambda *_: pytest.fail("Foreign reference selected a provider"))
    response = TestClient(app).post(route, json={"session_id": "foreign-audio-reference",
        "message": "Review this audio", "audio_analysis_id": evidence["analysis_id"]})
    assert response.status_code == 404
    assert response.json()["code"] == "audio_analysis_not_found"
    assert "ndjson" not in response.headers["content-type"]
    assert message_count(owned.repository) == 0
    assert app.state.admission.capacity()["active"] == 0


@pytest.mark.parametrize("state", ["expired", "revoked"])
def test_new_use_of_expired_or_revoked_analysis_returns_410(owned, state):
    key = owned.evidence["analysis_id"]
    if state == "revoked":
        assert TestClient(app).delete(f"/api/v1/audio/analyses/{key}").status_code == 204
    else:
        with owned.repository.session_factory() as db, db.begin():
            db.get(AudioAnalysisModel, key).expires_at = utc_now() - timedelta(seconds=1)
    client = TestClient(app)
    assert client.get(f"/api/v1/audio/analyses/{key}").status_code == 410
    for route in ("/api/v1/chat", "/api/v1/chat/stream"):
        response = client.post(route, json={"session_id": "unavailable-audio-reference",
            "message": "Review this audio", "audio_analysis_id": key})
        assert response.status_code == 410
        assert response.json()["code"] == "audio_analysis_unavailable"
    assert message_count(owned.repository) == 0


def test_tampered_measurements_cannot_be_saved(owned):
    runtime, version = owned.repository.load_runtime("tampered-audio", CreativeRole.PRODUCER)
    forged = copy.deepcopy(owned.evidence)
    forged["measurements"]["source"]["duration_seconds"] = 99
    with pytest.raises(ValueError, match="owned server analysis"):
        owned.repository.save_turn("tampered-audio", runtime, "Review", "Reply", version, audio_evidence=[forged])
    assert message_count(owned.repository) == 0
    assert owned.repository.get_session_with_messages("tampered-audio")["version"] == version


@pytest.mark.parametrize("route", ["/api/v1/chat", "/api/v1/chat/stream"])
def test_accepted_snapshot_and_replay_survive_later_revocation(owned, monkeypatch, route):
    import app.services.chat_orchestrator as module
    calls = []
    class Provider:
        name = "fixture"
        async def complete(self, session, message):
            calls.append(session)
            return "The source is mono. Compare any EQ change at matched loudness."
    monkeypatch.setattr(module, "get_provider", lambda *_: Provider())
    body = {"session_id": "accepted-audio", "message": "Review my supplied audio",
            "audio_analysis_id": owned.evidence["analysis_id"], "client_turn_id": str(uuid4()), "web": False}
    client = TestClient(app)
    def consume(response):
        assert response.status_code == 200
        if route.endswith("stream"):
            events = [json.loads(line) for line in response.text.splitlines()]
            if any(event.get("stage") == "saving" for event in events):
                assert next(i for i, event in enumerate(events) if event["type"] == "delta") > next(i for i, event in enumerate(events) if event.get("stage") == "saving")
            return events[-1]["response"]
        return response.json()
    accepted = consume(client.post(route, json=body))
    assert accepted["audio_evidence"] == [owned.evidence]
    assert accepted["quality"]["buffered"]
    assert owned.evidence["analysis_id"] in calls[0].response_contract_block
    owned.repository.revoke_audio_analysis(owned.evidence["analysis_id"])
    replay = consume(client.post(route, json=body))
    assert replay["reply"] == accepted["reply"]
    assert replay["audio_evidence"] == accepted["audio_evidence"]
    assert len(calls) == 1 and message_count(owned.repository) == 2
    restored = client.get("/api/v1/sessions/accepted-audio").json()["messages"][-1]
    assert restored["audio_evidence"] == accepted["audio_evidence"]
    assert restored["components"] == accepted["components"]


@pytest.mark.parametrize("route", ["/api/v1/chat", "/api/v1/chat/stream"])
def test_revocation_during_generation_prevents_commit_and_visible_candidate(owned, monkeypatch, route):
    import app.services.chat_orchestrator as module
    class Provider:
        name = "fixture"
        async def complete(self, session, message):
            owned.repository.revoke_audio_analysis(owned.evidence["analysis_id"])
            return "A provisional private answer."
    monkeypatch.setattr(module, "get_provider", lambda *_: Provider())
    response = TestClient(app).post(route, json={"session_id": "revoked-inflight-audio",
        "message": "Review this supplied audio", "audio_analysis_id": owned.evidence["analysis_id"], "web": False})
    if route.endswith("stream"):
        assert response.status_code == 200
        events = [json.loads(line) for line in response.text.splitlines()]
        assert events[-1]["code"] == "audio_analysis_unavailable"
        assert not any(event["type"] in {"delta", "done"} for event in events)
    else:
        assert response.status_code == 410
    assert "provisional" not in response.text
    assert message_count(owned.repository) == 0


@pytest.mark.asyncio
async def test_client_studio_metrics_never_become_authoritative(owned):
    request = ChatRequest(session_id="spoofed-studio", message="Suggest a fair EQ comparison", web=False,
        studio=StudioContext(filename="supplied.wav", metrics=AudioMetrics(
            duration_seconds=999, sample_rate_hz=96000, bpm=999, key_estimate="F#",
            rms_dbfs=100, peak_dbfs=100, clipping_percent=100, silence_percent=100,
            spectral_centroid_hz=99999)), audio_analysis_id=owned.evidence["analysis_id"])
    session, *_ = await ChatOrchestrator(settings, owned.repository)._prepare(request, {})
    assert session.studio.metrics is None
    assert '"duration_seconds":999' not in session.response_contract_block
    assert '"bpm":999' not in session.response_contract_block
    assert session.audio_evidence[0].measurements.source.duration_seconds == 1


def test_filename_and_prompt_context_are_bounded(result):
    from app.services.owned_audio import create_evidence
    result.filename = "../../private\\input\n.wav"
    evidence = create_evidence(result, "a" * 64)
    assert evidence.filename == "input.wav"
    assert safe_filename("\x00") == "audio"
    assert len(evidence_context(evidence)) < 16000
    assert evidence.filename not in evidence_context(evidence)
