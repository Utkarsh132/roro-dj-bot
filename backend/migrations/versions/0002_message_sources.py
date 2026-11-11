"""Persist citation metadata alongside each chat message.

The constant empty-array default preserves legacy messages without rebuilding
SQLite tables. Databases created directly from current model metadata can also
be adopted by the existing baseline without adding the column twice.
"""
from alembic import op
import sqlalchemy as sa

revision = "0002_message_sources"
down_revision = "0001_initial_sessions"
branch_labels = None
depends_on = None


def upgrade() -> None:
    columns = {column["name"] for column in sa.inspect(op.get_bind()).get_columns("chat_messages")}
    if "sources" not in columns:
        op.add_column(
            "chat_messages",
            sa.Column("sources", sa.JSON(), server_default=sa.text("'[]'"), nullable=False),
        )


def downgrade() -> None:
    op.drop_column("chat_messages", "sources")
