"""Store explicit steel materials for the validated workshop intake."""
from alembic import op
from sqlalchemy import text

revision = "n3d7e1f5a809"
down_revision = "m2c6d0e4f798"
branch_labels = None
depends_on = None


def upgrade():
    if op.get_bind().dialect.name == "postgresql":
        op.execute("ALTER TYPE materialtype ADD VALUE IF NOT EXISTS 'ACIER'")


def downgrade():
    connection = op.get_bind()
    if connection.execute(text("SELECT 1 FROM orders WHERE CAST(material AS TEXT) = 'ACIER' LIMIT 1")).scalar():
        raise RuntimeError("Le retour à une version sans ACIER exige un schéma capable de relire les dossiers ACIER.")
    # PostgreSQL keeps the unused enum value. No existing order is recoded.
