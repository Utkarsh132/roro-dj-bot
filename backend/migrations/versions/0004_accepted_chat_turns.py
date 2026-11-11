"""Add scoped accepted-turn replay records without changing historical turns."""
from alembic import op
import sqlalchemy as sa

revision = "0004_accepted_chat_turns"
down_revision = "0003_message_tool_evidence"
branch_labels = None
depends_on = None


def upgrade() -> None:
    existing = set(sa.inspect(op.get_bind()).get_table_names())
    if "accepted_chat_turns" not in existing:
        op.create_table(
            "accepted_chat_turns",
            sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
            sa.Column("session_id", sa.String(length=100), nullable=False),
            sa.Column("client_turn_id", sa.String(length=36), nullable=False),
            sa.Column("request_fingerprint", sa.String(length=64), nullable=False),
            sa.Column("response_data", sa.JSON(), nullable=False),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
            sa.ForeignKeyConstraint(["session_id"], ["chat_sessions.id"], ondelete="CASCADE"),
            sa.PrimaryKeyConstraint("id"),
            sa.UniqueConstraint("session_id", "client_turn_id", name="uq_accepted_chat_turn"),
        )
    indexes = {index["name"] for index in sa.inspect(op.get_bind()).get_indexes("accepted_chat_turns")}
    if "ix_accepted_chat_turns_session_id" not in indexes:
        op.create_index("ix_accepted_chat_turns_session_id", "accepted_chat_turns", ["session_id"], unique=False)


def downgrade() -> None:
    op.drop_index("ix_accepted_chat_turns_session_id", table_name="accepted_chat_turns")
    op.drop_table("accepted_chat_turns")
