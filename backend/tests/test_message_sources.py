from pathlib import Path
from concurrent.futures import ThreadPoolExecutor
import logging

import pytest
from alembic import command
from alembic.config import Config
from sqlalchemy import inspect, text
from sqlalchemy.orm import sessionmaker

from app.db.base import Base
from app.db.session import build_engine
from app.repositories.session_repository import SessionRepository
from app.schemas import CreativeRole, WebSource
from app.services.exceptions import SessionConflictError, SessionPersistenceError


@pytest.fixture
def repository(tmp_path):
    engine = build_engine(f"sqlite:///{tmp_path / 'citations.db'}")
    Base.metadata.create_all(engine)
    yield SessionRepository(sessionmaker(engine, expire_on_commit=False))
    engine.dispose()


def citations():
    return [
        WebSource(title="Roland TR-909", url="https://www.roland.com/global/promos/roland_tr-909/",
                  kind="knowledge", marker="[KB3]", publisher="Roland",
                  published_at="2026-10-01", publication_date_source="page metadata",
                  retrieved_at="2026-10-05T08:30:00Z", verification_status="verified",
                  source_excerpt="The TR-909 combines analog synthesis and sampled cymbals."),
        {"title": "Music news", "url": "https://example.com/music?topic=house&year=2026",
         "kind": "web", "marker": "[1]", "publisher": "Example Music",
         "published_at": "2026-10-04", "publication_date_source": "json-ld",
         "retrieved_at": "2026-10-05T08:31:00Z", "verification_status": "retrieved",
         "source_excerpt": "A recent house music release."},
        WebSource(title="Internal theory", kind="knowledge", marker="[KB8]"),
    ]


def test_sources_survive_reload_without_entering_provider_history(repository):
    runtime, version = repository.load_runtime("citation-session", CreativeRole.DJ)
    source_list = citations()
    expected = [WebSource.model_validate(source).model_dump(mode="json") for source in source_list]
    repository.save_turn("citation-session", runtime, "Explain the 909", "See [KB3] and [1].", version,
                         sources=source_list)

    # A new repository simulates reading the conversation after app reload.
    reloaded = SessionRepository(repository.session_factory)
    snapshot = reloaded.get_session_with_messages("citation-session")
    assert snapshot["messages"] == [
        {"role": "user", "content": "Explain the 909", "sources": [], "tool_evidence": []},
        {"role": "assistant", "content": "See [KB3] and [1].", "sources": expected, "tool_evidence": []},
    ]
    assert snapshot["messages"][1]["sources"][0]["source_excerpt"] == "The TR-909 combines analog synthesis and sampled cymbals."
    assert snapshot["messages"][1]["sources"][1]["publisher"] == "Example Music"
    loaded_runtime, loaded_version = reloaded.load_runtime("citation-session", CreativeRole.DJ)
    assert loaded_version == version + 1
    assert loaded_runtime.messages == [
        {"role": message["role"], "content": message["content"], "sources": message["sources"],
         "tool_evidence": []} for message in snapshot["messages"]
    ]
    from app.services.chat import build_messages
    assert all(set(message) == {"role", "content"} for message in build_messages(loaded_runtime))


def test_session_api_returns_stored_sources():
    from fastapi.testclient import TestClient
    from app.main import app, get_repository

    repository = app.dependency_overrides[get_repository]()
    runtime, version = repository.load_runtime("api-citations", CreativeRole.DJ)
    source_list = citations()
    repository.save_turn("api-citations", runtime, "Explain the 909", "See [KB3].", version,
                         sources=source_list)
    response = TestClient(app).get("/api/v1/sessions/api-citations")
    assert response.status_code == 200
    assert response.json()["messages"][0]["sources"] == []
    assert response.json()["messages"][1]["sources"] == [
        WebSource.model_validate(source).model_dump(mode="json") for source in source_list
    ]


def test_save_turn_without_sources_remains_compatible(repository):
    runtime, version = repository.load_runtime("legacy-session", CreativeRole.DJ)
    repository.save_turn("legacy-session", runtime, "hello", "hi", version)
    assert [message["sources"] for message in repository.get_session_with_messages("legacy-session")["messages"]] == [[], []]


def test_legacy_json_null_sources_are_returned_as_empty(repository):
    repository.get_or_create_session("null-source-session", CreativeRole.DJ)
    repository.add_message("null-source-session", "assistant", "Old reply")
    engine = repository.session_factory.kw["bind"]
    with engine.begin() as connection:
        connection.execute(text("UPDATE chat_messages SET sources='null' WHERE session_id='null-source-session'"))
    assert repository.get_session_with_messages("null-source-session")["messages"][0]["sources"] == []


def test_citation_turn_rollback_on_storage_failure(repository):
    runtime, version = repository.load_runtime("atomic-session", CreativeRole.DJ)
    runtime.profile.preferences["bpm"] = "124"
    engine = repository.session_factory.kw["bind"]
    with engine.begin() as connection:
        connection.execute(text("""
            CREATE TRIGGER reject_assistant BEFORE INSERT ON chat_messages
            WHEN NEW.role = 'assistant' BEGIN SELECT RAISE(ABORT, 'test insert failure'); END
        """))

    with pytest.raises(SessionPersistenceError):
        repository.save_turn("atomic-session", runtime, "hello", "hi [KB3]", version, sources=citations())
    snapshot = repository.get_session_with_messages("atomic-session")
    assert snapshot["messages"] == []
    assert snapshot["version"] == version
    assert snapshot["profile"]["preferences"] == {}


def test_stale_turn_cannot_change_saved_sources(repository):
    runtime, version = repository.load_runtime("conflict-session", CreativeRole.DJ)
    repository.save_turn("conflict-session", runtime, "hello", "hi [KB3]", version, sources=citations())
    saved = repository.get_session_with_messages("conflict-session")
    with pytest.raises(SessionConflictError):
        repository.save_turn("conflict-session", runtime, "another hello", "different reply", version, sources=[])
    assert repository.get_session_with_messages("conflict-session") == saved


def migrate(engine, target="head"):
    config = Config(str(Path(__file__).resolve().parents[1] / "alembic.ini"))
    with engine.begin() as connection:
        config.attributes["connection"] = connection
        command.upgrade(config, target)


@pytest.mark.parametrize("versioned", [False, True])
def test_migration_preserves_legacy_rows_without_recreating_tables(tmp_path, monkeypatch, versioned):
    import app.db.session as module
    engine = build_engine(f"sqlite:///{tmp_path / 'legacy.db'}")
    monkeypatch.setattr(module, "engine", engine)
    try:
        migrate(engine, "0001_initial_sessions")
        with engine.begin() as connection:
            connection.execute(text("""
                INSERT INTO chat_sessions (id, role, profile, studio, version, created_at, updated_at)
                VALUES ('legacy', 'dj', '{"role":"dj","genres":[],"goals":[],"preferences":{}}',
                        NULL, 7, '2026-10-01 12:00:00', '2026-10-01 13:00:00')
            """))
            connection.execute(text("""
                INSERT INTO chat_messages (id, session_id, role, content, created_at)
                VALUES (42, 'legacy', 'assistant', 'Existing reply [KB1]', '2026-10-01 13:00:00')
            """))
            rootpage = connection.execute(text("SELECT rootpage FROM sqlite_master WHERE name='chat_messages'")).scalar_one()
            if not versioned:
                connection.execute(text("DROP TABLE alembic_version"))

        module.init_db()
        repository = SessionRepository(sessionmaker(engine, expire_on_commit=False))
        snapshot = repository.get_session_with_messages("legacy")
        assert snapshot["version"] == 7
        assert snapshot["messages"] == [{"role": "assistant", "content": "Existing reply [KB1]", "sources": [], "tool_evidence": []}]
        with engine.connect() as connection:
            assert connection.execute(text("SELECT id FROM chat_messages")).scalar_one() == 42
            assert connection.execute(text("SELECT created_at FROM chat_messages")).scalar_one() == "2026-10-01 13:00:00"
            assert connection.execute(text("SELECT rootpage FROM sqlite_master WHERE name='chat_messages'")).scalar_one() == rootpage
            assert connection.execute(text("SELECT version_num FROM alembic_version")).scalar_one() == "0008_durable_copilot_admission"
    finally:
        engine.dispose()


def test_migration_adopts_current_unversioned_model_schema(tmp_path):
    engine = build_engine(f"sqlite:///{tmp_path / 'model-schema.db'}")
    try:
        Base.metadata.create_all(engine)
        migrate(engine)
        migrate(engine)
        assert [column["name"] for column in inspect(engine).get_columns("chat_messages")].count("sources") == 1
    finally:
        engine.dispose()


@pytest.mark.parametrize("memory", [False, True])
def test_startup_migrates_new_database_even_without_auto_migrate(tmp_path, monkeypatch, memory):
    import app.db.session as module
    engine = build_engine("sqlite:///:memory:" if memory else f"sqlite:///{tmp_path / 'startup.db'}")
    monkeypatch.setattr(module, "engine", engine)
    try:
        module.init_db()
        module.init_db()
        assert "sources" in {column["name"] for column in inspect(engine).get_columns("chat_messages")}
        with engine.connect() as connection:
            assert connection.execute(text("SELECT version_num FROM alembic_version")).scalar_one() == "0008_durable_copilot_admission"
    finally:
        engine.dispose()


def test_concurrent_sqlite_startup_runs_migrations_once(tmp_path, monkeypatch):
    import app.db.session as module
    engine = build_engine(f"sqlite:///{tmp_path / 'concurrent.db'}")
    monkeypatch.setattr(module, "engine", engine)
    try:
        with ThreadPoolExecutor(max_workers=3) as workers:
            list(workers.map(lambda _: module.init_db(), range(3)))
        assert "sources" in {column["name"] for column in inspect(engine).get_columns("chat_messages")}
        with engine.connect() as connection:
            assert connection.execute(text("SELECT version_num FROM alembic_version")).scalars().all() == ["0008_durable_copilot_admission"]
    finally:
        engine.dispose()


def test_startup_preserves_application_logging(tmp_path, monkeypatch):
    import app.db.session as module
    engine = build_engine(f"sqlite:///{tmp_path / 'startup-logging.db'}")
    monkeypatch.setattr(module, "engine", engine)
    app_logger = logging.getLogger("app")
    monkeypatch.setattr(app_logger, "disabled", False)
    root_logger = logging.getLogger()
    handlers, level = list(root_logger.handlers), root_logger.level
    try:
        module.init_db()
        assert root_logger.handlers == handlers
        assert root_logger.level == level
        assert not app_logger.disabled
    finally:
        engine.dispose()
