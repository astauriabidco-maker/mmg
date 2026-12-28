"""Workshop requests and controlled returns of externally treated pieces."""
from datetime import date
from typing import Annotated, Literal, Union
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, ConfigDict, Field, StringConstraints
from sqlalchemy.exc import IntegrityError, OperationalError
from sqlalchemy.orm import Session

from ..core.security import get_workshop_dispatch_user
from ..database import get_db
from ..services import workshop_execution as w, workshop_subcontract as service
from .v2_workshop import select_workshop

router = APIRouter(prefix="/v2/workshop/orders", tags=["Sous-traitance"],
                   dependencies=[Depends(select_workshop)])
Positive = Annotated[int, Field(gt=0, strict=True)]
Note = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=320)]
Document = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)]


class Form(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Action(Form):
    request_id: UUID
    expected_revision: Positive


class Selection(Form):
    task_id: Positive
    quantity: Positive


class Request(Action):
    action: Literal["request"]
    service: Note
    specification: Note
    lines: list[Selection] = Field(min_length=1, max_length=300)


class Decision(Action):
    job_id: Positive


class Approve(Decision):
    action: Literal["approve"]
    expected: date
    supplier_id: Positive
    cost_ht: Annotated[str, StringConstraints(pattern=r"^[0-9]{1,12}([.][0-9]{1,2})?$")]


class Refuse(Decision):
    action: Literal["refuse"]
    note: Note


class Send(Decision):
    action: Literal["send"]
    document: Document
    expected: date | None = None


class Invoice(Decision):
    action: Literal["invoice"]
    invoice_line_id: Positive


class Movement(Decision):
    line_id: Positive
    quantity: Positive


class Receipt(Movement):
    action: Literal["receive", "resend"]
    document: Document
    expected: date | None = None


class Issue(Movement):
    action: Literal["reject", "rework"]
    note: Note


class Accept(Movement):
    action: Literal["accept"]


Command = Annotated[Union[Request, Approve, Refuse, Send, Invoice, Receipt, Issue, Accept],
                    Field(discriminator="action")]


@router.get("/{order_id}/subcontract")
def details(order_id: int, response: Response, db: Session = Depends(get_db),
            identity=Depends(get_workshop_dispatch_user)):
    response.headers["Cache-Control"] = "no-store"
    return service.view(db, w.batch_by_id(db, order_id), identity)


@router.post("/{order_id}/subcontract")
def record(order_id: int, body: Command, db: Session = Depends(get_db),
           identity=Depends(get_workshop_dispatch_user)):
    try:
        data = body.model_dump()
        data["request_id"] = str(data["request_id"])
        result = service.change(db, order_id, identity, data)
        db.commit()
        return result
    except (IntegrityError, OperationalError) as error:
        db.rollback()
        raise HTTPException(409, "Modification concurrente. Actualisez le dossier.") from error
    except HTTPException:
        db.rollback()
        raise
