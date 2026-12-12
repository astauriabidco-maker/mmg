"""Store the company profile independently of issued documents."""
from alembic import op
import sqlalchemy as sa

revision = "k0a4b8c2d576"
down_revision = "j9f3a7b1c465"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "company_settings",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("revision", sa.Integer(), nullable=False),
        sa.Column("company_name", sa.String(200), nullable=True),
        sa.Column("siret", sa.String(40), nullable=True),
        sa.Column("vat_number", sa.String(50), nullable=True),
        sa.Column("contact_email", sa.String(254), nullable=True),
        sa.Column("phone", sa.String(50), nullable=True),
        sa.Column("billing_address", sa.String(500), nullable=True),
        sa.Column("default_currency", sa.String(3), nullable=True),
        sa.Column("default_tax_rate", sa.Numeric(5, 2), nullable=True),
        sa.Column("invoice_footer", sa.Text(), nullable=True),
        sa.Column("sales_terms", sa.Text(), nullable=True),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.Column("updated_by", sa.String(), nullable=False),
        sa.CheckConstraint("id = 1", name="ck_company_settings_singleton"),
        sa.CheckConstraint("revision >= 1", name="ck_company_settings_revision"),
    )


def downgrade():
    op.drop_table("company_settings")
