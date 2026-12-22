"""Fleet vehicles and driver inspections."""
from alembic import op
from backend.fleet_schema import Vehicle, Control, Photo, Change

revision = "v1a9f4b81230"
down_revision = "u9d3a7b5f246"
branch_labels = None
depends_on = None

def upgrade():
    for model in (Vehicle, Control, Photo, Change):
        model.__table__.create(op.get_bind())

def downgrade():
    for model in (Change, Photo, Control, Vehicle):
        model.__table__.drop(op.get_bind())
