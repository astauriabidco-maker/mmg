"""Store individual quantity shares on existing workshop task memberships."""

from alembic import op
import sqlalchemy as sa

revision = "r6a0d4c8b132"
down_revision = "q5f9a3b7c021"
branch_labels = None
depends_on = None

constraint_name = "ck_workshop_member_quantity_share"
constraint = (
    "completed_quantity >= 0 AND scrap_quantity >= 0 AND "
    "((allocated_quantity IS NULL AND completed_quantity = 0 AND scrap_quantity = 0) OR "
    "(allocated_quantity IS NOT NULL AND allocated_quantity >= completed_quantity))"
)


def upgrade():
    with op.batch_alter_table("workshop_task_members") as batch:
        batch.add_column(sa.Column("allocated_quantity", sa.Integer(), nullable=True))
        batch.add_column(sa.Column("completed_quantity", sa.Integer(), nullable=False, server_default="0"))
        batch.add_column(sa.Column("scrap_quantity", sa.Integer(), nullable=False, server_default="0"))
        batch.create_check_constraint(constraint_name, constraint)


def downgrade():
    with op.batch_alter_table("workshop_task_members") as batch:
        batch.drop_constraint(constraint_name, type_="check")
        batch.drop_column("scrap_quantity")
        batch.drop_column("completed_quantity")
        batch.drop_column("allocated_quantity")
