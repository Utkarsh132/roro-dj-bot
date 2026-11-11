import pytest
from sqlalchemy.orm import sessionmaker
from app.db.base import Base
from app.db.session import build_engine
from datetime import timedelta
from app.main import app, get_current_auth, get_repository, settings
from app.db.models import AuthSessionModel, UserModel, utc_now
from app.repositories.session_repository import SessionRepository
from app.services.auth import AuthContext, DUMMY_HASH
from app.services.admission import AdmissionController


def seed_http_identity(repository, context):
    """Seed an isolated identity, without changing unscoped unit repositories."""
    with repository.session_factory() as db, db.begin():
        if db.get(UserModel, context.user_id) is None:
            db.add(UserModel(id=context.user_id, username=context.username, password_hash=DUMMY_HASH))
        if db.get(AuthSessionModel, context.token_hash) is None:
            db.add(AuthSessionModel(token_hash=context.token_hash, user_id=context.user_id,
                client=context.client, expires_at=context.expires_at, csrf_token=context.csrf_token))


@pytest.fixture
def authenticate_http_repository(isolated_api_storage):
    """Opt an existing provider-test repository into the HTTP identity scope."""
    def authenticate(repository):
        seed_http_identity(repository, isolated_api_storage.auth)
        repository.auth = isolated_api_storage.auth
        return repository
    return authenticate

@pytest.fixture(autouse=True)
def isolated_api_storage(tmp_path, monkeypatch):
    import app.services.chat_orchestrator as module
    from unittest.mock import AsyncMock
    engine = build_engine(f"sqlite:///{tmp_path / 'api.db'}")
    Base.metadata.create_all(engine)
    context = AuthContext("fixture-user", "fixture-account", "a" * 64, "native", utc_now() + timedelta(hours=1))
    repository = SessionRepository(sessionmaker(engine, expire_on_commit=False))
    seed_http_identity(repository, context)
    repository = repository.scoped(context)
    app.dependency_overrides[get_repository] = lambda: repository
    # Existing orchestration/renderer tests exercise authenticated repositories;
    # dedicated transport tests remove this override and use real credentials.
    app.dependency_overrides[get_current_auth] = lambda: context
    previous_admission = app.state.admission
    app.state.admission = AdmissionController(settings)
    monkeypatch.setattr(module, "knowledge_block", AsyncMock(return_value=("", [])))
    monkeypatch.setattr(module, "web_enabled", lambda: False)
    yield repository
    app.dependency_overrides.pop(get_repository, None)
    app.dependency_overrides.pop(get_current_auth, None)
    app.state.admission = previous_admission
    engine.dispose()
