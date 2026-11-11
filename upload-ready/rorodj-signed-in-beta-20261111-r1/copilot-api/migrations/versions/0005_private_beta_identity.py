"""Add invite-only identity and nullable ownership; preserve legacy history."""
from alembic import op
import sqlalchemy as sa

revision = "0005_private_beta_identity"
down_revision = "0004_accepted_chat_turns"
branch_labels = None
depends_on = None


def upgrade():
    existing = set(sa.inspect(op.get_bind()).get_table_names())
    if "users" not in existing:
        op.create_table("users",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("username", sa.String(100), nullable=False, unique=True),
        sa.Column("password_hash", sa.String(512), nullable=False),
        sa.Column("disabled", sa.Boolean(), nullable=False, server_default=sa.text("0")),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False))
    if "auth_sessions" not in existing:
        op.create_table("auth_sessions",
        sa.Column("token_hash", sa.String(64), primary_key=True),
        sa.Column("user_id", sa.String(36), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("client", sa.String(8), nullable=False),
        sa.Column("csrf_token", sa.String(64), nullable=True),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("revoked_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False))
    for field in ("user_id", "expires_at"):
        indexes = {item["name"] for item in sa.inspect(op.get_bind()).get_indexes("auth_sessions")}
        if "ix_auth_sessions_" + field not in indexes:
            op.create_index("ix_auth_sessions_" + field, "auth_sessions", [field])
    # SQLite supports additive nullable REFERENCES columns without rebuilding
    # the conversations/messages tables or rewriting any historical fields.
    columns = {item["name"] for item in sa.inspect(op.get_bind()).get_columns("chat_sessions")}
    if "owner_id" in columns:
        references = sa.inspect(op.get_bind()).get_foreign_keys("chat_sessions")
        if not any(item["constrained_columns"] == ["owner_id"] and item["referred_table"] == "users" for item in references):
            raise RuntimeError("Existing ownership schema requires administrator review")
    elif op.get_bind().dialect.name == "sqlite":
        op.execute("ALTER TABLE chat_sessions ADD COLUMN owner_id VARCHAR(36) REFERENCES users(id)")
    else:
        op.add_column("chat_sessions", sa.Column("owner_id", sa.String(36), sa.ForeignKey("users.id", name="fk_chat_sessions_owner_id_users"), nullable=True))
    indexes = {item["name"] for item in sa.inspect(op.get_bind()).get_indexes("chat_sessions")}
    if "ix_chat_sessions_owner_id" not in indexes:
        op.create_index("ix_chat_sessions_owner_id", "chat_sessions", ["owner_id"])


def downgrade():
    raise RuntimeError("Identity rollback requires an explicitly reviewed backup restore; ownership must not be silently discarded")
