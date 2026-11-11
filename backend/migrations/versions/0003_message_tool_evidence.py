"""Store accepted theory evidence without rewriting historical messages.

An additive, constant empty-array default makes legacy messages explicitly
unevidenced. The guard also supports adopting current unversioned metadata.
"""
from alembic import op
import sqlalchemy as sa

revision = "0003_message_tool_evidence"
down_revision = "0002_message_sources"
branch_labels = None
depends_on = None


def upgrade() -> None:
    columns = {column["name"] for column in sa.inspect(op.get_bind()).get_columns("chat_messages")}
    if "tool_evidence" not in columns:
        op.add_column(
            "chat_messages",
            sa.Column("tool_evidence", sa.JSON(), server_default=sa.text("'[]'"), nullable=False),
        )


def downgrade() -> None:
    op.drop_column("chat_messages", "tool_evidence")
