import asyncio
import json
from contextlib import contextmanager
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from app.config import Settings
from app.main import app, get_orchestrator
from app.schemas import ChatRequest
from app.services.active_turns import TurnSuperseded
from app.services.chat_orchestrator import ChatOrchestrator
from test_audio_fact_reads import row_counts
from test_response_quality import SequencedProvider

BAD = "Your pad's stereo correlation is -0.62."
GOOD = "Check the pad solo in mono, then bypass widening one effect at a time and compare the same passage at matched loudness. No measured cause is established without audio evidence."
PROMPT = "My synth pad weakens in mono. What should I check?"


@pytest.fixture
def service(isolated_api_storage, monkeypatch):
    import app.services.chat_orchestrator as module
    monkeypatch.setattr(module, "knowledge_block", AsyncMock(return_value=("", [])))
    monkeypatch.setattr(module, "retrieve_web", AsyncMock(side_effect=AssertionError("Unexpected web search")))
    return module, isolated_api_storage


@pytest.mark.parametrize("streaming", [False, True])
@pytest.mark.parametrize("replies,accepted", [([BAD, GOOD], True), ([BAD, BAD], False)])
def test_audio_guard_repairs_once_before_display_and_save(service, monkeypatch, streaming, replies, accepted):
    module, repo = service
    provider = SequencedProvider(replies)
    monkeypatch.setattr(module, "get_provider", lambda _: provider)
    app.dependency_overrides[get_orchestrator] = lambda: ChatOrchestrator(Settings(), repo)
    try:
        with TestClient(app) as client:
            response = client.post("/api/v1/chat" + ("/stream" if streaming else ""), json={
                "session_id": "guard-lifecycle", "message": PROMPT, "web": False, "client_turn_id": str(uuid4())})
            if streaming:
                events = [json.loads(line) for line in response.text.splitlines()]
                assert BAD not in "".join(e.get("text", "") for e in events if e["type"] == "delta")
                assert events[-1]["type"] == ("done" if accepted else "error")
                result = events[-1].get("response")
            else:
                assert response.status_code == (200 if accepted else 422)
                result = response.json() if accepted else None
            assert len(provider.sessions) == 2
            assert row_counts(repo) == ((2, 1) if accepted else (0, 0))
            if accepted:
                assert result["reply"] == GOOD and result["quality"]["retry_count"] == 1
                assert result["performance"]["buffered_audio_claims"] == 1
                history = client.get("/api/v1/sessions/guard-lifecycle").json()["messages"]
                assert len(history) == 2 and BAD not in str(history)
                assert BAD in provider.sessions[1].response_contract_block
    finally:
        app.dependency_overrides.clear()


def test_invalid_application_reply_does_not_invoke_model_for_repair(service, monkeypatch):
    module, repo = service
    monkeypatch.setattr(module, "guided_question", lambda *_: BAD)
    monkeypatch.setattr(module, "get_provider", lambda _: pytest.fail("Application bug must not generate a repair"))
    app.dependency_overrides[get_orchestrator] = lambda: ChatOrchestrator(Settings(), repo)
    try:
        with TestClient(app) as client:
            r = client.post("/api/v1/chat", json={"session_id": "bad-direct", "message": PROMPT, "web": False})
            assert r.status_code == 422 and row_counts(repo) == (0, 0)
    finally:
        app.dependency_overrides.clear()


@pytest.mark.asyncio
@pytest.mark.parametrize("phase", ["validation", "correction"])
@pytest.mark.parametrize("exception", [asyncio.CancelledError, TurnSuperseded])
async def test_cancel_or_steer_at_audio_guard_boundaries_never_saves(service, monkeypatch, phase, exception):
    module, repo = service
    state = {"obsolete": False}
    class Guard:
        def check_current(self):
            if state["obsolete"]:
                raise exception()
    provider = SequencedProvider([BAD, GOOD])
    original_stream = provider.stream
    async def stream(session, message):
        if phase == "correction" and provider.sessions:
            state["obsolete"] = True
        async for chunk in original_stream(session, message):
            yield chunk
    provider.stream = stream
    original_check = module.validate_audio_claims
    def validate(*args, **kwargs):
        result = original_check(*args, **kwargs)
        if phase == "validation":
            state["obsolete"] = True
        return result
    monkeypatch.setattr(module, "validate_audio_claims", validate)
    monkeypatch.setattr(module, "get_provider", lambda _: provider)
    runner = ChatOrchestrator(Settings(), repo, acceptance_guard=Guard())
    with pytest.raises(exception):
        async for _ in runner.stream_chat(ChatRequest(session_id="obsolete-audio", message=PROMPT, web=False)):
            pass
    assert row_counts(repo) == (0, 0)


@pytest.mark.asyncio
async def test_unrelated_ordinary_numeric_answer_retains_incremental_streaming(service, monkeypatch):
    module, repo = service
    provider = SequencedProvider(["A semitone ratio is approximately 1.05946.\nAn octave doubles frequency."])
    monkeypatch.setattr(module, "get_provider", lambda _: provider)
    events = [e async for e in ChatOrchestrator(Settings(), repo).stream_chat(
        ChatRequest(session_id="ordinary-numbers", message="Explain equal temperament briefly.", web=False))]
    assert sum(e["type"] == "delta" for e in events) == 2
    assert events[-1]["response"]["performance"]["buffered_audio_claims"] == 0
