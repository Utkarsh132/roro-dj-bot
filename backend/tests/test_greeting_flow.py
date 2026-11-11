import json
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from app.config import Settings
from app.main import app
from app.schemas import ChatRequest
from app.services.chat_orchestrator import ChatOrchestrator
from test_persistence_refactor import repository


@pytest.mark.asyncio
async def test_first_greeting_uses_shared_acceptance_and_replays_exactly_once(repository, monkeypatch):
    import app.services.chat_orchestrator as module
    monkeypatch.setattr(module, "get_provider", lambda _: pytest.fail("Greeting must not generate"))
    service = ChatOrchestrator(Settings(), repository)
    request = ChatRequest(session_id="instant-greeting", message="Hello!", web=False, client_turn_id=uuid4())
    response = await service.handle_chat(request)
    assert response.provider == "greeting" and response.quality.buffered
    assert "What are you working on" in response.reply
    assert not any(c.role == "language_generation" for c in response.components)
    replay = await service.handle_chat(request)
    assert replay.reply == response.reply and replay.performance["idempotency_replay"] == 1
    stored = repository.get_session_with_messages(request.session_id)["messages"]
    assert len(stored) == 2 and stored[-1]["content"] == response.reply


@pytest.mark.parametrize("streaming", [False, True])
def test_both_authenticated_endpoints_accept_greeting_without_inference(isolated_api_storage, monkeypatch, streaming):
    import app.services.chat_orchestrator as module
    monkeypatch.setattr(module, "get_provider", lambda _: pytest.fail("Greeting must not generate"))
    with TestClient(app) as client:
        response = client.post("/api/v1/chat" + ("/stream" if streaming else ""),
            json={"session_id": "instant-greeting-http", "message": "Hi", "web": False})
    assert response.status_code == 200
    if streaming:
        events = [json.loads(line) for line in response.text.splitlines()]
        result = next(e["response"] for e in events if e["type"] == "done")
        assert [e["text"] for e in events if e["type"] == "delta"] == [result["reply"]]
        assert any(e.get("stage") == "validating" for e in events)
    else:
        result = response.json()
    assert result["provider"] == "greeting"
    assert len(isolated_api_storage.get_session_with_messages("instant-greeting-http")["messages"]) == 2
