"""Evidence storage/transport tests; model output and musical quality are separate."""
from pathlib import Path

import pytest
from alembic import command
from alembic.config import Config
from fastapi.testclient import TestClient
from pydantic import ValidationError
from sqlalchemy import inspect, text
from sqlalchemy.orm import sessionmaker

from app.db.base import Base
from app.db.session import build_engine
from app.repositories.session_repository import SessionRepository
from app.schemas import ChatResponse, CreativeProfile, CreativeRole, ResponseQuality
from app.services.exceptions import SessionConflictError, SessionPersistenceError
from app.theory_evidence_models import TheoryResult


@pytest.fixture
def repository(tmp_path):
    engine = build_engine(f"sqlite:///{tmp_path / 'evidence.db'}")
    Base.metadata.create_all(engine)
    yield SessionRepository(sessionmaker(engine, expire_on_commit=False))
    engine.dispose()


def evidence(status="success"):
    return TheoryResult(
        id="duration-1", operation="duration", inputs={"bars": "32", "bpm": "96", "meter": "4/4"},
        output={"seconds": "80", "quarter_note_equivalents": "128", "rounded": False},
        units={"seconds": "seconds", "quarter_note_equivalents": "quarter notes"},
        assumptions=["BPM counts quarter notes."], supported_scope="Quarter-note tempo with explicit meter.",
        status=status, display="32 bars in 4/4 at quarter-note BPM 96 = 128 quarter notes = 80 seconds.",
        clarification="Which BPM should I use?" if status == "clarification_needed" else None,
    )


@pytest.mark.parametrize("status", ["success", "unsupported", "clarification_needed"])
def test_evidence_survives_accepted_turn_and_runtime_restore(repository, status):
    runtime, version = repository.load_runtime("theory-storage", CreativeRole.MUSICIAN)
    result = evidence(status)
    reply = "The supported calculation is 80 seconds. Leave room for the transition."
    sources = [{"title": "Existing source", "marker": "[KB1]", "kind": "knowledge"}]
    repository.save_turn("theory-storage", runtime, "Calculate this arrangement", reply, version,
                         sources=sources, tool_evidence=[result])
    other = SessionRepository(repository.session_factory)
    snapshot = other.get_session_with_messages("theory-storage")
    assert snapshot["version"] == version + 1
    assert len(snapshot["messages"]) == 2
    assert snapshot["messages"][0]["tool_evidence"] == []
    assert snapshot["messages"][1]["content"] == reply
    assert snapshot["messages"][1]["tool_evidence"] == [result.model_dump(mode="json")]
    assert snapshot["messages"][1]["sources"][0]["marker"] == "[KB1]"
    loaded, loaded_version = other.load_runtime("theory-storage", CreativeRole.MUSICIAN)
    assert loaded_version == version + 1
    assert loaded.messages[-1]["tool_evidence"] == snapshot["messages"][1]["tool_evidence"]
    assert loaded.messages[-1]["sources"] == snapshot["messages"][1]["sources"]
    from app.services.chat import build_messages
    assert all(set(message) == {"role", "content"} for message in build_messages(loaded))


def test_evidence_validation_precedes_every_database_change(repository):
    runtime, version = repository.load_runtime("theory-invalid", CreativeRole.MUSICIAN)
    runtime.profile.preferences["bpm"] = "96"
    with pytest.raises(ValidationError):
        repository.save_turn("theory-invalid", runtime, "Question", "Reply", version,
                             tool_evidence=[{**evidence().model_dump(), "status": "invented"}])
    saved = repository.get_session_with_messages("theory-invalid")
    assert saved["messages"] == [] and saved["version"] == version
    assert saved["profile"]["preferences"] == {}


def test_version_conflict_cannot_duplicate_or_replace_evidence(repository):
    runtime, version = repository.load_runtime("theory-conflict", CreativeRole.MUSICIAN)
    repository.save_turn("theory-conflict", runtime, "Question", "Correct reply", version,
                         tool_evidence=[evidence()])
    saved = repository.get_session_with_messages("theory-conflict")
    with pytest.raises(SessionConflictError):
        repository.save_turn("theory-conflict", runtime, "Question", "Rejected reply", version,
                             tool_evidence=[evidence("unsupported")])
    assert repository.get_session_with_messages("theory-conflict") == saved


def test_evidence_and_profile_roll_back_when_assistant_insert_fails(repository):
    runtime, version = repository.load_runtime("theory-atomic", CreativeRole.MUSICIAN)
    runtime.profile.preferences["bpm"] = "96"
    engine = repository.session_factory.kw["bind"]
    with engine.begin() as connection:
        connection.execute(text("""
            CREATE TRIGGER reject_assistant BEFORE INSERT ON chat_messages
            WHEN NEW.role = 'assistant' BEGIN SELECT RAISE(ABORT, 'test insert failure'); END
        """))
    with pytest.raises(SessionPersistenceError):
        repository.save_turn("theory-atomic", runtime, "Question", "Reply", version,
                             tool_evidence=[evidence()])
    saved = repository.get_session_with_messages("theory-atomic")
    assert saved["messages"] == [] and saved["version"] == version
    assert saved["profile"]["preferences"] == {}


def test_missing_and_legacy_json_null_evidence_are_empty(repository):
    runtime, version = repository.load_runtime("theory-old", CreativeRole.MUSICIAN)
    repository.save_turn("theory-old", runtime, "Old question", "Old unchanged reply", version)
    engine = repository.session_factory.kw["bind"]
    with engine.begin() as connection:
        connection.execute(text("UPDATE chat_messages SET tool_evidence='null' WHERE session_id='theory-old'"))
    snapshot = repository.get_session_with_messages("theory-old")
    assert [m["tool_evidence"] for m in snapshot["messages"]] == [[], []]
    assert snapshot["messages"][-1]["content"] == "Old unchanged reply"
    loaded, _ = repository.load_runtime("theory-old", CreativeRole.MUSICIAN)
    assert loaded.messages[-1]["tool_evidence"] == []


def test_session_api_restores_evidence_with_the_accepted_answer():
    from app.main import app, get_repository
    repository = app.dependency_overrides[get_repository]()
    runtime, version = repository.load_runtime("theory-api-restore", CreativeRole.MUSICIAN)
    result = evidence()
    repository.save_turn("theory-api-restore", runtime, "Question", "80 seconds", version,
                         tool_evidence=[result.model_dump(mode="json")])
    response = TestClient(app).get("/api/v1/sessions/theory-api-restore")
    assert response.status_code == 200
    assert response.json()["messages"][-1]["tool_evidence"] == [result.model_dump(mode="json")]


def test_optional_chat_evidence_and_fallback_quality_are_backward_compatible():
    response = ChatResponse(session_id="old-response", reply="Old unchanged reply", role="musician",
                            profile=CreativeProfile(role="musician"), provider="application", suggested_actions=[])
    assert response.tool_evidence == []
    assert ResponseQuality(status="fallback", retry_count=1).model_dump()["status"] == "fallback"


@pytest.mark.parametrize("versioned", [True, False])
def test_additive_evidence_migration_preserves_legacy_sources_and_rows(tmp_path, versioned):
    engine = build_engine(f"sqlite:///{tmp_path / 'legacy-evidence.db'}")
    config = Config(str(Path(__file__).resolve().parents[1] / "alembic.ini"))
    config.attributes["configure_logger"] = False
    try:
        with engine.begin() as connection:
            config.attributes["connection"] = connection
            command.upgrade(config, "0002_message_sources")
            connection.execute(text("""
                INSERT INTO chat_sessions (id,role,profile,studio,version,created_at,updated_at)
                VALUES ('old','musician','{"role":"musician","genres":[],"goals":[],"preferences":{}}',
                        NULL,9,'2026-10-01','2026-10-01')
            """))
            connection.execute(text("""
                INSERT INTO chat_messages (id,session_id,role,content,sources,created_at)
                VALUES (42,'old','assistant','Historical text [KB1]','[{"title":"Old source","marker":"[KB1]"}]','2026-10-01')
            """))
            rootpage = connection.execute(text("SELECT rootpage FROM sqlite_master WHERE name='chat_messages'")).scalar_one()
            if not versioned:
                connection.execute(text("DROP TABLE alembic_version"))
            command.upgrade(config, "head")
            command.upgrade(config, "head")
        repo = SessionRepository(sessionmaker(engine, expire_on_commit=False))
        saved = repo.get_session_with_messages("old")
        assert saved["version"] == 9
        assert saved["messages"] == [{"role": "assistant", "content": "Historical text [KB1]",
                                      "sources": [{"title": "Old source", "marker": "[KB1]"}], "tool_evidence": []}]
        assert [c["name"] for c in inspect(engine).get_columns("chat_messages")].count("tool_evidence") == 1
        with engine.connect() as connection:
            assert connection.execute(text("SELECT rootpage FROM sqlite_master WHERE name='chat_messages'")).scalar_one() == rootpage
            assert connection.execute(text("SELECT id FROM chat_messages")).scalar_one() == 42
            assert connection.execute(text("SELECT created_at FROM chat_messages")).scalar_one() == "2026-10-01"
    finally:
        engine.dispose()
