"""Add owned DSP evidence and additive accepted-message snapshots."""
from alembic import op
import sqlalchemy as sa

revision = "0006_owned_audio_evidence"
down_revision = "0005_private_beta_identity"
branch_labels = None
depends_on = None


def upgrade():
    bind = op.get_bind()
    columns = {column["name"] for column in sa.inspect(bind).get_columns("chat_messages")}
    for name in ("audio_evidence", "components"):
        if name not in columns:
            op.add_column("chat_messages", sa.Column(name, sa.JSON(), nullable=False, server_default=sa.text("'[]'")))
    if "audio_analyses" not in sa.inspect(bind).get_table_names():
        op.create_table("audio_analyses",
            sa.Column("id", sa.String(36), primary_key=True),
            sa.Column("owner_id", sa.String(36), sa.ForeignKey("users.id"), nullable=False),
            sa.Column("asset_sha256", sa.String(64), nullable=False),
            sa.Column("analysis_version", sa.String(64), nullable=False),
            sa.Column("response_data", sa.JSON(), nullable=False),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
            sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
            sa.Column("revoked_at", sa.DateTime(timezone=True), nullable=True))
    indexes = {index["name"] for index in sa.inspect(bind).get_indexes("audio_analyses")}
    for column in ("owner_id", "expires_at"):
        if "ix_audio_analyses_" + column not in indexes:
            op.create_index("ix_audio_analyses_" + column, "audio_analyses", [column])


def downgrade():
    raise RuntimeError("Owned evidence rollback requires an explicitly reviewed source/database restore")
