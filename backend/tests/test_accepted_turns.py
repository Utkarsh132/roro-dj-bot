"""Accepted-turn idempotency is atomic and scoped to the existing session."""
import hashlib
import json
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import threading
from uuid import uuid4

from alembic import command
from alembic.config import Config
import pytest
from sqlalchemy import func, inspect, select, text
from sqlalchemy.orm import sessionmaker

from app.db.base import Base
from app.db.models import AcceptedChatTurnModel, ChatMessageModel, ChatSessionModel
from app.db.session import build_engine
from app.repositories.session_repository import SessionRepository
from app.schemas import ChatResponse, CreativeRole
from app.services.exceptions import SessionConflictError, SessionPersistenceError


@pytest.fixture
def repository(tmp_path):
    engine = build_engine(f"sqlite:///{tmp_path / 'accepted.db'}")
    Base.metadata.create_all(engine)
    yield SessionRepository(sessionmaker(engine, expire_on_commit=False))
    engine.dispose()


def response_for(runtime, session_id="accepted-session", reply="A factual answer [1].", sources=None, evidence=None):
    return ChatResponse(session_id=session_id, role=runtime.profile.role, profile=runtime.profile,
        reply=reply, provider="fixture", suggested_actions=[], sources=sources or [], tool_evidence=evidence or [],
        quality={"status": "accepted", "retry_count": 0, "rule_ids": [], "buffered": True},
        performance={"initial_generation_ms": 12.5}).model_dump(mode="json")


def save_args(repository, session_id="accepted-session", key=None):
    runtime, version = repository.load_runtime(session_id, CreativeRole.PRODUCER)
    sources = [{"title": "Official announcement", "url": "https://www.ableton.com/en/blog/example/", "marker": "[1]",
                "provider": "fixture", "page_status": "fetched", "page_excerpt": "Bounded publisher evidence.",
                "published_at": "2026-10-01", "retrieved_at": "2026-10-08T12:00:00Z"}]
    evidence = [{"id": "th1", "operation": "chord_tones", "inputs": {"symbol": "Bb minor"},
                 "output": {"notes": ["Bb", "Db", "F"]}, "units": {}, "assumptions": [],
                 "supported_scope": "Supported root-position triad", "tool_version": "rorodj-theory/1",
                 "status": "success", "display": "Bb minor: Bb, Db, F."}]
    response = response_for(runtime, session_id, sources=sources, evidence=evidence)
    return (session_id, runtime, "Public factual request", response["reply"], version), {
        "sources": response["sources"], "tool_evidence": response["tool_evidence"],
        "client_turn_id": key or str(uuid4()), "request_fingerprint": hashlib.sha256(b"same request payload").hexdigest(),
        "response_data": response}


def accepted_count(repository):
    with repository.session_factory() as db:
        return db.scalar(select(func.count()).select_from(AcceptedChatTurnModel))


def test_legacy_save_has_no_replay_record(repository):
    runtime, version = repository.load_runtime("legacy-session", CreativeRole.GENERAL)
    repository.save_turn("legacy-session", runtime, "hello", "hi", version)
    assert accepted_count(repository) == 0
    assert repository.get_accepted_turn("legacy-session", str(uuid4()), "0" * 64) is None
    assert len(repository.get_session_with_messages("legacy-session")["messages"]) == 2


def test_exact_accepted_response_and_evidence_restore(repository):
    args, kwargs = save_args(repository)
    repository.save_turn(*args, **kwargs)
    other = SessionRepository(repository.session_factory)
    result = other.get_accepted_turn(args[0], kwargs["client_turn_id"], kwargs["request_fingerprint"])
    assert result == kwargs["response_data"]
    assert result["quality"]["retry_count"] == 0 and result["performance"]["initial_generation_ms"] == 12.5
    saved = other.get_session_with_messages(args[0])
    assert saved["messages"][1]["sources"] == result["sources"]
    assert saved["messages"][1]["tool_evidence"] == result["tool_evidence"]
    runtime, _ = other.load_runtime(args[0], CreativeRole.PRODUCER)
    assert runtime.messages[1]["sources"] == result["sources"]
    result["sources"][0]["title"] = "mutated caller value"
    assert other.get_accepted_turn(args[0], kwargs["client_turn_id"], kwargs["request_fingerprint"])["sources"][0]["title"] == "Official announcement"
    assert saved["version"] == 1 and accepted_count(repository) == 1


def test_key_normalizes_uuid_and_fingerprint_case(repository):
    args, kwargs = save_args(repository)
    kwargs["client_turn_id"] = kwargs["client_turn_id"].upper()
    kwargs["request_fingerprint"] = kwargs["request_fingerprint"].upper()
    repository.save_turn(*args, **kwargs)
    assert repository.get_accepted_turn(args[0], kwargs["client_turn_id"].lower(), kwargs["request_fingerprint"].lower()) == kwargs["response_data"]


def test_changed_payload_key_reuse_conflicts_without_any_append(repository):
    args, kwargs = save_args(repository)
    repository.save_turn(*args, **kwargs)
    with pytest.raises(SessionConflictError, match="different request"):
        repository.get_accepted_turn(args[0], kwargs["client_turn_id"], "f" * 64)
    fresh_args, fresh_kwargs = save_args(repository, key=kwargs["client_turn_id"])
    fresh_kwargs["request_fingerprint"] = "f" * 64
    with pytest.raises(SessionConflictError, match="different request"):
        repository.save_turn(*fresh_args, **fresh_kwargs)
    assert len(repository.get_session_with_messages(args[0])["messages"]) == 2
    assert accepted_count(repository) == 1


def test_same_key_save_conflicts_and_returns_existing_on_read(repository):
    args, kwargs = save_args(repository)
    repository.save_turn(*args, **kwargs)
    with pytest.raises(SessionConflictError, match="already accepted"):
        repository.save_turn(*args, **kwargs)
    assert repository.get_accepted_turn(args[0], kwargs["client_turn_id"], kwargs["request_fingerprint"]) == kwargs["response_data"]
    assert repository.get_session_with_messages(args[0])["version"] == 1


def test_same_uuid_scoped_to_different_sessions(repository):
    key = str(uuid4())
    for session_id in ("first-session", "second-session"):
        args, kwargs = save_args(repository, session_id, key)
        repository.save_turn(*args, **kwargs)
        assert repository.get_accepted_turn(session_id, key, kwargs["request_fingerprint"])["session_id"] == session_id
    assert accepted_count(repository) == 2


def test_concurrent_same_key_accepts_exactly_once(repository):
    args, kwargs = save_args(repository)
    barrier = threading.Barrier(2)
    def submit():
        barrier.wait(timeout=2)
        try:
            repository.save_turn(*args, **kwargs)
            return "accepted"
        except SessionConflictError:
            return "conflict"
    with ThreadPoolExecutor(max_workers=2) as pool:
        results = [future.result(timeout=5) for future in [pool.submit(submit), pool.submit(submit)]]
    assert sorted(results) == ["accepted", "conflict"]
    snapshot = repository.get_session_with_messages(args[0])
    assert snapshot["version"] == 1 and len(snapshot["messages"]) == 2 and accepted_count(repository) == 1
    assert repository.get_accepted_turn(args[0], kwargs["client_turn_id"], kwargs["request_fingerprint"]) == kwargs["response_data"]


def test_version_conflict_creates_no_second_accepted_record(repository):
    args, kwargs = save_args(repository)
    repository.save_turn(*args, **kwargs)
    kwargs["client_turn_id"] = str(uuid4())
    with pytest.raises(SessionConflictError, match="Session changed"):
        repository.save_turn(*args, **kwargs)
    assert repository.get_accepted_turn(args[0], kwargs["client_turn_id"], kwargs["request_fingerprint"]) is None
    assert accepted_count(repository) == 1


def test_storage_failure_rolls_back_profile_messages_and_replay(repository):
    args, kwargs = save_args(repository)
    before = repository.get_session_with_messages(args[0])
    with repository.session_factory() as db, db.begin():
        db.execute(text("CREATE TRIGGER deny_accepted_fixture BEFORE INSERT ON accepted_chat_turns BEGIN SELECT RAISE(ABORT, 'fixture unavailable'); END"))
    with pytest.raises(SessionPersistenceError, match="storage unavailable"):
        repository.save_turn(*args, **kwargs)
    assert repository.get_session_with_messages(args[0]) == before
    assert accepted_count(repository) == 0
    assert repository.get_accepted_turn(args[0], kwargs["client_turn_id"], kwargs["request_fingerprint"]) is None


@pytest.mark.parametrize("missing", ["client_turn_id", "request_fingerprint", "response_data"])
def test_optional_save_fields_must_be_complete(repository, missing):
    args, kwargs = save_args(repository)
    kwargs.pop(missing)
    with pytest.raises(ValueError, match="requires"):
        repository.save_turn(*args, **kwargs)
    assert repository.get_session_with_messages(args[0])["messages"] == []
    assert accepted_count(repository) == 0


@pytest.mark.parametrize("field,value", [("session_id", "other-session"), ("reply", "Different reply"),
    ("sources", []), ("tool_evidence", [])])
def test_replay_metadata_cannot_diverge_from_saved_message(repository, field, value):
    args, kwargs = save_args(repository)
    kwargs["response_data"][field] = value
    with pytest.raises(ValueError, match="match the saved turn"):
        repository.save_turn(*args, **kwargs)
    assert repository.get_session_with_messages(args[0])["messages"] == []
    assert accepted_count(repository) == 0


def test_delete_session_cascades_messages_and_accepted_records(repository):
    args, kwargs = save_args(repository)
    repository.save_turn(*args, **kwargs)
    assert repository.delete_session(args[0])
    assert accepted_count(repository) == 0
    with repository.session_factory() as db:
        assert db.scalar(select(func.count()).select_from(ChatMessageModel)) == 0
    assert repository.get_accepted_turn(args[0], kwargs["client_turn_id"], kwargs["request_fingerprint"]) is None


@pytest.mark.parametrize("precreated", [False, True])
def test_additive_migration_preserves_legacy_and_supports_adoption(tmp_path, precreated):
    engine = build_engine(f"sqlite:///{tmp_path / 'migration.db'}")
    config = Config(str(Path(__file__).resolve().parents[1] / "alembic.ini"))
    config.attributes["configure_logger"] = False
    with engine.begin() as connection:
        config.attributes["connection"] = connection
        command.upgrade(config, "0003_message_tool_evidence")
    # Seed the historical schema through SQL; the current ORM also selects the
    # additive owner column, which intentionally does not exist at revision 0003.
    profile = {"role": "dj", "genres": [], "goals": [], "preferences": {}}
    with engine.begin() as connection:
        connection.execute(text("INSERT INTO chat_sessions (id,role,profile,studio,version,created_at,updated_at) VALUES (:id,'dj',:profile,NULL,1,'2026-10-08','2026-10-08')"),
                           {"id": "legacy-session", "profile": json.dumps(profile)})
        for role, content in [("user", "Legacy question"), ("assistant", "Legacy answer")]:
            connection.execute(text("INSERT INTO chat_messages (session_id,role,content,created_at,sources,tool_evidence) VALUES ('legacy-session',:role,:content,'2026-10-08','[]','[]')"),
                               {"role": role, "content": content})
    before = {"profile": profile, "studio": None, "version": 1, "messages": [
        {"role": role, "content": content, "sources": [], "tool_evidence": []}
        for role, content in [("user", "Legacy question"), ("assistant", "Legacy answer")]]}
    repository = SessionRepository(sessionmaker(engine, expire_on_commit=False))
    if precreated:
        AcceptedChatTurnModel.__table__.create(engine)
    with engine.begin() as connection:
        config.attributes["connection"] = connection
        command.upgrade(config, "head")
        command.upgrade(config, "head")
        assert connection.execute(text("SELECT version_num FROM alembic_version")).scalar_one() == "0008_durable_copilot_admission"
    assert repository.get_session_with_messages("legacy-session") == before
    assert accepted_count(repository) == 0
    assert inspect(engine).get_foreign_keys("accepted_chat_turns")[0]["options"]["ondelete"] == "CASCADE"
    assert {item["name"] for item in inspect(engine).get_unique_constraints("accepted_chat_turns")} == {"uq_accepted_chat_turn"}
    engine.dispose()
