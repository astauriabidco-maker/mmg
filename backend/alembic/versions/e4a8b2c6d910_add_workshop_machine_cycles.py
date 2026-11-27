"""Separate autonomous machine time from nominative operator time."""
from alembic import op
import sqlalchemy as sa

revision = "e4a8b2c6d910"
down_revision = "d3f7a9c2e641"
branch_labels = None
depends_on = None


def upgrade():
    with op.batch_alter_table("planning") as batch:
        batch.add_column(sa.Column("autonomous_allowed", sa.Boolean(), nullable=False, server_default=sa.false()))
    op.create_table(
        "workshop_machine_cycles",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("task_id", sa.Integer(), sa.ForeignKey("planning.id"), nullable=False),
        sa.Column("active_task_id", sa.Integer(), sa.ForeignKey("planning.id"), nullable=True, unique=True),
        sa.Column("user_id", sa.Integer(), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("machine_key", sa.String(120), nullable=False),
        sa.Column("active_machine_key", sa.String(120), nullable=True, unique=True),
        sa.Column("started_at", sa.DateTime(), nullable=False),
        sa.Column("ended_at", sa.DateTime(), nullable=True),
        sa.Column("total_seconds", sa.Integer(), nullable=False, server_default="0"),
        sa.CheckConstraint("total_seconds >= 0", name="ck_machine_cycle_seconds"),
        sa.CheckConstraint(
            "(ended_at IS NULL AND active_task_id = task_id AND active_task_id IS NOT NULL "
            "AND active_machine_key = machine_key AND active_machine_key IS NOT NULL) OR "
            "(ended_at IS NOT NULL AND active_task_id IS NULL AND active_machine_key IS NULL)",
            name="ck_machine_cycle_active"),
    )
    op.create_index("ix_workshop_machine_cycles_task_id", "workshop_machine_cycles", ["task_id"])


def downgrade():
    op.drop_index("ix_workshop_machine_cycles_task_id", table_name="workshop_machine_cycles")
    op.drop_table("workshop_machine_cycles")
    with op.batch_alter_table("planning") as batch:
        batch.drop_column("autonomous_allowed")
