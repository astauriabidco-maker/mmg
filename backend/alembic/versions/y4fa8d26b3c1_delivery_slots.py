"""Persist optional local dispatch slots and stable resource keys."""
from alembic import op
import sqlalchemy as sa

revision = "y4fa8d26b3c1"
down_revision = "x3c8ea9d0265"
branch_labels = None
depends_on = None

def upgrade():
    existing = {c['name'] for c in sa.inspect(op.get_bind()).get_columns('delivery_routes')}
    for name in ('start_minute', 'end_minute', 'fleet_vehicle_id', 'driver_user_id', 'revision'):
        if name not in existing:
            op.add_column('delivery_routes', sa.Column(name, sa.Integer(), nullable=name != 'revision',
                server_default='0' if name == 'revision' else None))

def downgrade():
    for name in ('revision','driver_user_id','fleet_vehicle_id','end_minute','start_minute'):
        op.drop_column('delivery_routes', name)
