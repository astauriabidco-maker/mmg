"""Preserve the issuer details of new client documents at issuance."""
from alembic import op
import sqlalchemy as sa

revision = "l1b5c9d3e687"
down_revision = "k0a4b8c2d576"
branch_labels = None
depends_on = None

_DOCUMENT_TABLES = ("sale_orders", "invoices", "delivery_notes")


def upgrade():
    for table in _DOCUMENT_TABLES:
        op.add_column(table, sa.Column("issuer_snapshot", sa.JSON(none_as_null=True), nullable=True))


def downgrade():
    for table in reversed(_DOCUMENT_TABLES):
        op.drop_column(table, "issuer_snapshot")
