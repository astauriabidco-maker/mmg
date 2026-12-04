"""Office-defined production goals shared with workshop and operators."""
from alembic import op
import sqlalchemy as sa

revision = "i8e2f6a0b354"
down_revision = "h7d1e5f9a243"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "workshop_production_goals",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("request_id", sa.String(128), nullable=False, unique=True),
        sa.Column("label", sa.String(120), nullable=False),
        sa.Column("operator_id", sa.Integer(), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("station", sa.String(120), nullable=False),
        sa.Column("position_ids", sa.JSON(), nullable=False),
        sa.Column("target_quantity", sa.Integer(), nullable=False),
        sa.Column("starts_on", sa.Date(), nullable=False),
        sa.Column("ends_on", sa.Date(), nullable=False),
        sa.Column("archived", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("created_by", sa.String(200), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.CheckConstraint("target_quantity > 0", name="ck_workshop_goal_target"),
        sa.CheckConstraint("ends_on >= starts_on", name="ck_workshop_goal_period"),
    )
    op.create_index("ix_workshop_production_goals_operator_id", "workshop_production_goals", ["operator_id"])


def downgrade():
    op.drop_index("ix_workshop_production_goals_operator_id", table_name="workshop_production_goals")
    op.drop_table("workshop_production_goals")
