"""Store workshop operating activities independently of fabrication orders."""

from alembic import op
import sqlalchemy as sa

revision = "q5f9a3b7c021"
down_revision = "p4e8f2a6b910"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "workshop_internal_activities",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("category", sa.String(40), nullable=False),
        sa.Column("activity_type", sa.String(50), nullable=False),
        sa.Column("title", sa.String(160), nullable=False),
        sa.Column("instructions", sa.Text(), nullable=False),
        sa.Column("estimated_minutes", sa.Integer()),
        sa.Column("assignee_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="SET NULL")),
        sa.Column("running_user_id", sa.Integer(), sa.ForeignKey("users.id"), unique=True),
        sa.Column("status", sa.String(16), nullable=False),
        sa.Column("active_since", sa.DateTime()),
        sa.Column("elapsed_ms", sa.BigInteger(), nullable=False),
        sa.Column("reason", sa.Text()),
        sa.Column("completed_at", sa.DateTime()),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("revision", sa.Integer(), nullable=False),
        sa.CheckConstraint(
            "(status = 'IN_PROGRESS' AND active_since IS NOT NULL AND running_user_id IS NOT NULL) "
            "OR (status IN ('PENDING','PAUSED','BLOCKED','COMPLETED') AND active_since IS NULL AND running_user_id IS NULL)",
            name="ck_workshop_activity_state",
        ),
        sa.CheckConstraint("elapsed_ms >= 0", name="ck_workshop_activity_elapsed"),
    )
    op.create_index("ix_workshop_internal_activities_assignee_id", "workshop_internal_activities", ["assignee_id"])
    op.create_table(
        "workshop_internal_activity_events",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("activity_id", sa.Integer(), sa.ForeignKey("workshop_internal_activities.id"), nullable=False),
        sa.Column("request_id", sa.String(36), nullable=False, unique=True),
        sa.Column("fingerprint", sa.String(64), nullable=False),
        sa.Column("actor", sa.String(200), nullable=False),
        sa.Column("action", sa.String(16), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("response", sa.JSON(), nullable=False),
    )
    op.create_index("ix_workshop_internal_activity_events_activity_id", "workshop_internal_activity_events", ["activity_id"])


def downgrade():
    connection = op.get_bind()
    if connection.execute(sa.text("SELECT 1 FROM workshop_internal_activities LIMIT 1")).scalar():
        raise RuntimeError("Les activités internes existantes doivent être conservées avant le retour de schéma.")
    op.drop_table("workshop_internal_activity_events")
    op.drop_table("workshop_internal_activities")
