"""Workshop batches, bounded partial quantities and nominative execution sessions.

Revision ID: d3f7a9c2e641
Revises: c2e6f8a01439
"""
from alembic import op
import sqlalchemy as sa

revision = "d3f7a9c2e641"
down_revision = "c2e6f8a01439"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "workshop_batches",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("reference", sa.String(), nullable=False, unique=True),
        sa.Column("client_name", sa.String(), nullable=True),
        sa.Column("source_id", sa.String(), nullable=False, unique=True),
        sa.Column("payload_hash", sa.String(64), nullable=False),
        sa.Column("status", sa.String(), nullable=False),
        sa.Column("priority", sa.Integer(), nullable=False),
        sa.Column("due_date", sa.DateTime(), nullable=True),
        sa.Column("notes", sa.Text(), nullable=True),
        sa.Column("revision", sa.Integer(), nullable=False),
        sa.Column("created_by", sa.String(), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.Column("updated_by", sa.String(), nullable=True),
    )
    with op.batch_alter_table("orders") as batch:
        batch.add_column(sa.Column("batch_id", sa.Integer(), nullable=True))
        batch.add_column(sa.Column("position_reference", sa.String(), nullable=True))
        batch.add_column(sa.Column("position_type", sa.String(), nullable=True))
        batch.add_column(sa.Column("description", sa.Text(), nullable=True))
        batch.add_column(sa.Column("visual_url", sa.String(), nullable=True))
        batch.add_column(sa.Column("source_page", sa.Integer(), nullable=True))
        batch.add_column(sa.Column("notes", sa.Text(), nullable=True))
        batch.create_foreign_key("fk_orders_workshop_batch", "workshop_batches", ["batch_id"], ["id"])
        batch.create_index("ix_orders_batch_id", ["batch_id"])
    with op.batch_alter_table("planning") as batch:
        batch.add_column(sa.Column("completed_quantity", sa.Integer(), nullable=False, server_default="0"))
        batch.add_column(sa.Column("team", sa.String(), nullable=True))
        batch.add_column(sa.Column("estimated_minutes", sa.Float(), nullable=True))
        batch.add_column(sa.Column("workshop_sequence", sa.Integer(), nullable=True))
        batch.add_column(sa.Column("workshop_quantity", sa.Integer(), nullable=True))
        batch.create_check_constraint("ck_planning_completed_nonnegative", "completed_quantity >= 0")
        batch.create_check_constraint("ck_planning_workshop_quantity",
            "workshop_quantity IS NULL OR (workshop_quantity > 0 AND completed_quantity <= workshop_quantity)")
        batch.create_unique_constraint("uq_planning_workshop_sequence", ["order_id", "workshop_sequence"])
    op.create_table(
        "workshop_sessions",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("task_id", sa.Integer(), sa.ForeignKey("planning.id"), nullable=False),
        sa.Column("active_task_id", sa.Integer(), sa.ForeignKey("planning.id"), nullable=True, unique=True),
        sa.Column("active_user_id", sa.Integer(), sa.ForeignKey("users.id"), nullable=True, unique=True),
        sa.Column("user_id", sa.Integer(), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("production_log_id", sa.Integer(), sa.ForeignKey("production_logs.id"), nullable=False, unique=True),
        sa.Column("started_at", sa.DateTime(), nullable=False),
        sa.Column("ended_at", sa.DateTime(), nullable=True),
        sa.Column("total_seconds", sa.Integer(), nullable=False),
        sa.Column("reason", sa.Text(), nullable=True),
        sa.CheckConstraint("total_seconds >= 0", name="ck_workshop_session_seconds"),
        sa.CheckConstraint(
            "(ended_at IS NULL AND active_task_id IS NOT NULL AND active_task_id = task_id "
            "AND active_user_id IS NOT NULL AND active_user_id = user_id) OR "
            "(ended_at IS NOT NULL AND active_task_id IS NULL AND active_user_id IS NULL)",
            name="ck_workshop_session_active"),
    )
    op.create_index("ix_workshop_sessions_task_id", "workshop_sessions", ["task_id"])
    op.create_table(
        "workshop_events",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("request_id", sa.String(128), nullable=False, unique=True),
        sa.Column("task_id", sa.Integer(), sa.ForeignKey("planning.id"), nullable=False),
        sa.Column("user_id", sa.Integer(), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("action", sa.String(), nullable=False),
        sa.Column("payload_hash", sa.String(64), nullable=False),
        sa.Column("response", sa.JSON(), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
    )
    op.create_index("ix_workshop_events_task_id", "workshop_events", ["task_id"])


def downgrade():
    op.drop_index("ix_workshop_events_task_id", table_name="workshop_events")
    op.drop_table("workshop_events")
    op.drop_index("ix_workshop_sessions_task_id", table_name="workshop_sessions")
    op.drop_table("workshop_sessions")
    with op.batch_alter_table("planning") as batch:
        batch.drop_constraint("uq_planning_workshop_sequence", type_="unique")
        batch.drop_constraint("ck_planning_workshop_quantity", type_="check")
        batch.drop_constraint("ck_planning_completed_nonnegative", type_="check")
        for column in ("workshop_quantity", "workshop_sequence", "estimated_minutes", "team", "completed_quantity"):
            batch.drop_column(column)
    with op.batch_alter_table("orders") as batch:
        batch.drop_index("ix_orders_batch_id")
        batch.drop_constraint("fk_orders_workshop_batch", type_="foreignkey")
        for column in ("notes", "source_page", "visual_url", "description", "position_type", "position_reference", "batch_id"):
            batch.drop_column(column)
    op.drop_table("workshop_batches")
