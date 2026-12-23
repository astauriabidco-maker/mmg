"""Piece custody, inspections and supplier service reconciliation."""
from alembic import op
import sqlalchemy as sa

revision = "mmg_subcontract38"
down_revision = "z52c8d74a906"
branch_labels = None
depends_on = None

JOB = "workshop_subcontracts"
LINE = "workshop_subcontract_lines"
EVENT = "workshop_subcontract_events"


def upgrade():
    op.create_table(JOB,
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("batch_id", sa.Integer(), sa.ForeignKey("workshop_batches.id"), nullable=False, index=True),
        sa.Column("material", sa.String(32), nullable=False),
        sa.Column("service", sa.String(80), nullable=False),
        sa.Column("specification", sa.String(320), nullable=False),
        sa.Column("state", sa.String(16), nullable=False),
        sa.Column("supplier_id", sa.Integer(), sa.ForeignKey("suppliers.id")),
        sa.Column("expected", sa.Date()),
        sa.Column("cost_ht", sa.Numeric(14, 2)),
        sa.Column("invoice_line_id", sa.Integer(), sa.ForeignKey("supplier_invoice_lines.id"), unique=True))
    op.create_table(LINE,
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("job_id", sa.Integer(), sa.ForeignKey(JOB + ".id"), nullable=False, index=True),
        sa.Column("position_id", sa.Integer(), sa.ForeignKey("orders.id"), nullable=False, index=True),
        sa.Column("task_id", sa.Integer(), nullable=False, index=True),
        sa.Column("station", sa.String(200), nullable=False),
        *(sa.Column(key, sa.Integer(), nullable=False)
          for key in ("quantity", "outside", "inspection", "accepted", "rejected", "rework")),
        sa.UniqueConstraint("job_id", "position_id"),
        sa.CheckConstraint("quantity > 0 AND outside >= 0 AND inspection >= 0 AND accepted >= 0 "
                           "AND rejected >= 0 AND rework >= 0 AND "
                           "outside + inspection + accepted + rejected + rework <= quantity",
                           name="ck_subcontract_quantities"))
    op.create_table(EVENT,
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("job_id", sa.Integer(), sa.ForeignKey(JOB + ".id"), nullable=False, index=True),
        sa.Column("line_id", sa.Integer(), sa.ForeignKey(LINE + ".id")),
        sa.Column("request_id", sa.String(36), nullable=False, unique=True),
        sa.Column("fingerprint", sa.String(64), nullable=False),
        sa.Column("action", sa.String(20), nullable=False),
        sa.Column("actor", sa.String(200), nullable=False),
        sa.Column("at", sa.DateTime(), nullable=False),
        sa.Column("document", sa.String(100)),
        sa.Column("note", sa.String(320)),
        sa.Column("quantity", sa.Integer()),
        sa.UniqueConstraint("job_id", "line_id", "action", "document", name="uq_subcontract_line_document"))


def downgrade():
    if op.get_bind().execute(sa.text("SELECT 1 FROM workshop_subcontracts LIMIT 1")).first():
        raise RuntimeError("Historique de sous-traitance à conserver.")
    for name in (EVENT, LINE, JOB):
        op.drop_table(name)
