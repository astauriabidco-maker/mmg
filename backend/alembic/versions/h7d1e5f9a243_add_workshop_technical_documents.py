"""Store private, versioned technical PDFs for workshop positions and orders."""

from alembic import op
import sqlalchemy as sa


revision = "h7d1e5f9a243"
down_revision = "g6c0d4e8f132"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "workshop_technical_documents",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("batch_id", sa.Integer(), sa.ForeignKey("workshop_batches.id", ondelete="CASCADE"), nullable=False),
        sa.Column("position_id", sa.Integer(), sa.ForeignKey("orders.id", ondelete="CASCADE"), nullable=True),
        sa.Column("title", sa.String(120), nullable=False),
        sa.Column("version", sa.String(40), nullable=False),
        sa.Column("upload_key", sa.String(64), nullable=False),
        sa.Column("publication_slot", sa.String(64), nullable=True, unique=True),
        sa.Column("content", sa.LargeBinary(), nullable=False),
        sa.Column("uploaded_at", sa.DateTime(), nullable=False),
        sa.Column("uploaded_by", sa.String(), nullable=False),
        sa.Column("approved_at", sa.DateTime(), nullable=True),
        sa.Column("approved_by", sa.String(), nullable=True),
        sa.Column("withdrawn_at", sa.DateTime(), nullable=True),
        sa.Column("withdrawn_by", sa.String(), nullable=True),
        sa.UniqueConstraint("batch_id", "upload_key", name="uq_workshop_technical_document_upload"),
    )
    op.create_index("ix_workshop_technical_documents_scope", "workshop_technical_documents", ["batch_id", "position_id"])


def downgrade():
    raise RuntimeError("Les fiches techniques et leur historique de diffusion doivent être conservés")
