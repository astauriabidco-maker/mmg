"""Bureau checks are mandatory for new PDF imports, preserved separately from production."""
from alembic import op
import sqlalchemy as sa

revision = 'g6c0d4e8f132'
down_revision = 'f5b9c3d7e021'
branch_labels = None
depends_on = None


def upgrade():
    with op.batch_alter_table('workshop_batches') as batch:
        batch.add_column(sa.Column('bureau_control_required', sa.Boolean(), nullable=False, server_default=sa.false()))
        batch.add_column(sa.Column('bureau_review', sa.JSON(), nullable=True))
    # Existing draft PDF imports must also be reviewed; no running work is stopped.
    op.execute(sa.text("UPDATE workshop_batches SET bureau_control_required = true WHERE status = 'DRAFT' AND length(source_id) = 64"))


def downgrade():
    raise RuntimeError('Le contrôle bureau et ses preuves doivent être conservés ; retour destructif interdit')
