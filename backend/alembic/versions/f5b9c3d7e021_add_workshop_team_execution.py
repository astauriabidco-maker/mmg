"""Explicit helper assignments and individual clocks for collaborative tasks."""
from alembic import op
import sqlalchemy as sa

revision = "f5b9c3d7e021"
down_revision = "e4a8b2c6d910"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table("workshop_task_members",
        sa.Column("task_id", sa.Integer(), sa.ForeignKey("planning.id"), primary_key=True),
        sa.Column("user_id", sa.Integer(), sa.ForeignKey("users.id"), primary_key=True))
    with op.batch_alter_table("workshop_sessions") as batch:
        batch.drop_constraint("ck_workshop_session_active", type_="check")
        batch.create_check_constraint("ck_workshop_session_active",
            "(ended_at IS NULL AND (active_task_id IS NULL OR active_task_id = task_id) "
            "AND active_user_id IS NOT NULL AND active_user_id = user_id) OR "
            "(ended_at IS NOT NULL AND active_task_id IS NULL AND active_user_id IS NULL)")


def downgrade():
    # Preserve all history. A rollback must not silently discard an open helper clock.
    connection = op.get_bind()
    if connection.execute(sa.text(
        "SELECT COUNT(*) FROM workshop_sessions WHERE ended_at IS NULL AND active_task_id IS NULL"
    )).scalar():
        raise RuntimeError("Terminez les participations ouvertes avant retour de migration")
    with op.batch_alter_table("workshop_sessions") as batch:
        batch.drop_constraint("ck_workshop_session_active", type_="check")
        batch.create_check_constraint("ck_workshop_session_active",
            "(ended_at IS NULL AND active_task_id IS NOT NULL AND active_task_id = task_id "
            "AND active_user_id IS NOT NULL AND active_user_id = user_id) OR "
            "(ended_at IS NOT NULL AND active_task_id IS NULL AND active_user_id IS NULL)")
    op.drop_table("workshop_task_members")
