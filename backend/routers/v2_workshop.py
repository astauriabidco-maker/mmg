"""Authenticated workshop tracking API. No legacy launch or stock operation."""
import logging
from datetime import date, datetime
from hashlib import sha256
from typing import Literal

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import Response
from pydantic import BaseModel, ConfigDict, Field, StrictBool, StrictInt, field_validator, model_validator
from sqlalchemy.exc import IntegrityError, OperationalError
from sqlalchemy.orm import Session

from ..core.security import PIN_LEAD_ROLES, get_current_user, get_workshop_dispatch_user, get_workshop_operator_user
from ..core.uploads import MAX_UPLOAD_BYTES, validate_content_type
from ..core.websocket import manager
from ..database import get_db
from .. import models
from ..services import workshop_goals as goals
from ..services import workshop_execution as service
from ..services import workshop_technical_documents as documents
from ..services import workshop_operator_sheets as operator_sheets
from ..services.workshop_materials import WorkshopMaterial

async def select_workshop(atelier_chef: Literal["VOLET_ROULANT"] | None = None):
    token = service.requested_workshop.set(atelier_chef)
    try:
        yield
    finally:
        service.requested_workshop.reset(token)


router = APIRouter(prefix="/v2/workshop", tags=["workshop"], dependencies=[Depends(select_workshop)])
logger = logging.getLogger(__name__)
def view(db: Session = Depends(get_db), current_user: dict = Depends(get_current_user)):
    user = service.actor(db, current_user)
    service.require(db, user, "PROD_VIEW", "SALES_EDIT", "planning:assign", "PROD_EDIT")
    return current_user


def dispatch_view(db: Session = Depends(get_db), current_user: dict = Depends(get_workshop_dispatch_user)):
    user = service.actor(db, current_user)
    if not service.production_scope(user):
        service.require(db, user, "PROD_VIEW", "SALES_EDIT", "planning:assign", "PROD_EDIT")
    return current_user


def operator_view(db: Session = Depends(get_db), current_user: dict = Depends(get_workshop_operator_user)):
    user = service.actor(db, current_user)
    service.require_operator(db, user, "PROD_VIEW", "SALES_EDIT", "planning:assign", "PROD_EDIT")
    return current_user


def visual_view(db: Session = Depends(get_db), current_user: dict = Depends(get_workshop_operator_user)):
    if current_user.get("role") in PIN_LEAD_ROLES:
        if current_user.get("kiosk") and current_user.get("workshop_assignment") is not True:
            raise HTTPException(403, "Cette session ne donne pas accès à la répartition de cet atelier.")
        return dispatch_view(db, current_user)
    return operator_view(db, current_user) if current_user.get("kiosk") else dispatch_view(db, current_user)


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
    crop: AtelierCrop | None = None
    detail_crop: AtelierCrop | None = None


class AtelierVisualReview(Request):
    expected_revision: StrictInt = Field(ge=1)
    selections: list[AtelierVisualSelection] = Field(min_length=1, max_length=500)


class TechnicalOpeningChange(Request):
    position_id: StrictInt = Field(gt=0)
    opening: str = Field(min_length=1, max_length=1000)


class TechnicalRevisionAction(Request):
    expected_revision: StrictInt = Field(ge=1)
    reason: str = Field(min_length=10, max_length=4000)
    positions: list[TechnicalOpeningChange] = Field(min_length=1, max_length=500)


class BureauPositionReview(Request):
    reference: str = Field(min_length=1, max_length=100)
    checks: BureauPositionChecks = Field(default_factory=BureauPositionChecks)
    opening: str = Field(default="", max_length=1000)
    technical_document: str = Field(default="", max_length=2000)
    accessory_preparation: str = Field(default="", max_length=4000)
    resolution: str = Field(default="", max_length=4000)
    atelier_crop: AtelierCrop | None = None
    defer_technical_validation: StrictBool = False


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


class TechnicalClearance(Request):
    expected_revision: StrictInt = Field(ge=1)
    decision: str = Field(min_length=1, max_length=4000)


class PositionAssignment(Request):
    assigned_to: str = Field(min_length=1, max_length=200)
    expected_revision: StrictInt = Field(ge=1)


class OrderAssignment(PositionAssignment):
    material: Literal["ALL"] | WorkshopMaterial = "ALL"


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


class OperatorQuantityShare(Request):
    operator: str = Field(min_length=1, max_length=200)
    quantity: StrictInt = Field(ge=1, le=1000000)


class QuantityAllocation(Action):
    expected_revision: StrictInt = Field(ge=1)
    shares: list[OperatorQuantityShare] = Field(min_length=1, max_length=20)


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
def orders(bureau: bool = False, db: Session = Depends(get_db), current_user: dict = Depends(dispatch_view)):
    return service.list_orders(db, current_user, bureau=bureau)


@router.get("/orders/{order_id}")
def order(order_id: int, bureau: bool = False, db: Session = Depends(get_db), current_user: dict = Depends(view)):
    return service.get_workshop_order(db, order_id, current_user, bureau=bureau)


@router.get("/tasks")
def tasks(mine: bool = True, db: Session = Depends(get_db), current_user: dict = Depends(operator_view)):
    return service.list_tasks(db, current_user, mine=mine)


@router.get("/positions/{position_id}/visual")
def atelier_visual(position_id: int, detail: bool = False, part: operator_sheets.SheetPart | None = None, db: Session = Depends(get_db), current_user: dict = Depends(visual_view)):
    user = service.actor(db, current_user)
    position = db.get(models.Order, position_id)
    if position is None or position.workshop_batch is None:
        raise HTTPException(404, "Visuel atelier introuvable.")
    scope = service.production_scope(user)
    if scope and (not current_user.get("kiosk") or current_user.get("workshop_assignment") is True):
        if not service.position_in_workshop(position, scope):
            raise HTTPException(404, "Visuel atelier introuvable.")
    elif not service.dispatcher(db, user):
        if not any(service.can_work_task(user, task) for task in service.operations(db, position_id)):
            raise HTTPException(403, "Visuel réservé à votre affectation.")
    from .v2_workshop_imports import VISUAL_HEADERS, source_visual_path
    if part is not None:
        sheet = service.approved_operator_sheet(position)
        if sheet is None:
            raise HTTPException(404, "Aucune fiche enrichie approuvée pour l’atelier.")
        content = operator_sheets.render_crop(position, sheet, part)
        return Response(content, media_type="image/png", headers=VISUAL_HEADERS)
    selection = service.atelier_visual_selection(position, detail=detail)
    if selection is None:
        raise HTTPException(404, "Aucun visuel approuvé pour l’atelier.")
    source_id, index, margins = selection
    from ..services.workshop_pdf_import import render_atelier_crop, render_technical_crop, resolve_preview
    if "rect" in margins:
        content = render_technical_crop(resolve_preview(source_id)["source_path"], margins)
    else:
        content = render_atelier_crop(source_visual_path(source_id, index), AtelierCrop.model_validate(margins).model_dump())
    return Response(content, media_type="image/png", headers=VISUAL_HEADERS)


@router.post("/orders/{order_id}/positions/{position_id}/operator-sheet/preview/{part}")
def preview_operator_sheet(order_id: int, position_id: int, part: operator_sheets.SheetPart,
                           draft: operator_sheets.SheetDraft, db: Session = Depends(get_db),
                           current_user: dict = Depends(view)):
    from .v2_workshop_imports import VISUAL_HEADERS
    content = operator_sheets.preview(db, order_id, position_id, draft.model_dump(), part, current_user)
    return Response(content, media_type="image/png", headers=VISUAL_HEADERS)


@router.patch("/orders/{order_id}/positions/{position_id}/operator-sheet")
async def publish_operator_sheet(order_id: int, position_id: int, payload: operator_sheets.SheetPublication,
                                 db: Session = Depends(get_db), current_user: dict = Depends(view)):
    return await mutate(db, lambda: operator_sheets.publish(db, order_id, position_id, payload.model_dump(), current_user))


class TechnicalSourcePage(Request):
    page: StrictInt = Field(ge=1)
    left: float = Field(default=0, ge=0, le=95)
    top: float = Field(default=0, ge=0, le=95)
    right: float = Field(default=0, ge=0, le=95)
    bottom: float = Field(default=0, ge=0, le=95)

    @model_validator(mode="after")
    def usable_area(self):
        if self.left + self.right > 95 or self.top + self.bottom > 95:
            raise ValueError("Conservez au moins 5 % de chaque dimension du plan.")
        return self


class TechnicalSourceSheet(Request):
    title: str = Field(min_length=1, max_length=120)
    version: str = Field(min_length=1, max_length=40)
    position_id: StrictInt | None = Field(default=None, gt=0)
    pages: list[TechnicalSourcePage] = Field(min_length=1, max_length=documents.MAX_PAGES)

    @model_validator(mode="after")
    def unique_pages(self):
        if len({page.page for page in self.pages}) != len(self.pages):
            raise ValueError("Sélectionnez chaque page une seule fois.")
        return self


class TechnicalDocumentReview(Request):
    action: Literal["approve", "withdraw"]
    confirmed_safe: StrictBool = False


def technical_pdf_response(content, document_id):
    return Response(content, media_type="application/pdf", headers={
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
        "Content-Disposition": f'inline; filename="fiche-technique-{document_id}.pdf"',
    })


@router.get("/orders/{order_id}/technical-documents")
def technical_documents(order_id: int, db: Session = Depends(get_db), current_user: dict = Depends(view)):
    return documents.list_for_office(db, order_id, current_user)


@router.post("/orders/{order_id}/technical-documents", status_code=201)
async def upload_technical_document(
    order_id: int, file: UploadFile = File(...),
    title: str = Form(..., min_length=1, max_length=120),
    version: str = Form(..., min_length=1, max_length=40),
    position_id: int | None = Form(None, gt=0),
    db: Session = Depends(get_db), current_user: dict = Depends(view),
):
    user = documents.office_user(db, current_user)
    title, version = title.strip(), version.strip()
    if not title or not version:
        raise HTTPException(422, "Renseignez le titre technique et la version.")
    if not (file.filename or "").lower().endswith(".pdf"):
        raise HTTPException(422, "Seuls les fichiers PDF sont acceptés.")
    validate_content_type(file.content_type, ".pdf")
    content = await file.read(MAX_UPLOAD_BYTES + 1)
    if len(content) > MAX_UPLOAD_BYTES:
        raise HTTPException(413, "Fichier trop volumineux (maximum 10 Mo).")
    rendered = await run_in_threadpool(documents.make_static_pdf, content)
    return await mutate(db, lambda: documents.add(
        db, order_id, position_id, title, version, sha256(content).hexdigest(), rendered, user))


@router.get("/orders/{order_id}/technical-document-source")
def technical_document_source(order_id: int, db: Session = Depends(get_db), current_user: dict = Depends(view)):
    documents.office_user(db, current_user)
    batch = service.batch_by_id(db, order_id)
    return documents.source_selection(batch.source_id, [(p.id, p.position_reference) for p in batch.positions])


@router.post("/orders/{order_id}/technical-documents/from-source", status_code=201)
async def create_technical_document_from_source(
    order_id: int, payload: TechnicalSourceSheet, db: Session = Depends(get_db), current_user: dict = Depends(view),
):
    user = documents.office_user(db, current_user)
    batch = service.batch_by_id(db, order_id)
    selected = [page.model_dump() for page in payload.pages]
    rendered = await run_in_threadpool(
        documents.render_source_selection, batch.source_id, selected, batch.client_name, batch.reference)
    source_digest = service.digest([batch.source_id, selected])
    return await mutate(db, lambda: documents.add(
        db, order_id, payload.position_id, payload.title, payload.version, source_digest, rendered, user))


@router.get("/orders/{order_id}/technical-documents/{document_id}")
def preview_technical_document(order_id: int, document_id: int, db: Session = Depends(get_db),
                               current_user: dict = Depends(view)):
    return technical_pdf_response(documents.preview(db, order_id, document_id, current_user), document_id)


@router.patch("/orders/{order_id}/technical-documents/{document_id}")
async def review_technical_document(order_id: int, document_id: int, payload: TechnicalDocumentReview,
                                    db: Session = Depends(get_db), current_user: dict = Depends(view)):
    return await mutate(db, lambda: documents.review(
        db, order_id, document_id, payload.action, payload.confirmed_safe, current_user))


@router.get("/positions/{position_id}/technical-documents")
def position_technical_documents(position_id: int, db: Session = Depends(get_db), current_user: dict = Depends(operator_view)):
    return documents.list_for_position(db, position_id, current_user)


@router.get("/positions/{position_id}/technical-documents/{document_id}")
def open_technical_document(position_id: int, document_id: int, db: Session = Depends(get_db),
                            current_user: dict = Depends(operator_view)):
    return technical_pdf_response(documents.open_published(db, position_id, document_id, current_user), document_id)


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


@router.post("/positions/{position_id}/technical-clearance")
async def clear_position_technical_hold(position_id: int, payload: TechnicalClearance,
                                        db: Session = Depends(get_db), current_user: dict = Depends(view)):
    return await mutate(db, lambda: service.clear_position_technical_hold(
        db, position_id, payload.model_dump(), current_user))


@router.patch("/orders/{order_id}/atelier-visuals")
async def review_released_visuals(order_id: int, payload: AtelierVisualReview, db: Session = Depends(get_db),
                                  current_user: dict = Depends(view)):
    data = {"expected_revision": payload.expected_revision, "selections": []}
    for item in payload.selections:
        selection = {"position_id": item.position_id}
        for field in ("crop", "detail_crop"):
            if field in item.model_fields_set:
                crop = getattr(item, field)
                selection[field] = crop.model_dump() if crop is not None else None
        data["selections"].append(selection)
    return await mutate(db, lambda: service.review_released_visuals(db, order_id, data, current_user))


@router.get("/resources")
def resources(db: Session = Depends(get_db), current_user: dict = Depends(dispatch_view)):
    return service.resources(db, current_user)


@router.patch("/orders/{order_id}")
async def patch_order(order_id: int, payload: OrderPatch, db: Session = Depends(get_db),
                      current_user: dict = Depends(view)):
    return await mutate(db, lambda: service.update_order(
        db, order_id, payload.model_dump(exclude_unset=True), current_user))


@router.post("/orders/{order_id}/release")
async def release(order_id: int, db: Session = Depends(get_db), current_user: dict = Depends(view)):
    return await mutate(db, lambda: service.release_order(db, order_id, current_user))


class TaskSelection(PositionAssignment):
    task_ids: list[StrictInt] = Field(min_length=1, max_length=2000)
    material: WorkshopMaterial


@router.post("/orders/{order_id}/selection-preview")
def preview_selection(order_id: int, payload: TaskSelection, db: Session = Depends(get_db),
                      current_user: dict = Depends(dispatch_view)):
    return service.order_assignment_plan(
        db, order_id, payload.assigned_to, payload.expected_revision, payload.material,
        current_user, task_ids=payload.task_ids)[0]


@router.patch("/orders/{order_id}/assign-selection")
async def assign_selection(order_id: int, payload: TaskSelection, db: Session = Depends(get_db),
                           current_user: dict = Depends(dispatch_view)):
    return await mutate(db, lambda: service.assign_order(
        db, order_id, payload.assigned_to, payload.expected_revision, payload.material,
        current_user, task_ids=payload.task_ids))


@router.post("/orders/{order_id}/assignment-preview")
def preview_order_assignment(order_id: int, payload: OrderAssignment, db: Session = Depends(get_db),
                             current_user: dict = Depends(dispatch_view)):
    return service.preview_order_assignment(db, order_id, payload.assigned_to, payload.expected_revision,
                                            payload.material, current_user)


@router.patch("/orders/{order_id}/assign")
async def assign_order(order_id: int, payload: OrderAssignment, db: Session = Depends(get_db),
                       current_user: dict = Depends(dispatch_view)):
    return await mutate(db, lambda: service.assign_order(
        db, order_id, payload.assigned_to, payload.expected_revision, payload.material, current_user))


@router.patch("/positions/{position_id}/assign")
async def assign_position(position_id: int, payload: PositionAssignment, db: Session = Depends(get_db),
                          current_user: dict = Depends(dispatch_view)):
    return await mutate(db, lambda: service.assign_position(
        db, position_id, payload.assigned_to, payload.expected_revision, current_user))


@router.patch("/tasks/{task_id}/assign")
async def assign(task_id: int, payload: Assignment, db: Session = Depends(get_db),
                 current_user: dict = Depends(dispatch_view)):
    return await mutate(db, lambda: service.assign_task(
        db, task_id, payload.model_dump(exclude_unset=True), current_user))


@router.patch("/tasks/{task_id}/quantity-shares")
async def assign_quantity_shares(task_id: int, payload: QuantityAllocation, db: Session = Depends(get_db),
                                 current_user: dict = Depends(view)):
    from ..services.workshop_shares import assign_quantities
    return await mutate(db, lambda: assign_quantities(db, task_id, payload.model_dump(), current_user))


@router.post("/tasks/{task_id}/start")
async def start(task_id: int, payload: Action, db: Session = Depends(get_db),
                current_user: dict = Depends(operator_view)):
    return await mutate(db, lambda: service.execute_task(db, task_id, "start", payload.model_dump(), current_user))


@router.post("/tasks/{task_id}/pause")
async def pause(task_id: int, payload: ReasonAction, db: Session = Depends(get_db),
                current_user: dict = Depends(operator_view)):
    return await mutate(db, lambda: service.execute_task(db, task_id, "pause", payload.model_dump(), current_user))


@router.post("/tasks/{task_id}/machine-start")
async def machine_start(task_id: int, payload: MachineAction, db: Session = Depends(get_db),
                        current_user: dict = Depends(operator_view)):
    return await mutate(db, lambda: service.execute_task(db, task_id, "machine-start", payload.model_dump(), current_user))


@router.post("/tasks/{task_id}/join")
async def join(task_id: int, payload: Action, db: Session = Depends(get_db),
               current_user: dict = Depends(operator_view)):
    return await mutate(db, lambda: service.execute_task(db, task_id, "join", payload.model_dump(), current_user))


@router.post("/tasks/{task_id}/leave")
async def leave(task_id: int, payload: ReasonAction, db: Session = Depends(get_db),
                current_user: dict = Depends(operator_view)):
    return await mutate(db, lambda: service.execute_task(db, task_id, "leave", payload.model_dump(), current_user))


@router.post("/tasks/{task_id}/machine-stop")
async def machine_stop(task_id: int, payload: Action, db: Session = Depends(get_db),
                       current_user: dict = Depends(operator_view)):
    return await mutate(db, lambda: service.execute_task(db, task_id, "machine-stop", payload.model_dump(), current_user))


@router.post("/tasks/{task_id}/complete")
async def complete(task_id: int, payload: CompleteAction, db: Session = Depends(get_db),
                   current_user: dict = Depends(operator_view)):
    return await mutate(db, lambda: service.execute_task(db, task_id, "complete", payload.model_dump(), current_user))


@router.post("/tasks/{task_id}/issue")
async def issue(task_id: int, payload: ReasonAction, db: Session = Depends(get_db),
                current_user: dict = Depends(operator_view)):
    return await mutate(db, lambda: service.execute_task(db, task_id, "issue", payload.model_dump(), current_user))


@router.post("/tasks/{task_id}/block")
async def block(task_id: int, payload: ReasonAction, db: Session = Depends(get_db),
                current_user: dict = Depends(view)):
    return await mutate(db, lambda: service.block_task(db, task_id, payload.model_dump(), current_user))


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


@router.post("/orders/{order_id}/technical-revision")
async def technical_revision(order_id: int, payload: TechnicalRevisionAction, db: Session = Depends(get_db),
                             current_user: dict = Depends(view)):
    return await mutate(db, lambda: service.revise_transmitted_openings(db, order_id, payload.model_dump(), current_user))


class ProductionGoal(Request):
    request_id: str = Field(min_length=1, max_length=128)
    label: str = Field(min_length=1, max_length=120)
    operator: str = Field(min_length=1, max_length=200)
    station: str = Field(min_length=1, max_length=120)
    position_ids: list[StrictInt] = Field(min_length=1, max_length=1000)
    target_quantity: StrictInt = Field(ge=1, le=1000000)
    starts_on: date = Field(le=date(9999, 12, 24))
    period: Literal["day", "week"]


@router.get("/bureau-production")
def bureau_production(db: Session = Depends(get_db), current_user: dict = Depends(view)):
    return goals.office_production(db, current_user)


@router.get("/production-goals")
def production_goals(db: Session = Depends(get_db), current_user: dict = Depends(operator_view)):
    return goals.list_goals(db, current_user)


@router.post("/production-goals", status_code=201)
async def create_production_goal(payload: ProductionGoal, db: Session = Depends(get_db), current_user: dict = Depends(view)):
    return await mutate(db, lambda: {"id": goals.create(db, payload.model_dump(), current_user)})


@router.post("/production-goals/{goal_id}/archive")
async def archive_production_goal(goal_id: int, db: Session = Depends(get_db), current_user: dict = Depends(view)):
    return await mutate(db, lambda: goals.archive(db, goal_id, current_user))


# New station-scoped operations leave legacy individual routes unchanged.
class StationSelection(Request):
    task_ids: list[StrictInt] = Field(min_length=1, max_length=200)
    station: str = Field(min_length=1, max_length=100)
    assigned_to: str = Field(min_length=1, max_length=200)
    expected_revision: StrictInt = Field(ge=1)

class StationAssignment(StationSelection):
    request_id: str = Field(min_length=1, max_length=128)

class LotStart(Action):
    task_ids: list[StrictInt] = Field(min_length=1, max_length=200)

class LotFinish(Action):
    lot_id: str = Field(min_length=1, max_length=128)
    rows: list[dict] = Field(default_factory=list, max_length=200)
    reason: str | None = Field(default=None, max_length=4000)
    task_id: StrictInt | None = Field(default=None, ge=1)

from ..services import workshop_lots

@router.post("/orders/{order_id}/station-assignment-preview")
def preview_station_lot(order_id: int, payload: StationSelection, db: Session = Depends(get_db), current_user: dict = Depends(dispatch_view)):
    return workshop_lots.assignment_plan(db, order_id, payload.model_dump(), current_user)[0]

@router.patch("/orders/{order_id}/station-assignment")
async def assign_station_lot(order_id: int, payload: StationAssignment, db: Session = Depends(get_db), current_user: dict = Depends(dispatch_view)):
    return await mutate(db, lambda: workshop_lots.assign(db, order_id, payload.model_dump(), current_user))

@router.post("/task-lots/start")
async def start_station_lot(payload: LotStart, db: Session = Depends(get_db), current_user: dict = Depends(operator_view)):
    return await mutate(db, lambda: workshop_lots.start(db, payload.model_dump(), current_user))

@router.post("/task-lots/{anchor_id}/{action}")
async def finish_station_lot(anchor_id: int, action: Literal["report", "pause", "issue"], payload: LotFinish,
                            db: Session = Depends(get_db), current_user: dict = Depends(operator_view)):
    return await mutate(db, lambda: workshop_lots.finish(db, anchor_id, action, payload.model_dump(), current_user))


class SupervisionDecision(Action):
    expected_revision: StrictInt = Field(ge=1)
    action: Literal["transfer", "remove", "pause", "resolve", "hold", "send", "approve", "rework", "corrected"]
    position_ids: list[StrictInt] | None = Field(default=None, min_length=1, max_length=1000)
    task_ids: list[StrictInt] = Field(default_factory=list, max_length=1000)
    operator: str | None = Field(default=None, max_length=200)
    note: str | None = Field(default=None, max_length=2000)
    checks: list[str] = Field(default_factory=list, max_length=80)
    quantity: StrictInt | None = Field(default=None, ge=1)
    photo: str | None = Field(default=None, max_length=350000)


@router.post("/orders/{order_id}/supervision")
async def supervise_order(order_id: int, payload: SupervisionDecision, db: Session = Depends(get_db),
                          current_user: dict = Depends(dispatch_view)):
    return await mutate(db, lambda: service.supervision.supervise(db, order_id, payload.model_dump(), current_user))


@router.get("/orders/{order_id}/supervision")
def supervision_history(order_id: int, db: Session = Depends(get_db),
                        current_user: dict = Depends(dispatch_view)):
    return service.supervision.history(db, order_id, current_user)

class QualityRule(BaseModel):
    id: str = Field(pattern=r"^[a-zA-Z0-9_-]{1,64}$")
    label: str = Field(min_length=1, max_length=80)
    required: StrictBool
    photo: StrictBool


class QualitySettings(BaseModel):
    revision: StrictInt = Field(ge=0)
    catalog: dict[str, list[QualityRule]]


@router.get("/quality-settings")
def quality_settings(db: Session = Depends(get_db), current_user: dict = Depends(view)):
    return service.quality.office(db, current_user)


@router.put("/quality-settings")
async def update_quality(payload: QualitySettings, db: Session = Depends(get_db), current_user: dict = Depends(view)):
    return await mutate(db, lambda: service.quality.office(db, current_user, payload.model_dump()))


class ReworkAction(Action):
    expected_revision: StrictInt = Field(ge=1)
    action: Literal["start","submit"]
    note: str | None = Field(default=None, max_length=2000)


@router.get("/reworks")
def reworks(db: Session = Depends(get_db), current_user: dict = Depends(operator_view)):
    return service.quality.mine(db, current_user)


@router.post("/orders/{order_id}/rework")
async def rework_action(order_id: int, payload: ReworkAction, db: Session = Depends(get_db),
                        current_user: dict = Depends(operator_view)):
    return await mutate(db, lambda: service.quality.transition(db, order_id, payload.model_dump(), current_user))

class RouteUpdate(BaseModel):
    revision: StrictInt
    positions: dict[int, list[str]]
    confirmations: dict[int, str] | None = None


@router.post("/orders/{order_id}/apply-route")
async def apply_route(order_id: int, payload: RouteUpdate, db: Session = Depends(get_db),
                      current_user: dict = Depends(get_current_user)):
    return await mutate(db, lambda: service.apply_current_route(
        db, order_id, payload.revision, payload.positions, current_user, payload.confirmations))

