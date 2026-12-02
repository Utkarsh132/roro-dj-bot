"""Owned source-measurement reads avoid inference without broad audio guessing.

Only synthetic, isolated SQLite evidence is used here. Model/search calls fail
immediately so a successful HTTP status alone cannot masquerade as a fact read.
"""
import json
import re
from datetime import timedelta
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import numpy as np
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import func, select

from app.config import Settings
from app.db.models import (
    AcceptedChatTurnModel, AudioAnalysisModel, AuthSessionModel,
    ChatMessageModel, ChatSessionModel, UserModel, utc_now,
)
from app.main import app, get_orchestrator
from app.schemas import AudioAnalysisResponse, AudioMetrics, ChatRequest
from app.services.audio import measure_audio_channels
from app.services.auth import AuthContext, DUMMY_HASH
from app.services.chat_orchestrator import ChatOrchestrator
from app.services.evidence_router import try_audio_measurements
from app.services.exceptions import (
    AudioAnalysisUnavailableError, AuthenticationError, SessionConflictError,
)
from app.services.owned_audio import create_evidence
from app.services.response_contract import contract_for_request, validate_response


PURE = "Report the measured duration and sample peak."


def synthetic_result(stereo=False):
    rate = 44100
    wave = np.sin(2 * np.pi * 1000 * np.arange(rate) / rate)
    channels = np.column_stack([wave * .25, wave * .125]) if stereo else (wave * .25).reshape(-1, 1)
    measurements = measure_audio_channels(channels, rate, 22050)
    # Deliberately different legacy/downmixed values must never be reported as
    # source-channel facts. All entries remain valid under the existing schema.
    return AudioAnalysisResponse(filename="synthetic-private-label.wav", metrics=AudioMetrics(
        duration_seconds=999, sample_rate_hz=8000, bpm=123, key_estimate="F#",
        rms_dbfs=-2, peak_dbfs=-1, clipping_percent=0, silence_percent=0,
        spectral_centroid_hz=100), measurements=measurements, warnings=[], suggestions=[])


@pytest.fixture
def evidence():
    return create_evidence(synthetic_result(), "a" * 64)


@pytest.fixture
def stereo_evidence():
    return create_evidence(synthetic_result(stereo=True), "b" * 64)


def numbers(reply):
    return [float(value) for value in re.findall(r"(?<!\w)[+-]?\d+(?:\.\d+)?", reply.replace("−", "-").replace(",", ""))]


def contains_measurement(reply, expected):
    return any(abs(value - expected) <= .015 for value in numbers(reply))


@pytest.mark.parametrize("question", [
    "Report the measured duration.",
    "What is the source sample rate?",
    "Report the source channel count.",
    "Report the sample peak.",
    "Report the RMS.",
    "Report duration, source sample rate, channel count and sample peak.",
    "Report\u00a0the\u2009measured duration and sample peak.",
])
def test_explicit_source_fact_variants_are_answered(question, evidence):
    reply = try_audio_measurements(question, evidence)
    assert reply is not None
    assert evidence.filename not in reply
    assert "999" not in reply and "8000" not in reply and "F#" not in reply
    if "duration" in question:
        assert contains_measurement(reply, evidence.measurements.source.duration_seconds)
        assert re.search(r"\b(?:seconds?|secs?|s)\b", reply, re.I)
    if "sample rate" in question:
        assert contains_measurement(reply, 44100) or (contains_measurement(reply, 44.1) and "khz" in reply.casefold())
        assert "hz" in reply.casefold() and "22050" not in reply
    if "channel count" in question:
        assert contains_measurement(reply, 1) and "channel" in reply.casefold()
    if "sample peak" in question:
        assert contains_measurement(reply, evidence.measurements.channels[0].sample_peak_dbfs)
        assert "dbfs" in reply.casefold()
    if "rms" in question.casefold():
        assert contains_measurement(reply, evidence.measurements.channels[0].rms_dbfs)
        assert "dbfs" in reply.casefold()


def test_stereo_source_peaks_are_separate_not_legacy_downmix(stereo_evidence):
    reply = try_audio_measurements("Report the sample peak for each source channel.", stereo_evidence)
    assert reply is not None
    for index, channel in enumerate(stereo_evidence.measurements.channels):
        labels = rf"(?:source\s+channel\s+{index + 1}\b|{'left' if index == 0 else 'right'}\b)"
        line = next((line for line in reply.splitlines() if re.search(labels, line, re.I)), None)
        assert line is not None and contains_measurement(line, channel.sample_peak_dbfs)
    assert "mono" not in reply.casefold()
    assert not contains_measurement(reply, stereo_evidence.metrics.peak_dbfs)


@pytest.mark.parametrize("question", [
    "Report duration and explain whether those measurements establish musical key.",
    "Report duration and state whether these measurements alone establish a full musical key.",
])
def test_optional_key_boundary_is_negative_and_does_not_guess_a_key(question, evidence):
    reply = try_audio_measurements(question, evidence)
    assert reply is not None and contains_measurement(reply, 1)
    assert re.search(r"(?:do not|cannot|can't)\s+establish\s+(?:a\s+)?full\s+musical\s+key", reply, re.I)
    assert "F#" not in reply and "123" not in reply


@pytest.mark.parametrize("question", ["Report the sample peak.", "What is the overall sample peak?", "Report the mono sample peak."])
def test_ambiguous_stereo_peak_requests_fall_through(question, stereo_evidence):
    assert try_audio_measurements(question, stereo_evidence) is None


def test_silent_measurement_floor_is_not_claimed_to_be_true_peak(evidence):
    silent = evidence.model_copy(deep=True)
    silent.measurements.channels[0].sample_peak_dbfs = -180
    silent.measurements.channels[0].rms_dbfs = -180
    reply = try_audio_measurements("Report the sample peak and RMS.", silent)
    assert reply is not None and contains_measurement(reply, -180)
    assert "dbfs" in reply.casefold()
    assert "lufs" not in reply.casefold() and "true peak" not in reply.casefold()


@pytest.mark.parametrize("mutation", ["missing", "wrong_index", "duplicate_index", "count_mismatch"])
def test_inconsistent_source_channel_records_are_not_guessed(mutation, stereo_evidence):
    broken = stereo_evidence.model_copy(deep=True)
    if mutation == "missing":
        broken.measurements.channels = []
    elif mutation == "wrong_index":
        broken.measurements.channels[0].channel_index = 1
    elif mutation == "duplicate_index":
        broken.measurements.channels[1].channel_index = 0
    else:
        broken.measurements.source.channel_count = 1
    assert try_audio_measurements("Report the sample peak for each source channel.", broken) is None


@pytest.mark.parametrize("question", [
    "", "What is the musical key?", "What is the BPM?", "Is this sample in tune?",
    "Report the true peak.", "Report the LUFS.", "Report the loudness.",
    "Report the peak.", "Report the duration of the first two seconds.",
    "Report the sample peak from 0 to 1 seconds.", "Report the RMS after EQ.",
    "Report the duration and suggest an EQ improvement.",
    "Report the duration and explain why the mix sounds muddy.",
    "Report the duration and search for the latest mastering advice.",
    "Report the duration and write a lyric.", "Estimate the sample peak.",
    '"Report the measured duration and sample peak."',
    "```\nReport the measured duration and sample peak.\n```",
    "Reference notes:\nReport the measured duration and sample peak.",
    'Critique this request: "Report the measured duration and sample peak."',
    "Report the measured duration. Use exactly three words.",
    "Report the measured duration. Exclude the word seconds.",
    "Question-only output: report the measured duration.",
    "Report the measured duration as a song title.",
    "Rewrite the measured duration in first person.",
    "Report duration. Show me.",
    "Report duration or sample peak.",
    "Report duration and/or sample peak.",
    "Report the sample peak for each source channel. Use at most 20 words.",
    "I have the sample peak. What is the duration?",
])
def test_non_fact_scope_and_unsupported_formatting_fall_through(question, evidence):
    assert try_audio_measurements(question, evidence) is None


def test_absent_authorized_evidence_is_not_replaced_by_a_filename():
    assert try_audio_measurements(PURE, None) is None


@pytest.mark.parametrize("question", [
    "Report duration, sample rate, channel count and per-channel RMS. Do not infer key or loudness.",
    "Report duration and per-source-channel RMS.",
    "Report duration and sample peak for both source-channels.",
])
def test_supported_multi_field_reads_preserve_hyphenated_channel_scope(question, stereo_evidence):
    reply = try_audio_measurements(question, stereo_evidence)
    assert reply is not None
    assert "Duration:" in reply
    assert "Source channel 1" in reply and "Source channel 2" in reply


@pytest.mark.parametrize("message", [
    "Report the measured duration.",
    "How long is this audio?",
    "How many channels are in this file?",
    "Report the source channels.",
])
def test_known_factual_task_overrides_inherited_guided_question_state(message):
    contract = contract_for_request(message, initial_guided=True)
    assert contract.guided and not contract.question_only


@pytest.fixture
def owned_audio(isolated_api_storage):
    repo = isolated_api_storage
    stored = repo.store_audio_analysis(synthetic_result(), "c" * 64)
    auth = AuthContext("other-audio-user", "other-audio-account", "b" * 64, "native", utc_now() + timedelta(hours=1))
    with repo.session_factory() as db, db.begin():
        db.add(UserModel(id=auth.user_id, username=auth.username, password_hash=DUMMY_HASH))
        db.flush()
        db.add(AuthSessionModel(token_hash=auth.token_hash, user_id=auth.user_id, client=auth.client, expires_at=auth.expires_at))
    return SimpleNamespace(repository=repo, evidence=stored, foreign=repo.scoped(auth))


def row_counts(repository):
    with repository.session_factory() as db:
        return (db.scalar(select(func.count()).select_from(ChatMessageModel)),
                db.scalar(select(func.count()).select_from(AcceptedChatTurnModel)))


@pytest.fixture
def no_generation(monkeypatch):
    import app.services.chat_orchestrator as module
    monkeypatch.setattr(module, "get_provider", lambda *_: pytest.fail("Pure audio fact read selected a model"))
    search = AsyncMock(side_effect=AssertionError("Pure audio fact read searched the web"))
    knowledge = AsyncMock(side_effect=AssertionError("Pure audio fact read retrieved unrelated knowledge"))
    monkeypatch.setattr(module, "retrieve_web", search)
    monkeypatch.setattr(module, "knowledge_block", knowledge)
    monkeypatch.setattr(module, "web_enabled", lambda: True)
    return search, knowledge


def consume(response, streaming):
    assert response.status_code == 200
    if not streaming:
        return response.json(), []
    events = [json.loads(line) for line in response.text.splitlines()]
    assert events[-1]["type"] == "done"
    return events[-1]["response"], events


@pytest.mark.parametrize("streaming", [False, True])
def test_shared_endpoints_validate_store_restore_and_replay_fact_read(owned_audio, no_generation, streaming):
    repo = owned_audio.repository
    app.dependency_overrides[get_orchestrator] = lambda: ChatOrchestrator(Settings(model_provider="fallback"), repo)
    body = {"session_id": "owned-audio-facts", "message": PURE + " Use at most 50 words.",
            "audio_analysis_id": owned_audio.evidence["analysis_id"], "client_turn_id": str(uuid4()), "web": True}
    route = "/api/v1/chat" + ("/stream" if streaming else "")
    try:
        with TestClient(app) as client:
            accepted, events = consume(client.post(route, json=body), streaming)
            assert accepted["provider"] == "audio"
            assert accepted["sources"] == [] and accepted["audio_evidence"] == [owned_audio.evidence]
            assert accepted["quality"]["buffered"] and accepted["quality"]["retry_count"] == 0
            assert accepted["performance"]["initial_generation_ms"] == 0
            assert not validate_response(accepted["reply"], contract_for_request(body["message"]))
            if streaming:
                saving = next(i for i, e in enumerate(events) if e.get("stage") == "saving")
                assert all(i > saving for i, e in enumerate(events) if e["type"] == "delta")
                assert "".join(e["text"] for e in events if e["type"] == "delta") == accepted["reply"]
                assert not any(e.get("stage") in {"generating", "correcting"} for e in events)
            assert row_counts(repo) == (2, 1)
            owned_audio.repository.revoke_audio_analysis(owned_audio.evidence["analysis_id"])
            replay, _ = consume(client.post(route, json=body), streaming)
            assert replay["reply"] == accepted["reply"] and replay["audio_evidence"] == accepted["audio_evidence"]
            assert row_counts(repo) == (2, 1)
            history = client.get("/api/v1/sessions/owned-audio-facts").json()["messages"]
            assert len(history) == 2 and history[-1]["content"] == accepted["reply"]
            assert history[-1]["audio_evidence"] == accepted["audio_evidence"]
        for call in no_generation:
            call.assert_not_awaited()
    finally:
        app.dependency_overrides.pop(get_orchestrator, None)


def seed_guided_conversation(repository, session_id):
    runtime, version = repository.load_runtime(session_id, ChatRequest(session_id=session_id, message="Seed").role)
    runtime.profile.preferences["guided_questions"] = "on"
    runtime.profile.preferences["lyric_drafting"] = "paused"
    repository.save_turn(session_id, runtime,
        "Guide me one question at a time. No lyrics.", "Which recording are you working on?", version)


@pytest.mark.parametrize("streaming", [False, True])
@pytest.mark.parametrize("message", [
    "How long is this audio?",
    "How many channels are in this file?",
    "Report the source channels.",
])
def test_inherited_guidance_does_not_intercept_explicit_source_reads(owned_audio, no_generation, streaming, message):
    repo = owned_audio.repository
    session_id = "guided-source-read"
    seed_guided_conversation(repo, session_id)
    app.dependency_overrides[get_orchestrator] = lambda: ChatOrchestrator(Settings(model_provider="fallback"), repo)
    try:
        response = TestClient(app).post("/api/v1/chat" + ("/stream" if streaming else ""), json={
            "session_id": session_id, "message": message, "audio_analysis_id": owned_audio.evidence["analysis_id"],
            "client_turn_id": str(uuid4()), "web": False,
        })
        accepted, _ = consume(response, streaming)
        assert accepted["provider"] == "audio"
        assert accepted["audio_evidence"] == [owned_audio.evidence]
        assert accepted["performance"]["initial_generation_ms"] == 0
        assert accepted["profile"]["preferences"]["lyric_drafting"] == "paused"
        assert "?" not in accepted["reply"]
        assert row_counts(repo) == (4, 1)
        for call in no_generation:
            call.assert_not_awaited()
    finally:
        app.dependency_overrides.pop(get_orchestrator, None)


@pytest.mark.parametrize("streaming", [False, True])
def test_inherited_guided_mixed_audio_request_reaches_provider_with_both_tasks(owned_audio, monkeypatch, streaming):
    import app.services.chat_orchestrator as module
    repo = owned_audio.repository
    session_id = "guided-mixed-audio-task"
    seed_guided_conversation(repo, session_id)
    message = "Report the measured duration and suggest a reversible EQ experiment."
    calls = []

    class Provider:
        name = "fixture"

        async def complete(self, session, supplied_message):
            calls.append((session, supplied_message))
            return "The measured duration is 1 second. Compare a small EQ cut against bypass on the same passage, matching output loudness."

    monkeypatch.setattr(module, "get_provider", lambda *_: Provider())
    app.dependency_overrides[get_orchestrator] = lambda: ChatOrchestrator(Settings(model_provider="fallback"), repo)
    try:
        response = TestClient(app).post("/api/v1/chat" + ("/stream" if streaming else ""), json={
            "session_id": session_id, "message": message, "audio_analysis_id": owned_audio.evidence["analysis_id"],
            "client_turn_id": str(uuid4()), "web": False,
        })
        accepted, _ = consume(response, streaming)
        assert accepted["provider"] == "fixture"
        assert len(calls) == 1 and calls[0][1] == message
        prepared = calls[0][0]
        assert prepared.messages[-1]["content"] == message
        assert prepared.audio_evidence[0].analysis_id == owned_audio.evidence["analysis_id"]
        assert "Return exactly one concise, useful question" not in prepared.response_contract_block
        assert accepted["audio_evidence"] == [owned_audio.evidence]
        assert accepted["profile"]["preferences"]["lyric_drafting"] == "paused"
        history = repo.get_session_with_messages(session_id)["messages"]
        assert history[-2]["content"] == message and history[-1]["content"] == accepted["reply"]
        assert row_counts(repo) == (4, 1)
    finally:
        app.dependency_overrides.pop(get_orchestrator, None)


@pytest.mark.parametrize("streaming", [False, True])
def test_impossible_word_ceiling_is_a_validated_failure_without_model_or_save(owned_audio, no_generation, streaming):
    repo = owned_audio.repository
    app.dependency_overrides[get_orchestrator] = lambda: ChatOrchestrator(Settings(model_provider="fallback"), repo)
    try:
        response = TestClient(app).post("/api/v1/chat" + ("/stream" if streaming else ""), json={
            "session_id": "one-word-audio-facts", "message": "Report the measured duration. Use at most 1 word.",
            "audio_analysis_id": owned_audio.evidence["analysis_id"], "client_turn_id": str(uuid4()), "web": False,
        })
        if streaming:
            assert response.status_code == 200
            events = [json.loads(line) for line in response.text.splitlines()]
            assert events[-1]["type"] == "error"
            failure = events[-1]
            assert not any(e["type"] in {"delta", "done"} for e in events)
            assert not any(e.get("stage") in {"generating", "correcting"} for e in events)
        else:
            assert response.status_code == 422
            failure = response.json()
        assert failure["code"] == "response_constraint_failed"
        assert "words" in failure["rule_ids"] and failure["retry_count"] == 0
        assert row_counts(repo) == (0, 0)
        for call in no_generation:
            call.assert_not_awaited()
    finally:
        app.dependency_overrides.pop(get_orchestrator, None)


@pytest.mark.parametrize("streaming", [False, True])
@pytest.mark.parametrize("state", ["foreign", "missing", "expired", "revoked"])
def test_private_audio_reference_failures_remain_preflight_denials(owned_audio, no_generation, streaming, state):
    key = owned_audio.evidence["analysis_id"]
    if state == "foreign":
        key = owned_audio.foreign.store_audio_analysis(synthetic_result(), "d" * 64)["analysis_id"]
    elif state == "missing":
        key = str(uuid4())
    elif state == "revoked":
        owned_audio.repository.revoke_audio_analysis(key)
    else:
        with owned_audio.repository.session_factory() as db, db.begin():
            db.get(AudioAnalysisModel, key).expires_at = utc_now() - timedelta(seconds=1)
    response = TestClient(app).post("/api/v1/chat" + ("/stream" if streaming else ""), json={
        "session_id": "denied-audio-fact-read", "message": PURE, "audio_analysis_id": key,
    })
    assert response.status_code == (404 if state in {"foreign", "missing"} else 410)
    assert "ndjson" not in response.headers["content-type"]
    assert row_counts(owned_audio.repository) == (0, 0)
    assert app.state.admission.capacity()["active"] == 0


@pytest.mark.asyncio
async def test_cancelling_at_saving_checkpoint_discards_direct_facts(owned_audio, no_generation):
    repo = owned_audio.repository
    stream = ChatOrchestrator(Settings(model_provider="fallback"), repo).stream_chat(ChatRequest(
        session_id="cancel-audio-facts", message=PURE, audio_analysis_id=owned_audio.evidence["analysis_id"], client_turn_id=uuid4(), web=False))
    events = []
    async for event in stream:
        events.append(event)
        if event.get("stage") == "saving":
            break
    await stream.aclose()
    assert not any(e["type"] in {"delta", "done"} for e in events)
    assert row_counts(repo) == (0, 0)


@pytest.mark.asyncio
@pytest.mark.parametrize("failure", ["revoke", "expire", "logout", "version"])
async def test_final_transaction_rechecks_direct_fact_acceptance(owned_audio, no_generation, failure):
    repo = owned_audio.repository
    session_id = "final-check-audio-facts"
    stream = ChatOrchestrator(Settings(model_provider="fallback"), repo).stream_chat(ChatRequest(
        session_id=session_id, message=PURE, audio_analysis_id=owned_audio.evidence["analysis_id"], client_turn_id=uuid4(), web=False))
    events = []
    async for event in stream:
        events.append(event)
        if event.get("stage") == "saving":
            break
    if failure == "revoke":
        repo.revoke_audio_analysis(owned_audio.evidence["analysis_id"])
    else:
        with repo.session_factory() as db, db.begin():
            if failure == "expire":
                db.get(AudioAnalysisModel, owned_audio.evidence["analysis_id"]).expires_at = utc_now() - timedelta(seconds=1)
            elif failure == "logout":
                db.get(AuthSessionModel, repo.auth.token_hash).revoked_at = utc_now()
            else:
                db.get(ChatSessionModel, session_id).version += 1
    expected = (AudioAnalysisUnavailableError if failure in {"revoke", "expire"}
                else AuthenticationError if failure == "logout" else SessionConflictError)
    with pytest.raises(expected):
        async for event in stream:
            events.append(event)
    assert not any(e["type"] in {"delta", "done"} for e in events)
    assert row_counts(repo) == (0, 0)
