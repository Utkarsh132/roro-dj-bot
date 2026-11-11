from datetime import datetime, timezone
from sqlalchemy import JSON, Boolean, DateTime, Float, ForeignKey, Index, Integer, String, Text, UniqueConstraint, text
from sqlalchemy.orm import Mapped, mapped_column
from app.db.base import Base

def utc_now() -> datetime:
    return datetime.now(timezone.utc)

class ChatSessionModel(Base):
    __tablename__ = "chat_sessions"
    id: Mapped[str] = mapped_column(String(100), primary_key=True)
    owner_id: Mapped[str | None] = mapped_column(ForeignKey("users.id"), nullable=True, index=True)
    role: Mapped[str] = mapped_column(String(32))
    profile: Mapped[dict] = mapped_column(JSON)
    studio: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    version: Mapped[int] = mapped_column(Integer, default=0)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now)

class ChatMessageModel(Base):
    __tablename__ = "chat_messages"
    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    session_id: Mapped[str] = mapped_column(ForeignKey("chat_sessions.id", ondelete="CASCADE"), index=True)
    role: Mapped[str] = mapped_column(String(32))
    content: Mapped[str] = mapped_column(Text)
    sources: Mapped[list[dict]] = mapped_column(JSON, default=list, server_default=text("'[]'"))
    tool_evidence: Mapped[list[dict]] = mapped_column(JSON, default=list, server_default=text("'[]'"))
    audio_evidence: Mapped[list[dict]] = mapped_column(JSON, default=list, server_default=text("'[]'"))
    components: Mapped[list[dict]] = mapped_column(JSON, default=list, server_default=text("'[]'"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now)


class AcceptedChatTurnModel(Base):
    """Replay one accepted result without another generation or message append.

    Keys are scoped to the conversation. Authorization always resolves through
    that conversation's owner, including replay and final persistence.
    """
    __tablename__ = "accepted_chat_turns"
    __table_args__ = (UniqueConstraint("session_id", "client_turn_id", name="uq_accepted_chat_turn"),)
    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    session_id: Mapped[str] = mapped_column(ForeignKey("chat_sessions.id", ondelete="CASCADE"), index=True)
    client_turn_id: Mapped[str] = mapped_column(String(36))
    request_fingerprint: Mapped[str] = mapped_column(String(64))
    response_data: Mapped[dict] = mapped_column(JSON)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now)


class UserModel(Base):
    __tablename__ = "users"
    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    username: Mapped[str] = mapped_column(String(100), unique=True)
    password_hash: Mapped[str] = mapped_column(String(512))
    disabled: Mapped[bool] = mapped_column(Boolean, default=False, server_default=text("0"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now)


class AuthSessionModel(Base):
    __tablename__ = "auth_sessions"
    token_hash: Mapped[str] = mapped_column(String(64), primary_key=True)
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    client: Mapped[str] = mapped_column(String(8))
    csrf_token: Mapped[str | None] = mapped_column(String(64), nullable=True)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), index=True)
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now)
    website_subject: Mapped[str | None] = mapped_column(String(100), nullable=True)
    website_session_id: Mapped[str | None] = mapped_column(String(100), nullable=True)


class WebsiteIdentityModel(Base):
    """An explicit mapping of immutable website IDs; names/emails never link accounts."""
    __tablename__ = "website_identities"
    subject: Mapped[str] = mapped_column(String(100), primary_key=True)
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id"), unique=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now)


class AudioAnalysisModel(Base):
    """Owned numeric evidence only; decoded/uploaded audio is not retained."""
    __tablename__ = "audio_analyses"
    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    owner_id: Mapped[str] = mapped_column(ForeignKey("users.id"), index=True)
    asset_sha256: Mapped[str] = mapped_column(String(64))
    analysis_version: Mapped[str] = mapped_column(String(64))
    response_data: Mapped[dict] = mapped_column(JSON)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), index=True)
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class CopilotAdmissionStateModel(Base):
    """One authoritative model slot. No lease TTL can establish GPU completion."""
    __tablename__ = "copilot_admission_state"
    id: Mapped[str] = mapped_column(String(32), primary_key=True)
    active_lease_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    recovery_required: Mapped[bool] = mapped_column(Boolean, default=False, server_default=text("0"))


class CopilotUsageDayModel(Base):
    __tablename__ = "copilot_usage_days"
    scope: Mapped[str] = mapped_column(String(150), primary_key=True)
    day: Mapped[str] = mapped_column(String(10), primary_key=True)
    requests: Mapped[int] = mapped_column(Integer, default=0)
    reserved_output_tokens: Mapped[int] = mapped_column(Integer, default=0)
    charged_output_tokens: Mapped[int] = mapped_column(Integer, default=0)


class CopilotRequestLeaseModel(Base):
    """Content-free accounting ledger; the nonce fences stale cleanup handles."""
    __tablename__ = "copilot_request_leases"
    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    owner_id: Mapped[str] = mapped_column(ForeignKey("users.id"), index=True)
    dedupe_key: Mapped[str] = mapped_column(String(64), unique=True)
    request_fingerprint: Mapped[str] = mapped_column(String(64))
    ownership_token: Mapped[str] = mapped_column(String(36))
    state: Mapped[str] = mapped_column(String(16))
    usage_day: Mapped[str] = mapped_column(String(10))
    attempts: Mapped[int] = mapped_column(Integer, default=0)
    admissions: Mapped[int] = mapped_column(Integer, default=1)
    attempts_at_acquire: Mapped[int] = mapped_column(Integer, default=0)
    max_passes: Mapped[int] = mapped_column(Integer)
    tokens_per_pass: Mapped[int] = mapped_column(Integer)
    reserved_output_tokens: Mapped[int] = mapped_column(Integer, default=0)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now)
    released_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class CopilotRateEventModel(Base):
    __tablename__ = "copilot_rate_events"
    __table_args__ = (Index("ix_copilot_rate_owner_created", "owner_id", "created_at"),)
    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    owner_id: Mapped[str] = mapped_column(ForeignKey("users.id"))
    created_at: Mapped[float] = mapped_column(Float, index=True)
