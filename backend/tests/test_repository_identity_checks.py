"""Identity checks remain fresh per operation without duplicate bridge calls."""
from dataclasses import replace
from uuid import uuid4

import pytest

from app.db.models import AuthSessionModel, ChatSessionModel, UserModel, utc_now
from app.schemas import CreativeRole
from app.services.auth import AuthService, DUMMY_HASH
from app.services.exceptions import AuthenticationError, SessionNotFoundError


@pytest.mark.parametrize("operation", ["authorize", "replay", "find"])
@pytest.mark.parametrize("state", ["owned", "missing", "foreign", "revoked"])
def test_one_fresh_identity_check_per_repository_read(isolated_api_storage, monkeypatch, operation, state):
    repository = isolated_api_storage
    sid = "identity-check-synthetic"
    if state != "missing":
        repository.get_or_create_session(sid, CreativeRole.DJ)
    verification, validation = [], []
    context = replace(repository.auth, client="website", website_subject="synthetic-website-subject",
        website_session_id="synthetic-website-session", website_validate=lambda *args: verification.append(args))
    with repository.session_factory() as db, db.begin():
        credential = db.get(AuthSessionModel, context.token_hash)
        credential.client = "website"
        credential.website_subject = context.website_subject
        credential.website_session_id = context.website_session_id
        if state == "revoked":
            credential.revoked_at = utc_now()
        if state == "foreign":
            db.add(UserModel(id="synthetic-foreign-owner", username="synthetic-foreign-owner", password_hash=DUMMY_HASH))
            db.flush()
            db.get(ChatSessionModel, sid).owner_id = "synthetic-foreign-owner"
    repository = repository.scoped(context)
    original = AuthService.validate_in_transaction

    def observe(db, auth):
        validation.append(auth)
        return original(db, auth)

    monkeypatch.setattr(AuthService, "validate_in_transaction", staticmethod(observe))
    key = str(uuid4())
    operations = {"authorize": lambda: repository.authorize_session(sid, allow_new=True),
        "replay": lambda: repository.get_accepted_turn(sid, key, "a" * 64),
        "find": lambda: repository.find_accepted_turn(sid, key)}
    if state in {"foreign", "revoked"}:
        with pytest.raises(SessionNotFoundError if state == "foreign" else AuthenticationError):
            operations[operation]()
        assert len(validation) == 1
        assert len(verification) == (1 if state == "foreign" else 0)
    else:
        assert operations[operation]() is None
        assert len(validation) == len(verification) == 1
        # A later repository operation must still consult the authority again.
        assert operations[operation]() is None
        assert len(validation) == len(verification) == 2
