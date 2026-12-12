"""Add short-lived password recovery credentials and session revocation."""
from alembic import op
import sqlalchemy as sa

revision = "j9f3a7b1c465"
down_revision = "i8e2f6a0b354"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("users", sa.Column("password_reset_digest", sa.String(64), nullable=True))
    op.add_column("users", sa.Column("password_reset_expires_at", sa.DateTime(), nullable=True))
    op.add_column("users", sa.Column("password_reset_at", sa.DateTime(), nullable=True))


def downgrade():
    op.drop_column("users", "password_reset_at")
    op.drop_column("users", "password_reset_expires_at")
    op.drop_column("users", "password_reset_digest")
