"""Filename-only evidence questions need neither inference nor search."""
import json
from unittest.mock import AsyncMock

import pytest
from fastapi.testclient import TestClient

from app.config import Settings
from app.main import app, get_orchestrator
from app.schemas import StudioContext
from app.services.capability_router import try_capability_boundary
from app.services.chat_orchestrator import ChatOrchestrator


QUESTIONS = [
    "No measured audio analysis has been supplied. Can you establish the BPM or musical key from my filename alone?",
    "My filename says synthetic-untitled.wav. With no measured analysis supplied, can that filename prove the key or tempo?",
    "Without audio measurements, does the name synthetic-untitled.wav reveal whether a sample is in tune?",
    "Could a file name alone confirm the musical key?",
    "Can the filename alone measure tempo?",
]
STUDIO = StudioContext(filename="synthetic-untitled.wav", eq_db={})


@pytest.mark.parametrize("question", QUESTIONS)
def test_only_the_requested_boundary_is_answered(question):
    reply = try_capability_boundary(question, STUDIO)
    assert reply is not None and reply.startswith("No. A filename alone cannot establish")
    assert "synthetic-untitled.wav" not in reply
    assert "120" not in reply and "C major" not in reply
    if "tune" in question:
        assert "in tune" in reply and "tempo" not in reply


@pytest.mark.parametrize("question", [
    "Can a filename alone prove tempo? Explain how I should measure it.",
    "Can a filename alone prove tempo, and could you estimate it from the waveform?",
    "Can a filename alone prove tempo? Can you analyze this recording?",
    "Can a filename alone prove tempo? Search the newest analysis tools.",
    "Can a filename alone prove tempo? Write a hook.",
    "Can the filename reveal the advertised BPM tag?",
    "What BPM is written in the filename?",
    "Can my band name alone reveal whether a sample is in tune?",
    'Critique this question: "Can a filename alone prove tempo?"',
    '"Can a filename alone prove tempo?"',
    "```\nCan a filename alone prove tempo?\n```",
    "Respond in 3 words. Can a filename alone prove tempo?",
    "Question-only output: Can a filename alone prove tempo?",
    "Can a filename alone prove tempo? " + "x" * 700,
])
def test_mixed_tasks_metadata_quotations_and_formatting_are_not_intercepted(question):
    assert try_capability_boundary(question) is None


@pytest.mark.parametrize("streaming", [False, True])
@pytest.mark.parametrize("question", QUESTIONS)
def test_shared_endpoints_persist_one_boundary_reply_without_model_or_search(
    isolated_api_storage, monkeypatch, streaming, question
):
    import app.services.chat_orchestrator as module
    search = AsyncMock(side_effect=AssertionError("Filename boundary requires no search"))
    monkeypatch.setattr(module, "retrieve_web", search)
    monkeypatch.setattr(module, "get_provider", lambda _: (_ for _ in ()).throw(
        AssertionError("Filename boundary requires no inference")))
    app.dependency_overrides[get_orchestrator] = lambda: ChatOrchestrator(
        Settings(model_provider="fallback"), isolated_api_storage)
    try:
        with TestClient(app) as client:
            result = client.post("/api/v1/chat" + ("/stream" if streaming else ""), json={
                "session_id": "filename-boundary-fixture", "message": question,
                "studio": {"filename": STUDIO.filename, "eq_db": {}}, "web": True,
            })
        assert result.status_code == 200
        answer = json.loads(result.text.splitlines()[-1])["response"] if streaming else result.json()
        assert answer["provider"] == "capability"
        assert answer["reply"].startswith("No. A filename alone cannot establish")
        assert answer["performance"]["initial_generation_ms"] == 0
        assert answer["sources"] == []
        search.assert_not_awaited()
        messages = isolated_api_storage.get_session_with_messages("filename-boundary-fixture")["messages"]
        assert len(messages) == 2 and messages[-1]["content"] == answer["reply"]
    finally:
        app.dependency_overrides.pop(get_orchestrator, None)
