"""Store the optional workshop PIN separately from the supervisor password."""

from alembic import op
import sqlalchemy as sa


revision = "s7b1e5c9d243"
down_revision = "r6a0d4c8b132"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("users", sa.Column("workshop_operator_pin_hash", sa.String(), nullable=True))


def downgrade():
    op.drop_column("users", "workshop_operator_pin_hash")
