"""Add immutable website identity mappings; leave existing accounts untouched."""
from alembic import op
import sqlalchemy as sa

revision = "0007_website_identity"
down_revision = "0006_owned_audio_evidence"
branch_labels = None
depends_on = None

def upgrade():
    inspector = sa.inspect(op.get_bind())
    columns = {column["name"] for column in inspector.get_columns("auth_sessions")}
    for name in ("website_subject", "website_session_id"):
        if name not in columns:
            op.add_column("auth_sessions", sa.Column(name, sa.String(100), nullable=True))
    if "website_identities" not in inspector.get_table_names():
        op.create_table("website_identities",
            sa.Column("subject", sa.String(100), primary_key=True),
            sa.Column("user_id", sa.String(36), sa.ForeignKey("users.id"), nullable=False, unique=True),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False))
    else:
        required = {"subject", "user_id", "created_at"}
        if (not required <= {c["name"] for c in inspector.get_columns("website_identities")}
                or inspector.get_pk_constraint("website_identities")["constrained_columns"] != ["subject"]
                or not any(f["constrained_columns"] == ["user_id"] and f["referred_table"] == "users"
                    for f in inspector.get_foreign_keys("website_identities"))
                or not any(u["column_names"] == ["user_id"] for u in inspector.get_unique_constraints("website_identities"))):
            raise RuntimeError("Existing website identity schema requires administrator review")

def downgrade():
    raise RuntimeError("Identity rollback requires a reviewed backup restore")
