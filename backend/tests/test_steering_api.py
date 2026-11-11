"""Real protected endpoints + orchestration, isolated DB and slow providers."""
import asyncio
from concurrent.futures import ThreadPoolExecutor
from threading import Event, Lock
from uuid import uuid4
import json

import pytest

from app.main import app, settings
from app.schemas import ChatRequest
from app.services.active_turns import ActiveTurnRegistry
from app.db.models import AuthSessionModel, utc_now
from datetime import timedelta
from test_private_beta_auth import beta, sign_in, chat


@pytest.fixture
def registry(monkeypatch):
    value = ActiveTurnRegistry()
    monkeypatch.setattr(app.state, "active_turns", value)
    return value


def test_real_stream_update_drains_old_provider_then_saves_only_updated_turn(beta, registry, monkeypatch):
    import app.services.chat_orchestrator as module
    started, release = Event(), Event()
    requests, active, peak = [], 0, 0
    lock = Lock()
    class Slow:
        name = "slow-test"
        async def stream(self, _, message):
            nonlocal active, peak
            with lock:
                index = len(requests)
                requests.append(message)
                active += 1
                peak = max(peak, active)
            try:
                if index == 0:
                    yield "Outdated provisional draft."
                    started.set()
                    assert await asyncio.to_thread(release.wait, 4)
                    yield "Discard this old tail."
                else:
                    yield "- Begin with a gentle instrumental groove.\n- Build energy with instrumental tracks."
            finally:
                with lock:
                    active -= 1
    monkeypatch.setattr(module, "get_provider", lambda _: Slow())
    with beta.client() as client:
        _, headers = sign_in(client)
        turn = str(uuid4())
        payload = dict(session_id="steering-real-stream", message="Explain how to arrange a house set.",
                       web=False, client_turn_id=turn, steerable=True)
        with ThreadPoolExecutor(max_workers=1) as executor:
            future = executor.submit(client.post, "/api/v1/chat/stream", json=payload, headers=headers)
            assert started.wait(3)
            body = dict(session_id=payload["session_id"], instruction_id=str(uuid4()),
                        text="Use exactly two bullets. Start gently and avoid vocals.", after_sequence=0)
            ack = client.post(f"/api/v1/chat/turns/{turn}/instructions", json=body, headers=headers)
            assert ack.status_code == 200 and ack.json()["status"] == "updating"
            duplicate = client.post(f"/api/v1/chat/turns/{turn}/instructions", json=body, headers=headers)
            assert duplicate.json() == ack.json()
            assert len(requests) == active == peak == 1
            release.set()
            response = future.result(5)
        events = [json.loads(line) for line in response.text.splitlines()]
        assert response.status_code == 200 and events[-1]["type"] == "done", events
        final = events[-1]["response"]
        assert len(requests) == 2 and peak == 1 and active == 0
        assert body["text"] in requests[1]
        assert final["original_request"] == payload["message"]
        assert [item["text"] for item in final["instructions"]] == [body["text"]]
        reset = next(i for i, event in enumerate(events) if event["type"] == "reset")
        assert not any("Outdated" in event.get("text", "") or "Discard" in event.get("text", "") for event in events[reset:])
        history = client.get("/api/v1/sessions/" + payload["session_id"], headers=headers).json()["messages"]
        assert len(history) == 2 and history[1]["content"] == final["reply"]
        assert history[0]["content"] == payload["message"] + "\n\nAdditional instruction 1:\n" + body["text"]
        # Registry expiration/restart retains completion truth and immutable ID.
        monkeypatch.setattr(app.state, "active_turns", ActiveTurnRegistry())
        late = client.post(f"/api/v1/chat/turns/{turn}/instructions", json={**body,
            "instruction_id": str(uuid4()), "text": "Now make it longer.", "after_sequence": 1}, headers=headers)
        assert late.status_code == 200 and late.json()["status"] == "completed"
        assert late.json()["response"]["reply"] == final["reply"]
        replay = client.post("/api/v1/chat/stream", json=payload, headers=headers)
        replay_final = [json.loads(line) for line in replay.text.splitlines()][-1]
        assert replay_final["response"]["instructions"] == final["instructions"] and len(requests) == 2


@pytest.mark.parametrize("operation", ["instructions", "cancel"])
@pytest.mark.parametrize("violation", ["foreign", "wrong_csrf", "foreign_origin", "expired", "guest"])
def test_steering_uses_existing_auth_csrf_and_owner_guards(beta, registry, operation, violation):
    client = beta.client()
    session, headers = sign_in(client)
    assert chat(client, "private-steering", headers).status_code == 200
    turn_id = str(uuid4())
    turn = registry.start(ChatRequest(session_id="private-steering", message="Explain groove.",
        client_turn_id=turn_id, steerable=True), beta.users["beta-a"])
    if violation == "foreign":
        client = beta.client()
        _, headers = sign_in(client, "beta-b")
    elif violation == "wrong_csrf":
        headers = {**headers, "X-CSRF-Token": "incorrect"}
    elif violation == "foreign_origin":
        headers = {**headers, "Origin": "https://untrusted.example"}
    elif violation == "expired":
        with beta.factory() as db, db.begin():
            for row in db.query(AuthSessionModel).filter_by(user_id=beta.users["beta-a"]).all():
                row.expires_at = utc_now() - timedelta(seconds=1)
    elif violation == "guest":
        client = beta.client()
        headers = {}
    body = {"session_id": "private-steering"}
    if operation == "instructions":
        body.update(instruction_id=str(uuid4()), text="Avoid vocals.", after_sequence=0)
    result = client.post(f"/api/v1/chat/turns/{turn_id}/{operation}", headers=headers, json=body)
    assert result.status_code == (404 if violation == "foreign" else 401 if violation in {"guest", "expired"} else 403)
    assert turn.snapshot()[0] == 0 and turn.state == "active"


def test_stop_cancels_turn_without_using_generation_capacity(beta, registry):
    client = beta.client()
    _, headers = sign_in(client)
    turn_id = str(uuid4())
    turn = registry.start(ChatRequest(session_id="stop-before-prepare", message="Explain groove.",
        client_turn_id=turn_id, steerable=True), beta.users["beta-a"])
    response = client.post(f"/api/v1/chat/turns/{turn_id}/cancel", json={"session_id": turn.session_id}, headers=headers)
    assert response.status_code == 200 and response.json()["status"] == "cancelled"
    assert app.state.admission.capacity()["active"] == 0


def test_ambiguous_stream_failure_quarantines_generation_capacity(beta, registry, monkeypatch):
    import httpx
    import app.services.chat_orchestrator as module
    class Interrupted:
        name = "synthetic-interrupted"
        async def stream(self, *_):
            yield "incomplete"
            raise httpx.ReadError("synthetic transport failure")
    monkeypatch.setattr(module, "get_provider", lambda _: Interrupted())
    client = beta.client()
    _, headers = sign_in(client)
    response = client.post("/api/v1/chat/stream", headers=headers, json={
        "session_id": "ambiguous-stream", "message": "Explain groove.", "web": False,
        "steerable": True, "client_turn_id": str(uuid4())})
    events = [json.loads(line) for line in response.text.splitlines()]
    assert events[-1]["code"] == "generation_recovery_required"
    assert app.state.admission.capacity()["active"] == app.state.admission.capacity()["available"] == 0
    retry = client.post("/api/v1/chat/stream", headers=headers, json={
        "session_id": "after-ambiguous-stream", "message": "Explain groove."})
    assert retry.status_code == 503 and retry.json()["code"] == "generation_recovery_required"
    assert beta.repository.get_session_with_messages("ambiguous-stream")["messages"] == []


@pytest.mark.asyncio
async def test_legacy_http_stream_keeps_admission_until_provider_is_drained(isolated_api_storage, monkeypatch):
    import app.services.chat_orchestrator as module
    from app.main import chat_stream, get_orchestrator
    from app.services.admission import RequestLimitError
    finish, started = asyncio.Event(), asyncio.Event()
    class Slow:
        name = "legacy-slow"
        async def stream(self, *_):
            started.set()
            yield "Old partial text."
            await finish.wait()
            yield "Old discarded text."
    monkeypatch.setattr(module, "get_provider", lambda _: Slow())
    orchestrator = get_orchestrator(isolated_api_storage)
    response = await chat_stream(ChatRequest(session_id="legacy-cancel", message="Explain groove.", web=False), orchestrator)
    stream = response.body_iterator
    while True:
        event = json.loads(await anext(stream))
        if event["type"] == "delta":
            break
    assert started.is_set()
    closing = asyncio.create_task(stream.aclose())
    await asyncio.sleep(0)
    assert app.state.admission.capacity()["active"] == 1 and not closing.done()
    with pytest.raises(RequestLimitError):
        app.state.admission.acquire("another-owner")
    finish.set()
    await asyncio.wait_for(closing, 1)
    assert app.state.admission.capacity()["active"] == 0
    assert isolated_api_storage.get_session_with_messages("legacy-cancel")["messages"] == []


@pytest.mark.asyncio
async def test_cancel_during_registration_cannot_leak_an_unclaimed_turn(isolated_api_storage, registry, monkeypatch):
    from app.main import prepare_active_turn
    started, release = Event(), Event()
    real_start = registry.start
    def blocked_start(*args, **kwargs):
        turn = real_start(*args, **kwargs)
        started.set()
        assert release.wait(3)
        return turn
    monkeypatch.setattr(registry, "start", blocked_start)
    request = ChatRequest(session_id="cancel-register", message="Explain groove.",
                          client_turn_id=uuid4(), steerable=True)
    task = asyncio.create_task(prepare_active_turn(request, isolated_api_storage))
    assert await asyncio.to_thread(started.wait, 2)
    task.cancel()
    await asyncio.sleep(0)
    assert not task.done()
    release.set()
    with pytest.raises(asyncio.CancelledError):
        await task
    turn = registry.lookup(request.client_turn_id, isolated_api_storage.auth.user_id, request.session_id)
    assert turn.state == "cancelled" and not turn.running and turn.finished_at is not None
