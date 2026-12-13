"""Store the dedicated roller-shutter workshop code for the validated workshop intake."""
from alembic import op
from sqlalchemy import text

revision = "p4e8f2a6b910"
down_revision = "n3d7e1f5a809"
branch_labels = None
depends_on = None


def upgrade():
    if op.get_bind().dialect.name == "postgresql":
        op.execute("ALTER TYPE materialtype ADD VALUE IF NOT EXISTS 'VOLET_ROULANT'")


def downgrade():
    connection = op.get_bind()
    if connection.execute(text("SELECT 1 FROM orders WHERE CAST(material AS TEXT) = 'VOLET_ROULANT' LIMIT 1")).scalar():
        raise RuntimeError("Le retour à une version sans VOLET_ROULANT exige un schéma capable de relire les dossiers VOLET_ROULANT.")
    # PostgreSQL keeps the unused enum value. No existing order is recoded.
