"""Keep the validated lines of grouped delivery notes. Legacy notes stay untouched."""
from alembic import op
import sqlalchemy as sa

revision = "w2b7df8a4153"
down_revision = "v1a9f4b81230"
branch_labels = None
depends_on = None


def upgrade():
    if "workshop_manifest" not in {c["name"] for c in sa.inspect(op.get_bind()).get_columns("delivery_notes")}:
        op.add_column("delivery_notes", sa.Column("workshop_manifest", sa.JSON(), nullable=True))


def downgrade():
    if op.get_bind().execute(sa.text("SELECT 1 FROM delivery_notes WHERE workshop_manifest IS NOT NULL LIMIT 1")).first():
        raise RuntimeError("Des bons groupés existent. Conserver leurs lignes.")
    op.drop_column("delivery_notes", "workshop_manifest")
