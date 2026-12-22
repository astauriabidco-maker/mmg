"""Initial fleet tables. Keep v1 immutable for Alembic."""
import sqlalchemy as sa
from .database import Base

def pk():
    return sa.Column(sa.Integer, primary_key=True)

def ref(target):
    return sa.Column(sa.Integer, sa.ForeignKey(target + '.id'), nullable=False, index=True)

class Vehicle(Base):
    __tablename__ = "fleet_vehicles"
    id = pk()
    resource_id = sa.Column(sa.Integer, sa.ForeignKey('planning_resources.id'), unique=True, nullable=False)
    plate = sa.Column(sa.String(24), nullable=False, unique=True)
    data = sa.Column(sa.JSON, nullable=False)
    status = sa.Column(sa.String(24), nullable=False)
    revision = sa.Column(sa.Integer, nullable=False, default=1)
    __mapper_args__ = {"version_id_col": revision}

class Control(Base):
    __tablename__ = "fleet_controls"
    id = pk()
    vehicle_id = ref("fleet_vehicles")
    user_id = ref("users")
    revision = sa.Column(sa.Integer, nullable=False)
    kind = sa.Column(sa.String(16), nullable=False)
    auth = sa.Column(sa.String(64), unique=True)
    camera = sa.Column(sa.String(64), unique=True)
    expires = sa.Column(sa.DateTime, nullable=False)
    completed = sa.Column(sa.DateTime)
    payload = sa.Column(sa.JSON)
    departure_id = sa.Column(sa.Integer, sa.ForeignKey("fleet_controls.id"), unique=True)

class Photo(Base):
    __tablename__ = "fleet_photos"
    __table_args__ = (sa.UniqueConstraint("control_id", "slot"), {"sqlite_autoincrement": True})
    id = pk()
    control_id = ref("fleet_controls")
    slot = sa.Column(sa.String(16), nullable=False)
    content = sa.Column(sa.LargeBinary, nullable=False)

class Change(Base):
    __tablename__ = "fleet_changes"
    id = pk()
    vehicle_id = ref("fleet_vehicles")
    actor = sa.Column(sa.String, nullable=False)
    at = sa.Column(sa.DateTime, nullable=False)
    snapshot = sa.Column(sa.JSON, nullable=False)
