"""Source associations only. Amounts, durations and employees stay in their source modules."""
from sqlalchemy import Column, Integer, DateTime, ForeignKey, String, CheckConstraint
from .database import Base


class FleetSource(Base):
    __tablename__ = "fleet_sources"
    id = Column(Integer, primary_key=True)
    vehicle_id = Column(Integer, ForeignKey("fleet_vehicles.id"), nullable=False, index=True)
    activity_id = Column(Integer, ForeignKey("workshop_internal_activities.id"), unique=True)
    invoice_id = Column(Integer, ForeignKey("supplier_invoices.id"), unique=True)
    actor = Column(String(200), nullable=False)
    linked_at = Column(DateTime, nullable=False)
    __table_args__ = (
        CheckConstraint("(activity_id IS NULL) <> (invoice_id IS NULL)", name="ck_fleet_one_source"),
    )


from sqlalchemy import JSON, LargeBinary

class FleetEntry(Base):
    __tablename__ = "fleet_entries"
    id = Column(Integer, primary_key=True)
    vehicle_id = Column(Integer, ForeignKey("fleet_vehicles.id"), nullable=False, index=True)
    request_id = Column(String(36), nullable=False, unique=True)
    receipt_key = Column(String(64), unique=True)
    state = Column(String(16), nullable=False)
    data = Column(JSON, nullable=False)
    attachment = Column(LargeBinary)
    actor = Column(String(200), nullable=False)
    created_at = Column(DateTime, nullable=False)

