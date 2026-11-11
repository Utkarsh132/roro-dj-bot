"""Add content-free durable admission and usage; preserve every existing table."""
from alembic import op
import sqlalchemy as sa

revision = "0008_durable_copilot_admission"
down_revision = "0007_website_identity"
branch_labels = None
depends_on = None


def upgrade():
    tables = [
        ("copilot_admission_state", [
            sa.Column("id", sa.String(32), primary_key=True),
            sa.Column("active_lease_id", sa.String(36), nullable=True),
            sa.Column("recovery_required", sa.Boolean(), nullable=False, server_default=sa.false()),
        ]),
        ("copilot_usage_days", [
            sa.Column("scope", sa.String(150), primary_key=True),
            sa.Column("day", sa.String(10), primary_key=True),
            sa.Column("requests", sa.Integer(), nullable=False),
            sa.Column("reserved_output_tokens", sa.Integer(), nullable=False),
            sa.Column("charged_output_tokens", sa.Integer(), nullable=False),
        ]),
        ("copilot_request_leases", [
            sa.Column("id", sa.String(36), primary_key=True),
            sa.Column("owner_id", sa.String(36), sa.ForeignKey("users.id"), nullable=False),
            sa.Column("dedupe_key", sa.String(64), nullable=False, unique=True),
            sa.Column("request_fingerprint", sa.String(64), nullable=False),
            sa.Column("ownership_token", sa.String(36), nullable=False),
            sa.Column("state", sa.String(16), nullable=False),
            sa.Column("usage_day", sa.String(10), nullable=False),
            sa.Column("attempts", sa.Integer(), nullable=False),
            sa.Column("admissions", sa.Integer(), nullable=False),
            sa.Column("attempts_at_acquire", sa.Integer(), nullable=False),
            sa.Column("max_passes", sa.Integer(), nullable=False),
            sa.Column("tokens_per_pass", sa.Integer(), nullable=False),
            sa.Column("reserved_output_tokens", sa.Integer(), nullable=False),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
            sa.Column("released_at", sa.DateTime(timezone=True), nullable=True),
        ]),
        ("copilot_rate_events", [
            sa.Column("id", sa.Integer(), primary_key=True, autoincrement=True),
            sa.Column("owner_id", sa.String(36), sa.ForeignKey("users.id"), nullable=False),
            sa.Column("created_at", sa.Float(), nullable=False),
        ]),
    ]
    inspector = sa.inspect(op.get_bind())
    existing = set(inspector.get_table_names())
    for name, columns in tables:
        if name not in existing:
            op.create_table(name, *columns)
        elif not {c.name for c in columns} <= {c["name"] for c in inspector.get_columns(name)}:
            raise RuntimeError("Existing admission schema requires administrator review")
    for table, name, columns in (
        ("copilot_request_leases", "ix_copilot_request_leases_owner_id", ["owner_id"]),
        ("copilot_rate_events", "ix_copilot_rate_events_created_at", ["created_at"]),
        ("copilot_rate_events", "ix_copilot_rate_owner_created", ["owner_id", "created_at"]),
    ):
        if name not in {i["name"] for i in sa.inspect(op.get_bind()).get_indexes(table)}:
            op.create_index(name, table, columns)
    state = sa.table("copilot_admission_state", sa.column("id", sa.String), sa.column("recovery_required", sa.Boolean))
    if op.get_bind().execute(sa.select(state.c.id).where(state.c.id == "inference")).first() is None:
        op.get_bind().execute(state.insert().values(id="inference", recovery_required=False))


def downgrade():
    raise RuntimeError("Keep admission/usage records on application rollback; no destructive downgrade is permitted")
