"""Supplier treatment of MMG pieces. Custody changes never create stock."""
from sqlalchemy import (Column, Integer, ForeignKey, String, DateTime, Date, Numeric,
                        CheckConstraint, UniqueConstraint)
from .database import Base


class Treatment(Base):
    __tablename__ = "workshop_subcontracts"
    id = Column(Integer, primary_key=True)
    batch_id = Column(Integer, ForeignKey("workshop_batches.id"), nullable=False, index=True)
    material = Column(String(32), nullable=False)
    service = Column(String(80), nullable=False)
    specification = Column(String(320), nullable=False)
    state = Column(String(16), nullable=False)
    supplier_id = Column(Integer, ForeignKey("suppliers.id"))
    expected = Column(Date)
    cost_ht = Column(Numeric(14, 2))
    invoice_line_id = Column(Integer, ForeignKey("supplier_invoice_lines.id"), unique=True)


class TreatmentLine(Base):
    __tablename__ = "workshop_subcontract_lines"
    id = Column(Integer, primary_key=True)
    job_id = Column(Integer, ForeignKey("workshop_subcontracts.id"), nullable=False, index=True)
    position_id = Column(Integer, ForeignKey("orders.id"), nullable=False, index=True)
    # A rejected request must not pin an obsolete route. Preserve its station label for audit.
    task_id = Column(Integer, nullable=False, index=True)
    station = Column(String(200), nullable=False)
    quantity = Column(Integer, nullable=False)
    outside = Column(Integer, nullable=False, default=0)
    inspection = Column(Integer, nullable=False, default=0)
    accepted = Column(Integer, nullable=False, default=0)
    rejected = Column(Integer, nullable=False, default=0)
    rework = Column(Integer, nullable=False, default=0)
    __table_args__ = (
        UniqueConstraint("job_id", "position_id"),
        CheckConstraint("quantity > 0 AND outside >= 0 AND inspection >= 0 AND accepted >= 0 "
                        "AND rejected >= 0 AND rework >= 0 AND "
                        "outside + inspection + accepted + rejected + rework <= quantity",
                        name="ck_subcontract_quantities"),
    )


class TreatmentEvent(Base):
    __tablename__ = "workshop_subcontract_events"
    id = Column(Integer, primary_key=True)
    job_id = Column(Integer, ForeignKey("workshop_subcontracts.id"), nullable=False, index=True)
    line_id = Column(Integer, ForeignKey("workshop_subcontract_lines.id"))
    request_id = Column(String(36), nullable=False, unique=True)
    fingerprint = Column(String(64), nullable=False)
    action = Column(String(20), nullable=False)
    actor = Column(String(200), nullable=False)
    at = Column(DateTime, nullable=False)
    document = Column(String(100))
    note = Column(String(320))
    quantity = Column(Integer)
    __table_args__ = (UniqueConstraint("job_id", "line_id", "action", "document",
                                       name="uq_subcontract_line_document"),)
