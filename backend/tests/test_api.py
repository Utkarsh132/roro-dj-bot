from fastapi.testclient import TestClient

from app.main import app

from app.main import settings

settings.model_provider = "fallback"
client = TestClient(app)


def test_health() -> None:
    response = client.get("/health")
    assert response.status_code == 200
    assert response.json()["status"] == "ok"


def test_role_aware_chat_and_profile() -> None:
    response = client.post(
        "/api/v1/chat",
        json={
            "session_id": "test-session",
            "role": "producer",
            "message": "Help me make a 124 BPM house beat and mix it.",
        },
    )
    assert response.status_code == 200
    data = response.json()
    assert data["role"] == "producer"
    assert "house" in data["profile"]["genres"]
    assert data["profile"]["preferences"]["bpm"] == "124"
    assert data["provider"] == "fallback"


def test_invalid_audio_rejected() -> None:
    response = client.post(
        "/api/v1/audio/analyze",
        files={"file": ("notes.txt", b"not audio", "text/plain")},
    )
    assert response.status_code == 400


def test_studio_context_is_accepted_and_described() -> None:
    from app.schemas import StudioContext
    from app.services.chat import describe_studio

    response = client.post(
        "/api/v1/chat",
        json={
            "session_id": "studio-session",
            "role": "dj",
            "message": "How does my track sound?",
            "studio": {"filename": "demo.wav", "eq_db": {"60": 4.0}, "playing": True, "position_seconds": 12},
        },
    )
    assert response.status_code == 200
    text = describe_studio(StudioContext(filename="demo.wav", eq_db={"60": 4.0}))
    assert "demo.wav" in text and "60Hz +4.0" in text
    assert "no track is loaded" in describe_studio(None)


def test_capabilities_lists_supported_roles_and_features() -> None:
    response = client.get("/api/v1/capabilities")
    assert response.status_code == 200
    data = response.json()
    assert data["roles"] == ["dj", "singer", "producer", "musician", "general"]
    assert "adaptive_chat" in data["available"]
    assert "audio_generation" in data["planned"]


def test_session_can_be_fetched_and_deleted() -> None:
    session_id = "lifecycle-session"
    created = client.post(
        "/api/v1/chat",
        json={"session_id": session_id, "role": "dj", "message": "Suggest a warm-up set."},
    )
    assert created.status_code == 200

    fetched = client.get(f"/api/v1/sessions/{session_id}")
    assert fetched.status_code == 200
    session = fetched.json()
    assert session["profile"]["role"] == "dj"
    assert len(session["messages"]) == 2

    deleted = client.delete(f"/api/v1/sessions/{session_id}")
    assert deleted.status_code == 200
    assert deleted.json() == {"deleted": True}

    missing = client.get(f"/api/v1/sessions/{session_id}")
    assert missing.status_code == 404
    assert missing.json()["detail"] == "Session not found"


def test_delete_unknown_session_is_ownership_safe_not_found() -> None:
    response = client.delete("/api/v1/sessions/unknown-session")
    assert response.status_code == 404
    assert response.json() == {"detail": "Session not found", "code": "session_not_found"}
