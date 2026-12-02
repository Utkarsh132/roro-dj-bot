import logging
import copy
import re
from contextlib import nullcontext
from datetime import datetime
from uuid import UUID
from collections.abc import Sequence
from sqlalchemy import delete, func, select, update
from sqlalchemy.exc import IntegrityError, SQLAlchemyError
from app.db.models import AcceptedChatTurnModel, AudioAnalysisModel, ChatMessageModel, ChatSessionModel, utc_now
from app.schemas import AudioEvidence, ChatResponse, ComponentContribution, CreativeProfile, CreativeRole, WebSource
from app.services.exceptions import AudioAnalysisNotFoundError, AudioAnalysisUnavailableError, SessionConflictError, SessionPersistenceError, SessionNotFoundError
from app.services.auth import AuthService, aware
from app.services.memory import Session
from app.theory_evidence_models import TheoryResult

logger = logging.getLogger(__name__)

class SessionRepository:
    """Each operation owns its connection; no DB session crosses an await."""
    def __init__(self, session_factory, auth=None):
        self.session_factory = session_factory
        # An unscoped instance is for local administrative/unit-test work only.
        # HTTP routes always use scoped(); there is no anonymous API mode.
        self.auth = auth

    def scoped(self, auth):
        return SessionRepository(self.session_factory, auth)

    def _guard(self, db, row):
        if self.auth is not None:
            AuthService.validate_in_transaction(db, self.auth)
        return self._require_owner(row)

    def _require_owner(self, row):
        """Check ownership after this operation's fresh identity validation.

        Callers must not reuse validation across repository operations or skip
        the final save fence. This only avoids verifying twice in one read.
        """
        if self.auth is not None and (row is None or row.owner_id != self.auth.user_id):
            raise SessionNotFoundError("Session not found")
        return row

    def authorize_session(self, session_id, *, allow_new=False, expected_version=None):
        if expected_version is not None and (type(expected_version) is not int or expected_version < 0):
            raise ValueError('Expected session version must be a nonnegative integer')
        def check(db):
            if self.auth is not None:
                AuthService.validate_in_transaction(db, self.auth)
            row = db.get(ChatSessionModel, session_id)
            if row is None and allow_new and expected_version is None:
                return
            self._require_owner(row)
            if row is None:
                raise SessionNotFoundError("Session not found")
            if expected_version is not None and row.version != expected_version:
                raise SessionConflictError('Session changed before another generation')
        self._execute(check)

    def authorize_identity(self):
        if self.auth is None:
            raise ValueError("An authenticated scope is required")
        return self._execute(lambda db: AuthService.validate_in_transaction(db, self.auth))

    def _owned_analysis(self, db, analysis_id, *, available=True):
        if self.auth is None:
            raise ValueError("Audio evidence requires an authenticated scope")
        AuthService.validate_in_transaction(db, self.auth)
        try:
            key = str(UUID(str(analysis_id)))
        except (ValueError, TypeError, AttributeError):
            raise AudioAnalysisNotFoundError("Audio analysis not found") from None
        row = db.scalar(select(AudioAnalysisModel).where(
            AudioAnalysisModel.id == key, AudioAnalysisModel.owner_id == self.auth.user_id))
        if row is None:
            raise AudioAnalysisNotFoundError("Audio analysis not found")
        if available and (row.revoked_at is not None or aware(row.expires_at) <= utc_now()):
            raise AudioAnalysisUnavailableError("Audio analysis unavailable. Analyze again.")
        return row

    def store_audio_analysis(self, result, asset_sha256):
        from app.services.owned_audio import create_evidence
        def store(db):
            if self.auth is None:
                raise ValueError("Audio evidence requires an authenticated scope")
            if db.bind.dialect.name == "sqlite":
                db.connection().exec_driver_sql("BEGIN IMMEDIATE")
            AuthService.validate_in_transaction(db, self.auth)
            evidence = create_evidence(result, asset_sha256)
            db.add(AudioAnalysisModel(id=evidence.analysis_id, owner_id=self.auth.user_id,
                asset_sha256=evidence.asset_sha256, analysis_version=evidence.analysis_version,
                response_data=evidence.model_dump(mode="json"),
                created_at=datetime.fromisoformat(evidence.created_at),
                expires_at=datetime.fromisoformat(evidence.expires_at)))
            return evidence.model_dump(mode="json")
        return self._execute(store)

    def resolve_audio_analysis(self, analysis_id):
        from app.services.owned_audio import evidence_from_analysis
        return self._execute(lambda db: evidence_from_analysis(
            self._owned_analysis(db, analysis_id)).model_dump(mode="json"))

    def revoke_audio_analysis(self, analysis_id):
        def revoke(db):
            if db.bind.dialect.name == "sqlite":
                db.connection().exec_driver_sql("BEGIN IMMEDIATE")
            row = self._owned_analysis(db, analysis_id, available=False)
            if row.revoked_at is None:
                row.revoked_at = utc_now()
        self._execute(revoke)

    @staticmethod
    def _message_snapshot(message):
        snapshot = {"role": message.role, "content": message.content, "sources": message.sources or [],
                    "tool_evidence": message.tool_evidence or []}
        # Preserve the legacy shape while restoring every new nonempty snapshot.
        if message.audio_evidence:
            snapshot["audio_evidence"] = message.audio_evidence
        if message.components:
            snapshot["components"] = message.components
        return snapshot

    def _execute(self, operation):
        try:
            with self.session_factory() as db, db.begin():
                return operation(db)
        except SQLAlchemyError as exc:
            logger.error("database.failure", extra={"error_type": type(exc).__name__})
            raise SessionPersistenceError("Session storage unavailable") from exc

    def get_session_with_messages(self, session_id: str):
        def load(db):
            row = db.get(ChatSessionModel, session_id)
            if self.auth is not None:
                self._guard(db, row)
            if row is None:
                return None
            messages = db.scalars(select(ChatMessageModel).where(ChatMessageModel.session_id == session_id).order_by(ChatMessageModel.id)).all()
            return {"profile": row.profile, "studio": row.studio, "version": row.version,
                    "messages": [self._message_snapshot(m) for m in messages]}
        return self._execute(load)

    def get_or_create_session(self, session_id: str, role: CreativeRole):
        def create(db):
            if self.auth is not None and db.bind.dialect.name == "sqlite":
                db.connection().exec_driver_sql("BEGIN IMMEDIATE")
            row = db.get(ChatSessionModel, session_id)
            if row is None:
                if self.auth is not None:
                    AuthService.validate_in_transaction(db, self.auth)
                db.add(ChatSessionModel(id=session_id, owner_id=self.auth.user_id if self.auth else None,
                    role=role.value, profile=CreativeProfile(role=role).model_dump(mode="json")))
            else:
                self._guard(db, row)
        self._execute(create)
        return self.get_session_with_messages(session_id)

    def load_runtime(self, session_id: str, role: CreativeRole):
        def load(db):
            # Serialize creation/ownership checks on SQLite, including colliding
            # client IDs, rather than leaking an integrity/storage error.
            if self.auth is not None and db.bind.dialect.name == "sqlite":
                db.connection().exec_driver_sql("BEGIN IMMEDIATE")
            row = db.get(ChatSessionModel, session_id)
            if row is None:
                if self.auth is not None:
                    AuthService.validate_in_transaction(db, self.auth)
                row = ChatSessionModel(id=session_id, owner_id=self.auth.user_id if self.auth else None, role=role.value,
                    profile=CreativeProfile(role=role).model_dump(mode="json"))
                db.add(row)
                db.flush()
            else:
                self._guard(db, row)
            # Fetch only recent context, rather than loading an entire lifetime
            # conversation and then discarding almost all of it.
            messages = db.scalars(select(ChatMessageModel).where(
                ChatMessageModel.session_id == session_id).order_by(ChatMessageModel.id.desc()).limit(20)).all()
            return {"profile": row.profile, "version": row.version,
                    "messages": [self._message_snapshot(m) for m in reversed(messages)]}
        snapshot = self._execute(load)
        profile = CreativeProfile.model_validate(snapshot["profile"])
        profile.role = role
        return Session(profile=profile, messages=snapshot["messages"][-20:]), snapshot["version"]

    @staticmethod
    def _turn_key(client_turn_id: str, request_fingerprint: str) -> tuple[str, str]:
        key = str(UUID(str(client_turn_id)))
        if not isinstance(request_fingerprint, str) or not re.fullmatch(r"[a-fA-F0-9]{64}", request_fingerprint):
            raise ValueError("Accepted turn requires a SHA256 request fingerprint")
        return key, request_fingerprint.casefold()

    def get_accepted_turn(self, session_id: str, client_turn_id: str, request_fingerprint: str) -> dict | None:
        """Read the exact accepted response; changed payload reuse is a conflict."""
        key, fingerprint = self._turn_key(client_turn_id, request_fingerprint)
        def load(db):
            if self.auth is not None:
                AuthService.validate_in_transaction(db, self.auth)
                session = db.get(ChatSessionModel, session_id)
                if session is None:
                    return None
                self._require_owner(session)
            row = db.scalar(select(AcceptedChatTurnModel).where(
                AcceptedChatTurnModel.session_id == session_id, AcceptedChatTurnModel.client_turn_id == key))
            if row is None:
                return None
            if row.request_fingerprint != fingerprint:
                raise SessionConflictError("This turn ID was already used for a different request")
            return copy.deepcopy(row.response_data)
        return self._execute(load)

    def find_accepted_turn(self, session_id: str, client_turn_id: str) -> dict | None:
        """Owned completion truth for a late instruction after registry expiry.

        This cannot mutate/replay a changed request: it only tells the already
        authenticated owner that this immutable turn was accepted earlier.
        """
        key = str(UUID(str(client_turn_id)))
        def load(db):
            if self.auth is not None:
                AuthService.validate_in_transaction(db, self.auth)
                row = db.get(ChatSessionModel, session_id)
                if row is None:
                    return None
                self._require_owner(row)
            row = db.scalar(select(AcceptedChatTurnModel).where(
                AcceptedChatTurnModel.session_id == session_id, AcceptedChatTurnModel.client_turn_id == key))
            return copy.deepcopy(row.response_data) if row else None
        return self._execute(load)

    def speech_message_index(self, session_id: str) -> list[dict]:
        """Optional speech metadata without changing legacy history snapshots."""
        import hashlib
        def load(db):
            self._guard(db, db.get(ChatSessionModel, session_id))
            messages = db.scalars(select(ChatMessageModel).where(
                ChatMessageModel.session_id == session_id).order_by(ChatMessageModel.id)).all()
            return [{"index": index, "message_id": message.id,
                     "content_sha256": hashlib.sha256(message.content.encode()).hexdigest()}
                    for index, message in enumerate(messages) if message.role == "assistant"]
        return self._execute(load)

    def speech_document(self, session_id: str, *, message_id=None, client_turn_id=None) -> dict:
        """Load one committed, owned assistant answer; never browser-provided text.

        New answers use their immutable accepted-turn receipt. Historical replay
        uses a stored assistant row, with its owner's current session authority.
        Neither operation appends a conversation record or acquires model usage.
        """
        import hashlib
        if (message_id is None) == (client_turn_id is None):
            raise ValueError("Choose one saved answer identifier")
        key = str(UUID(str(client_turn_id))) if client_turn_id is not None else None
        def load(db):
            session = db.get(ChatSessionModel, session_id)
            self._guard(db, session)
            if session is None:
                raise SessionNotFoundError("Session not found")
            if key is not None:
                turn = db.scalar(select(AcceptedChatTurnModel).where(
                    AcceptedChatTurnModel.session_id == session_id,
                    AcceptedChatTurnModel.client_turn_id == key))
                if turn is None or not isinstance(turn.response_data, dict):
                    raise SessionNotFoundError("Saved answer not found")
                content = turn.response_data.get("reply")
                sources = turn.response_data.get("sources", [])
                identity = "turn:" + key
            else:
                message = db.scalar(select(ChatMessageModel).where(
                    ChatMessageModel.id == message_id, ChatMessageModel.session_id == session_id,
                    ChatMessageModel.role == "assistant"))
                if message is None:
                    raise SessionNotFoundError("Saved answer not found")
                content, sources = message.content, message.sources or []
                identity = "message:" + str(message.id)
            if not isinstance(content, str) or not content.strip():
                raise SessionNotFoundError("Saved answer not found")
            return {"text": content, "sources": copy.deepcopy(sources), "identity": identity,
                    "content_sha256": hashlib.sha256(content.encode()).hexdigest(),
                    "session_version": session.version}
        return self._execute(load)

    def save_turn(self, session_id: str, runtime: Session, user: str, reply: str, version: int,
                  sources: Sequence[WebSource | dict] | None = None, *,
                  tool_evidence: Sequence[TheoryResult | dict] | None = None,
                  audio_evidence: Sequence[AudioEvidence | dict] | None = None,
                  components: Sequence[ComponentContribution | dict] | None = None,
                  client_turn_id: str | None = None, request_fingerprint: str | None = None,
                  response_data: dict | None = None, acceptance_guard=None) -> None:
        saved_sources = [WebSource.model_validate(source).model_dump(mode="json") for source in sources or []]
        saved_evidence = [TheoryResult.model_validate(result).model_dump(mode="json") for result in tool_evidence or []]
        saved_audio = [AudioEvidence.model_validate(result).model_dump(mode="json") for result in audio_evidence or []]
        saved_components = [ComponentContribution.model_validate(result).model_dump(mode="json") for result in components or []]
        key, fingerprint, accepted_response = None, None, None
        if any(value is not None for value in (client_turn_id, request_fingerprint, response_data)):
            if any(value is None for value in (client_turn_id, request_fingerprint, response_data)):
                raise ValueError("Accepted turn replay requires a turn ID, fingerprint and response")
            key, fingerprint = self._turn_key(client_turn_id, request_fingerprint)
            accepted_response = ChatResponse.model_validate(response_data).model_dump(mode="json")
            if (accepted_response["session_id"] != session_id or accepted_response["reply"] != reply
                    or accepted_response["profile"] != runtime.profile.model_dump(mode="json")
                    or accepted_response["sources"] != saved_sources
                    or accepted_response["tool_evidence"] != saved_evidence
                    or accepted_response["audio_evidence"] != saved_audio
                    or accepted_response["components"] != saved_components):
                raise ValueError("Accepted replay response must match the saved turn")
        def save(db):
            # Revocation and ownership are checked in the same transaction as
            # optimistic update, messages and replay. SQLite's write lock makes
            # concurrent logout/owner mapping linear at this acceptance point.
            if self.auth is not None:
                if db.bind.dialect.name == "sqlite":
                    db.connection().exec_driver_sql("BEGIN IMMEDIATE")
                self._guard(db, db.get(ChatSessionModel, session_id))
            # The exact owned snapshot must still be available at acceptance;
            # expiry, revocation or a forged/mutated client value cannot commit.
            for evidence in saved_audio:
                from app.services.owned_audio import evidence_from_analysis
                actual = evidence_from_analysis(self._owned_analysis(db, evidence["analysis_id"]))
                if actual.model_dump(mode="json") != evidence:
                    raise ValueError("Audio evidence must match the owned server analysis")
            if key is not None:
                existing = db.scalar(select(AcceptedChatTurnModel).where(
                    AcceptedChatTurnModel.session_id == session_id, AcceptedChatTurnModel.client_turn_id == key))
                if existing is not None:
                    if existing.request_fingerprint != fingerprint:
                        raise SessionConflictError("This turn ID was already used for a different request")
                    raise SessionConflictError("This turn was already accepted; restore its saved response")
            conditions = [ChatSessionModel.id == session_id, ChatSessionModel.version == version]
            if self.auth is not None:
                conditions.append(ChatSessionModel.owner_id == self.auth.user_id)
            result = db.execute(update(ChatSessionModel).where(*conditions).values(
                role=runtime.profile.role.value, profile=runtime.profile.model_dump(mode="json"),
                studio=runtime.studio.model_dump(mode="json") if runtime.studio else None,
                updated_at=utc_now(), version=version + 1))
            if result.rowcount != 1:
                raise SessionConflictError("Session changed; retry your message")
            db.add_all([ChatMessageModel(session_id=session_id, role="user", content=user),
                        ChatMessageModel(session_id=session_id, role="assistant", content=reply,
                                         sources=saved_sources, tool_evidence=saved_evidence,
                                         audio_evidence=saved_audio, components=saved_components)])
            if key is not None:
                db.add(AcceptedChatTurnModel(session_id=session_id, client_turn_id=key,
                    request_fingerprint=fingerprint, response_data=accepted_response))
                try:
                    db.flush()
                except IntegrityError as exc:
                    # The unique accepted key is the final concurrent guard.
                    # Keep any unrelated DB failure in the storage-error path.
                    reason = str(exc.orig)
                    if "uq_accepted_chat_turn" in reason or "accepted_chat_turns.session_id, accepted_chat_turns.client_turn_id" in reason:
                        raise SessionConflictError("This turn was accepted concurrently; restore its saved response") from None
                    raise
        # The logical-turn guard covers COMMIT as well as the SQL statements.
        # Steering and Stop take the same lock, establishing one acceptance
        # point even when this worker thread outlives coroutine cancellation.
        with acceptance_guard(accepted_response) if acceptance_guard else nullcontext():
            self._execute(save)

    def add_message(self, session_id: str, role: str, content: str):
        def add(db):
            if self.auth is not None and db.bind.dialect.name == "sqlite":
                db.connection().exec_driver_sql("BEGIN IMMEDIATE")
            row = db.get(ChatSessionModel, session_id)
            self._guard(db, row)
            if row is None:
                raise SessionPersistenceError("Session not found")
            row.updated_at = utc_now()
            row.version += 1
            db.add(ChatMessageModel(session_id=session_id, role=role, content=content))
        self._execute(add)

    def update_profile(self, session_id: str, profile: dict, studio: dict | None = None):
        def update_row(db):
            if self.auth is not None and db.bind.dialect.name == "sqlite":
                db.connection().exec_driver_sql("BEGIN IMMEDIATE")
            row = db.get(ChatSessionModel, session_id)
            self._guard(db, row)
            if row is None:
                raise SessionPersistenceError("Session not found")
            row.profile = profile
            row.role = str(profile["role"])
            row.studio = studio
            row.updated_at = utc_now()
            row.version += 1
        self._execute(update_row)

    def delete_session(self, session_id: str) -> bool:
        def remove(db):
            if self.auth is not None:
                if db.bind.dialect.name == "sqlite":
                    db.connection().exec_driver_sql("BEGIN IMMEDIATE")
                self._guard(db, db.get(ChatSessionModel, session_id))
            conditions = [ChatSessionModel.id == session_id]
            if self.auth is not None:
                conditions.append(ChatSessionModel.owner_id == self.auth.user_id)
            return db.execute(delete(ChatSessionModel).where(*conditions)).rowcount > 0
        return self._execute(remove)

    def list_sessions(self, limit=20, offset=0):
        if self.auth is None:
            raise ValueError("Conversation listing requires an authenticated scope")
        def load(db):
            AuthService.validate_in_transaction(db, self.auth)
            count = select(func.count(ChatMessageModel.id)).where(
                ChatMessageModel.session_id == ChatSessionModel.id).scalar_subquery()
            rows = db.execute(select(ChatSessionModel, count).where(
                ChatSessionModel.owner_id == self.auth.user_id).order_by(
                ChatSessionModel.updated_at.desc(), ChatSessionModel.id).limit(limit).offset(offset)).all()
            return [{"id": row.id, "role": row.role, "created_at": aware(row.created_at).isoformat(),
                     "updated_at": aware(row.updated_at).isoformat(), "message_count": messages} for row, messages in rows]
        return self._execute(load)
