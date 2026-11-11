import json
import os
from pathlib import Path
import sqlite3

from alembic import command
from alembic.config import Config
import pytest
from sqlalchemy import select

from app.db.models import ChatSessionModel, UserModel
from app.db.session import build_engine
from app.services.backup import consistent_backup, database_manifest, restore_drill
from app.services.auth import AuthService
from app.config import Settings
from app.schemas import CreativeRole
from scripts.private_beta_admin import map_legacy, revoke_all


def migrate(engine, revision):
    config = Config(str(Path(__file__).resolve().parents[1] / "alembic.ini"))
    config.attributes["configure_logger"] = False
    with engine.begin() as connection:
        connection.exec_driver_sql("BEGIN IMMEDIATE")
        config.attributes["connection"] = connection
        command.upgrade(config, revision)


def test_additive_identity_migration_and_isolated_restore_preserve_all_columns(tmp_path):
    path = tmp_path / "legacy.db"
    engine = build_engine(f"sqlite:///{path}")
    migrate(engine, "0004_accepted_chat_turns")
    with sqlite3.connect(path) as db:
        db.execute("INSERT INTO chat_sessions (id,role,profile,studio,version,created_at,updated_at) VALUES (?,?,?,?,?,?,?)",
            ("legacy", "singer", '{"role":"singer","guided_state":{"facts":["private fact"]}}', '{"x":1}', 7, "2026-10-07", "2026-10-08"))
        db.execute("INSERT INTO chat_messages (session_id,role,content,created_at,sources,tool_evidence) VALUES (?,?,?,?,?,?)",
            ("legacy", "assistant", "Private ordered content [1]", "2026-10-08", '[{"marker":"[1]"}]', '[{"status":"verified"}]'))
        db.execute("INSERT INTO accepted_chat_turns (session_id,client_turn_id,request_fingerprint,response_data,created_at) VALUES (?,?,?,?,?)",
            ("legacy", "turn", "f" * 64, '{"reply":"Private ordered content [1]"}', "2026-10-08"))
    before = database_manifest(path)
    backup = tmp_path / "protected" / "before.db"
    assert consistent_backup(path, backup) == before
    assert backup.stat().st_mode & 0o777 == 0o600
    assert backup.parent.stat().st_mode & 0o777 == 0o700
    migrate(engine, "head")
    old_columns = {name: item["columns"] for name, item in before.items() if name != "alembic_version"}
    assert database_manifest(path, columns=old_columns) == {name: before[name] for name in old_columns}
    with sqlite3.connect(path) as db:
        assert db.execute("SELECT owner_id FROM chat_sessions").fetchone() == (None,)
        assert db.execute("SELECT version_num FROM alembic_version").fetchone()[0] == "0008_durable_copilot_admission"
    restored = restore_drill(backup, tmp_path / "isolated-restore" / "restored.db")
    assert restored == {"verified": True, "tables": before}
    with pytest.raises(FileExistsError):
        consistent_backup(path, backup)
    engine.dispose()


def test_online_backup_captures_committed_wal(tmp_path):
    path = tmp_path / "wal.db"
    with sqlite3.connect(path) as db:
        db.execute("PRAGMA journal_mode=WAL")
        db.execute("CREATE TABLE evidence (id INTEGER PRIMARY KEY, value TEXT)")
        db.execute("INSERT INTO evidence VALUES (1, 'committed private data')")
        db.commit()
        before = database_manifest(path)
        assert consistent_backup(path, tmp_path / "backup" / "wal.db") == before


def test_auth_ownership_and_accepted_turn_restore(isolated_api_storage, tmp_path):
    repository = isolated_api_storage
    factory = repository.session_factory
    service = AuthService(factory, Settings())
    user_id = service.create_user("recovery-account", "unique-test-password-123")
    context, _ = service.login("recovery-account", "unique-test-password-123", "native")
    repository.scoped(context).get_or_create_session("owned-recovery", CreativeRole.SINGER)
    source = Path(factory.kw["bind"].url.database)
    backup = tmp_path / "protected" / "auth.db"
    expected = consistent_backup(source, backup)
    assert expected["users"]["count"] == 2
    assert expected["auth_sessions"]["count"] == 2
    assert restore_drill(backup, tmp_path / "isolated" / "restored.db")["tables"] == expected


def test_reviewed_mapping_is_atomic_and_does_not_rewrite_history(isolated_api_storage):
    factory = isolated_api_storage.session_factory
    user_id = isolated_api_storage.auth.user_id
    with factory() as db, db.begin():
        db.add_all([ChatSessionModel(id="legacy-a", role="singer", profile={"private": "a"}, version=3),
                    ChatSessionModel(id="legacy-b", role="producer", profile={"private": "b"}, version=4)])
    with pytest.raises(ValueError, match="version changed"):
        map_legacy(factory, user_id, [{"session_id": "legacy-a", "expected_version": 3},
                                     {"session_id": "legacy-b", "expected_version": 99}])
    with factory() as db:
        assert db.get(ChatSessionModel, "legacy-a").owner_id is None
    map_legacy(factory, user_id, [{"session_id": "legacy-a", "expected_version": 3}])
    with factory() as db:
        row = db.get(ChatSessionModel, "legacy-a")
        assert (row.owner_id, row.version, row.profile) == (user_id, 3, {"private": "a"})
        assert db.get(ChatSessionModel, "legacy-b").owner_id is None
    with pytest.raises(ValueError, match="already owned"):
        map_legacy(factory, user_id, [{"session_id": "legacy-a", "expected_version": 3}])


def test_recovery_revokes_every_client_and_retains_identity(isolated_api_storage):
    service = AuthService(isolated_api_storage.session_factory, Settings())
    user_id = service.create_user("reset-account", "original-password-123")
    _, web = service.login("reset-account", "original-password-123", "web")
    _, native = service.login("reset-account", "original-password-123", "native")
    revoke_all(service.factory, user_id, new_password="new-unique-password-123")
    from app.services.exceptions import AuthenticationError
    for token in (web, native):
        with pytest.raises(AuthenticationError):
            service.authenticate(token)
    with pytest.raises(AuthenticationError):
        service.login("reset-account", "original-password-123", "native")
    context, _ = service.login("reset-account", "new-unique-password-123", "native")
    assert context.user_id == user_id


@pytest.mark.parametrize("changes", [{"cors_origins": "*"}, {"cors_origins": "https://example.com/path"},
    {"env": "staging", "auth_cookie_secure": False}, {"global_max_inflight": 0}, {"audio_max_duration_seconds": 0}])
def test_reject_unsafe_or_unbounded_configuration(changes):
    with pytest.raises(ValueError):
        Settings(_env_file=None, **changes)
