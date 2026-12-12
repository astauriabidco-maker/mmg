"""Allow stations to be configured for additional workshop ranges."""
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "m2c6d0e4f798"
down_revision = "l1b5c9d3e687"
branch_labels = None
depends_on = None

_STATION_RANGE = postgresql.ENUM(
    "PVC", "ALU", "ACIER", "VOLET_ROULANT", "AUTRES", "UNKNOWN", name="stationrange",
)
_ORDER_MATERIAL = postgresql.ENUM("PVC", "ALU", "UNKNOWN", name="materialtype")


def upgrade():
    # SQLite already stores the enum as text and accepts the expanded values.
    bind = op.get_bind()
    if bind.dialect.name == "postgresql":
        _STATION_RANGE.create(bind, checkfirst=True)
        op.alter_column(
            "stations",
            "material",
            existing_type=_ORDER_MATERIAL,
            type_=_STATION_RANGE,
            postgresql_using="material::text::stationrange",
        )


def downgrade():
    bind = op.get_bind()
    if bind.dialect.name == "postgresql":
        # The cast refuses a rollback if newer ranges are already assigned to stations.
        op.alter_column(
            "stations",
            "material",
            existing_type=_STATION_RANGE,
            type_=_ORDER_MATERIAL,
            postgresql_using="material::text::materialtype",
        )
        _STATION_RANGE.drop(bind, checkfirst=True)
