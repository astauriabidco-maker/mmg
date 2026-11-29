"""Authenticated workshop tracking API. No legacy launch or stock operation."""
import logging
from datetime import datetime

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import Response
from pydantic import BaseModel, ConfigDict, Field, StrictBool, StrictInt, field_validator, model_validator
from sqlalchemy.exc import IntegrityError, OperationalError
from sqlalchemy.orm import Session

from ..core.security import get_current_user
from ..core.websocket import manager
from ..database import get_db
from .. import models
from ..services import workshop_execution as service

router = APIRouter(prefix="/v2/workshop", tags=["workshop"])
logger = logging.getLogger(__name__)
def view(db: Session = Depends(get_db), current_user: dict = Depends(get_current_user)):
    user = service.actor(db, current_user)
    service.require(db, user, "PROD_VIEW", "SALES_EDIT", "planning:assign", "PROD_EDIT")
    return current_user


class Request(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True, allow_inf_nan=False)


class OrderPatch(Request):
    priority: StrictInt | None = Field(default=None, ge=0, le=100)
    due_date: str | None = Field(default=None, max_length=40)
    notes: str | None = Field(default=None, max_length=20000)
    expected_revision: StrictInt = Field(ge=1)

    @field_validator("due_date")
    @classmethod
    def valid_date(cls, v):
        if v is not None:
            datetime.fromisoformat(v.replace("Z", "+00:00"))
        return v

    @model_validator(mode="after")
    def nonnull_priority(self):
        if "priority" in self.model_fields_set and self.priority is None:
            raise ValueError("priority ne peut pas être null")
        return self


class BureauDocumentChecks(Request):
    authorized: StrictBool = False
    version_checked: StrictBool = False
    counts_checked: StrictBool = False


class BureauPositionChecks(Request):
    quantity: StrictBool = False
    dimensions: StrictBool = False
    configuration: StrictBool = False
    visual: StrictBool = False
    opening: StrictBool = False
    accessories: StrictBool = False
    atelier_text: StrictBool = False


class AtelierCrop(Request):
    left: StrictInt = Field(default=0, ge=0, le=95)
    top: StrictInt = Field(default=0, ge=0, le=95)
    right: StrictInt = Field(default=0, ge=0, le=95)
    bottom: StrictInt = Field(default=0, ge=0, le=95)

    @model_validator(mode="after")
    def usable_area(self):
        if self.left + self.right > 95 or self.top + self.bottom > 95:
            raise ValueError("Conserver au moins 5 % de la largeur et de la hauteur du visuel")
        return self


class AtelierVisualSelection(Request):
    position_id: StrictInt = Field(gt=0)
    crop: AtelierCrop | None


class AtelierVisualReview(Request):
    expected_revision: StrictInt = Field(ge=1)
    selections: list[AtelierVisualSelection] = Field(min_length=1, max_length=500)


class BureauPositionReview(Request):
    reference: str = Field(min_length=1, max_length=100)
    checks: BureauPositionChecks = Field(default_factory=BureauPositionChecks)
    opening: str = Field(default="", max_length=1000)
    technical_document: str = Field(default="", max_length=2000)
    accessory_preparation: str = Field(default="", max_length=4000)
    resolution: str = Field(default="", max_length=4000)
    atelier_crop: AtelierCrop | None = None


class BureauReview(Request):
    document: BureauDocumentChecks = Field(default_factory=BureauDocumentChecks)
    document_resolution: str = Field(default="", max_length=4000)
    positions: list[BureauPositionReview] = Field(default_factory=list, max_length=500)


class BureauPositionSpec(Request):
    id: StrictInt = Field(gt=0)
    quantity: StrictInt = Field(ge=1, le=1000000)
    width: float | None = Field(default=None, gt=0, le=1000000)
    height: float | None = Field(default=None, gt=0, le=1000000)
    color: str | None = Field(default=None, max_length=500)
    system_type: str | None = Field(default=None, max_length=500)
    notes: str | None = Field(default=None, max_length=4000)


class BureauReviewAction(Request):
    expected_revision: StrictInt = Field(ge=1)
    review: BureauReview
    position_specs: list[BureauPositionSpec] | None = Field(default=None, max_length=500)


class BureauTransmitAction(BureauReviewAction):
    authorized_and_visuals_checked: StrictBool


class Assignment(Request):
    participant_usernames: list[str] = Field(default_factory=list, max_length=20)
    autonomous_allowed: StrictBool = False
    assigned_to: str | None = Field(default=None, min_length=1, max_length=200)
    team: str | None = Field(default=None, min_length=1, max_length=200)
    priority: StrictInt | None = Field(default=None, ge=0, le=100)
    estimated_minutes: float | None = Field(default=None, ge=0, le=1000000)

    @model_validator(mode="after")
    def nonnull_priority(self):
        if "priority" in self.model_fields_set and self.priority is None:
            raise ValueError("priority ne peut pas être null")
        return self


class Action(Request):
    request_id: str = Field(min_length=1, max_length=128)


class ReasonAction(Action):
    reason: str = Field(min_length=1, max_length=4000)


class CompleteAction(Action):
    quantity: StrictInt = Field(ge=0, le=1000000)
    scrap_quantity: StrictInt = Field(default=0, ge=0, le=1000000)
    scrap_reason: str | None = Field(default=None, max_length=4000)

    @model_validator(mode="after")
    def production_report(self):
        if self.quantity + self.scrap_quantity <= 0:
            raise ValueError("Déclarez au moins une pièce bonne ou un rebut")
        if self.scrap_quantity and not self.scrap_reason:
            raise ValueError("Motif de rebut requis")
        return self


class MachineAction(Action):
    machine_name: str = Field(min_length=1, max_length=120)


async def mutate(db, call):
    try:
        result = call()
        db.commit()
    except (IntegrityError, OperationalError):
        db.rollback()
        raise HTTPException(409, "Modification concurrente : réessayez avec le même request_id")
    except Exception:
        db.rollback()
        raise
    # A notification failure must never turn a committed action into an HTTP failure.
    try:
        await manager.broadcast("refresh")
    except Exception:
        logger.warning("Workshop refresh notification failed after commit", exc_info=True)
    return result


@router.get("/orders")
def orders(db: Session = Depends(get_db), current_user: dict = Depends(view)):
    return service.list_orders(db, current_user)


@router.get("/orders/{order_id}")
def order(order_id: int, bureau: bool = False, db: Session = Depends(get_db), current_user: dict = Depends(view)):
    return service.get_workshop_order(db, order_id, current_user, bureau=bureau)


@router.get("/tasks")
def tasks(mine: bool = True, db: Session = Depends(get_db), current_user: dict = Depends(view)):
    return service.list_tasks(db, current_user, mine=mine)


@router.get("/positions/{position_id}/visual")
def atelier_visual(position_id: int, db: Session = Depends(get_db), current_user: dict = Depends(view)):
    user = service.actor(db, current_user)
    position = db.get(models.Order, position_id)
    if position is None or position.workshop_batch is None:
        raise HTTPException(404, "Visuel atelier introuvable.")
    if not service.dispatcher(db, user):
        stations = service.station_codes(user)
        if not any(task.station in stations and service.own_task(user, task) for task in service.operations(db, position_id)):
            raise HTTPException(403, "Visuel réservé à votre affectation.")
    selection = service.atelier_visual_selection(position)
    if selection is None:
        raise HTTPException(404, "Aucun visuel approuvé pour l’atelier.")
    source_id, index, margins = selection
    from .v2_workshop_imports import VISUAL_HEADERS, source_visual_path
    from ..services.workshop_pdf_import import render_atelier_crop, render_technical_crop, resolve_preview
    if "rect" in margins:
        content = render_technical_crop(resolve_preview(source_id)["source_path"], margins)
    else:
        content = render_atelier_crop(source_visual_path(source_id, index), AtelierCrop.model_validate(margins).model_dump())
    return Response(content, media_type="image/png", headers=VISUAL_HEADERS)


@router.get("/orders/{order_id}/bureau-assessment")
def bureau_assessment(order_id: int, db: Session = Depends(get_db), current_user: dict = Depends(view)):
    return service.get_exception_assessment(db, order_id, current_user)


@router.post("/orders/{order_id}/bureau-transmit")
async def bureau_transmit(order_id: int, payload: BureauTransmitAction, db: Session = Depends(get_db), current_user: dict = Depends(view)):
    if not payload.authorized_and_visuals_checked:
        raise HTTPException(422, "Confirmez l’autorisation de fabrication et la confidentialité des visuels.")
    def transmit():
        service.review_bureau_order(db, order_id, payload.model_dump(), current_user, by_exceptions=True)
        return service.release_order(db, order_id, current_user)
    return await mutate(db, transmit)


@router.patch("/orders/{order_id}/atelier-visuals")
async def review_released_visuals(order_id: int, payload: AtelierVisualReview, db: Session = Depends(get_db),
                                  current_user: dict = Depends(view)):
    return await mutate(db, lambda: service.review_released_visuals(db, order_id, payload.model_dump(), current_user))


@router.get("/resources")
def resources(db: Session = Depends(get_db), current_user: dict = Depends(view)):
    return service.resources(db, current_user)


@router.patch("/orders/{order_id}")
async def patch_order(order_id: int, payload: OrderPatch, db: Session = Depends(get_db),
                      current_user: dict = Depends(view)):
    return await mutate(db, lambda: service.update_order(
        db, order_id, payload.model_dump(exclude_unset=True), current_user))


@router.post("/orders/{order_id}/release")
async def release(order_id: int, db: Session = Depends(get_db), current_user: dict = Depends(view)):
    return await mutate(db, lambda: service.release_order(db, order_id, current_user))


@router.patch("/tasks/{task_id}/assign")
async def assign(task_id: int, payload: Assignment, db: Session = Depends(get_db),
                 current_user: dict = Depends(view)):
    return await mutate(db, lambda: service.assign_task(
        db, task_id, payload.model_dump(exclude_unset=True), current_user))


@router.post("/tasks/{task_id}/start")
async def start(task_id: int, payload: Action, db: Session = Depends(get_db),
                current_user: dict = Depends(view)):
    return await mutate(db, lambda: service.execute_task(db, task_id, "start", payload.model_dump(), current_user))


@router.post("/tasks/{task_id}/pause")
async def pause(task_id: int, payload: ReasonAction, db: Session = Depends(get_db),
                current_user: dict = Depends(view)):
    return await mutate(db, lambda: service.execute_task(db, task_id, "pause", payload.model_dump(), current_user))


@router.post("/tasks/{task_id}/machine-start")
async def machine_start(task_id: int, payload: MachineAction, db: Session = Depends(get_db),
                        current_user: dict = Depends(view)):
    return await mutate(db, lambda: service.execute_task(db, task_id, "machine-start", payload.model_dump(), current_user))


@router.post("/tasks/{task_id}/join")
async def join(task_id: int, payload: Action, db: Session = Depends(get_db),
               current_user: dict = Depends(view)):
    return await mutate(db, lambda: service.execute_task(db, task_id, "join", payload.model_dump(), current_user))


@router.post("/tasks/{task_id}/leave")
async def leave(task_id: int, payload: ReasonAction, db: Session = Depends(get_db),
                current_user: dict = Depends(view)):
    return await mutate(db, lambda: service.execute_task(db, task_id, "leave", payload.model_dump(), current_user))


@router.post("/tasks/{task_id}/machine-stop")
async def machine_stop(task_id: int, payload: Action, db: Session = Depends(get_db),
                       current_user: dict = Depends(view)):
    return await mutate(db, lambda: service.execute_task(db, task_id, "machine-stop", payload.model_dump(), current_user))


@router.post("/tasks/{task_id}/complete")
async def complete(task_id: int, payload: CompleteAction, db: Session = Depends(get_db),
                   current_user: dict = Depends(view)):
    return await mutate(db, lambda: service.execute_task(db, task_id, "complete", payload.model_dump(), current_user))


@router.post("/tasks/{task_id}/issue")
async def issue(task_id: int, payload: ReasonAction, db: Session = Depends(get_db),
                current_user: dict = Depends(view)):
    return await mutate(db, lambda: service.execute_task(db, task_id, "issue", payload.model_dump(), current_user))


@router.post("/tasks/{task_id}/unblock")
async def unblock(task_id: int, payload: ReasonAction, db: Session = Depends(get_db),
                  current_user: dict = Depends(view)):
    return await mutate(db, lambda: service.unblock_task(db, task_id, payload.model_dump(), current_user))


@router.post("/tasks/{task_id}/timer-stop")
async def timer_stop(task_id: int, payload: ReasonAction, db: Session = Depends(get_db),
                     current_user: dict = Depends(view)):
    return await mutate(db, lambda: service.stop_forgotten_timer(db, task_id, payload.model_dump(), current_user))


@router.post("/orders/{order_id}/bureau-review")
async def bureau_review(order_id: int, payload: BureauReviewAction, db: Session = Depends(get_db),
                        current_user: dict = Depends(view)):
    return await mutate(db, lambda: service.review_bureau_order(db, order_id, payload.model_dump(), current_user))
