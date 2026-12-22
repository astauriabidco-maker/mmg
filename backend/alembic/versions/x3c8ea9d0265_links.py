"""Link completed AUTRES activities and supplier invoices to fleet vehicles."""
import sqlalchemy as sa
from alembic import op

revision = "x3c8ea9d0265"
down_revision = "w2b7df8a4153"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table("fleet_sources",
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("vehicle_id", sa.Integer, sa.ForeignKey("fleet_vehicles.id"), nullable=False),
        sa.Column("activity_id", sa.Integer, sa.ForeignKey("workshop_internal_activities.id"), unique=True),
        sa.Column("invoice_id", sa.Integer, sa.ForeignKey("supplier_invoices.id"), unique=True),
        sa.Column("actor", sa.String(200), nullable=False),
        sa.Column("linked_at", sa.DateTime, nullable=False),
        sa.CheckConstraint("(activity_id IS NULL) <> (invoice_id IS NULL)", name="ck_fleet_one_source"))
    op.create_index("ix_fleet_sources_vehicle_id", "fleet_sources", ["vehicle_id"])


    op.create_table("fleet_entries",
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("vehicle_id", sa.Integer, sa.ForeignKey("fleet_vehicles.id"), nullable=False),
        sa.Column("request_id", sa.String(36), nullable=False, unique=True),
        sa.Column("receipt_key", sa.String(64), unique=True),
        sa.Column("state", sa.String(16), nullable=False),
        sa.Column("data", sa.JSON, nullable=False),
        sa.Column("attachment", sa.LargeBinary),
        sa.Column("actor", sa.String(200), nullable=False),
        sa.Column("created_at", sa.DateTime, nullable=False))
    op.create_index("ix_fleet_entries_vehicle_id", "fleet_entries", ["vehicle_id"])


def downgrade():
    op.drop_table("fleet_entries")
    op.drop_table("fleet_sources")

