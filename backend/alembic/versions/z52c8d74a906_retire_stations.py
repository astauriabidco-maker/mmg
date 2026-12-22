"""Preserve station identities after retirement."""
from alembic import op
import sqlalchemy as sa

revision = "z52c8d74a906"
down_revision = "y4fa8d26b3c1"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("stations", sa.Column("archived_at", sa.DateTime(), nullable=True))
    op.add_column("stations", sa.Column("archived_by", sa.String(200), nullable=True))


def downgrade():
    if op.get_bind().execute(sa.text("SELECT 1 FROM stations WHERE archived_at IS NOT NULL LIMIT 1")).first():
        raise RuntimeError("Archived stations exist")
    op.drop_column("stations", "archived_by")
    op.drop_column("stations", "archived_at")

