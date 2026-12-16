"""Private workshop PDF preview/confirmation. Main registers this router."""
from datetime import date
import math
from typing import Literal

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse, Response
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator
from sqlalchemy.orm import Session
from starlette.concurrency import run_in_threadpool

from .. import models
from ..core.security import get_current_user, roles_have_permission
from ..core.uploads import MAX_UPLOAD_BYTES, validate_content_type
from ..database import get_db
from ..services.workshop_pdf_import import MAX_POSITIONS, bureau_source_facts, create_preview, render_atelier_crop, render_technical_crop, resolve_preview
from ..services.workshop_materials import WorkshopMaterial
from .v2_workshop import AtelierCrop, BureauReview
from ..services.workshop_operator_sheets import SheetPart, render_source_regions
from ..services.workshop_pdf_import import create_manufacturing_preview

router = APIRouter(prefix="/v2/workshop-imports", tags=["Workshop imports"])


def _actor(db, current_user):
    user = db.query(models.User).filter_by(username=current_user.get("sub"), is_active=True).first()
    if not user:
        raise HTTPException(403, "Utilisateur inactif ou inconnu.")
    return user


def _allowed(db, user, *codes):
    return any(roles_have_permission(db, user.role_names, code) for code in codes)


def _editor(db=Depends(get_db), current_user=Depends(get_current_user)):
    user = _actor(db, current_user)
    if not _allowed(db, user, "SALES_EDIT"):
        raise HTTPException(403, "Permission bureau requise : SALES_EDIT.")
    return current_user


class ImportPosition(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    reference: str = Field(min_length=1, max_length=100)
    description: str = Field(default="", max_length=4000)
    instructions: str | None = Field(default=None, max_length=4000)
    quantity: int = Field(ge=1, le=1000000)
    width: float | None = Field(default=None, gt=0, le=1000000, allow_inf_nan=False)
    height: float | None = Field(default=None, gt=0, le=1000000, allow_inf_nan=False)
    material: WorkshopMaterial
    color: str | None = Field(default=None, max_length=500)
    system_type: str | None = Field(default=None, max_length=500)
    position_type: Literal["FABRICATION", "ACCESSORY"] = "FABRICATION"
    notes: str | None = Field(default=None, max_length=4000)
    # These are accepted for contract compatibility but replaced server-side.
    visual_url: str | None = Field(default=None, max_length=2000)
    source_page: int | None = None
    source_position_index: int | None = Field(default=None, ge=0, lt=MAX_POSITIONS)
    warnings: list[str] = Field(default_factory=list, max_length=30)

    @field_validator("quantity", mode="before")
    @classmethod
    def integer_quantity(cls, value):
        if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value) or int(value) != value:
            raise ValueError("Quantité entière strictement positive requise.")
        return int(value)

    @model_validator(mode="after")
    def paired_dimensions(self):
        if (self.width is None) != (self.height is None):
            raise ValueError("Renseigner largeur et hauteur ensemble, ou aucune pour un accessoire.")
        if self.width is None and self.position_type != "ACCESSORY":
            raise ValueError("Confirmer le type Accessoire ou renseigner les dimensions de l'ouvrage.")
        return self


class ConfirmImport(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    source_id: str = Field(pattern=r"^[a-f0-9]{64}$")
    reference: str = Field(min_length=1, max_length=200)
    client_name: str = Field(min_length=1, max_length=300)
    positions: list[ImportPosition] = Field(min_length=1, max_length=MAX_POSITIONS)
    notes: str | None = Field(default=None, max_length=10000)
    priority: int = Field(default=25, ge=0, le=100, strict=True)
    due_date: date | None = None
    bureau_review: BureauReview | None = None


def confirmed_payload(item: ConfirmImport, resolved: dict) -> dict:
    """Pure server-side source binding, also directly testable without a DB.

    An optional source_position_index preserves identity when the bureau removes
    or reorders positions. Without indexes, the original order/count is required.
    """
    originals = resolved["preview"]["positions"]
    explicit_indexes = [p.source_position_index is not None for p in item.positions]
    if any(explicit_indexes) and not all(explicit_indexes):
        raise HTTPException(422, "Index source requis sur toutes les positions réorganisées.")
    if not any(explicit_indexes) and len(item.positions) != len(originals):
        raise HTTPException(422, "Positions sources modifiées : réimporter ou fournir leurs index d'origine.")
    positions, seen, references = [], set(), set()
    manufacturing = resolved.get("manufacturing_sheets")
    if manufacturing and len(item.positions) != len(originals):
        raise HTTPException(422, "Les deux PDF techniques doivent conserver toutes leurs positions.")
    manufacturing_positions = {}
    for offset, position in enumerate(item.positions):
        index = position.source_position_index if position.source_position_index is not None else offset
        if index >= len(originals) or index in seen:
            raise HTTPException(422, "Index de position source inconnu ou répété.")
        seen.add(index)
        if position.reference.casefold() in references:
            raise HTTPException(422, "Les références de positions doivent être uniques.")
        references.add(position.reference.casefold())
        original = originals[index]
        if manufacturing:
            for field in ("reference", "position_type", "quantity", "width", "height", "material", "system_type", "color"):
                if getattr(position, field) != original[field]:
                    raise HTTPException(422, "Les PDF techniques fixent les caractéristiques de la position. Réimportez les PDF corrigés.")
            manufacturing_positions[position.reference] = manufacturing[index]
        data = position.model_dump(exclude={"source_position_index", "warnings"})
        if not data.get("instructions"):
            data.pop("instructions", None)  # Keep legacy confirmation fingerprints stable.
        data["source_position_index"] = index
        # Immutable provenance, independent of any URL or page sent by a browser.
        data["source_page"] = original["source_page"]
        data["visual_url"] = (f"/v2/workshop-imports/{item.source_id}/visual/{index}"
                              if index in resolved["visual_paths"] else None)
        positions.append(data)
    payload = item.model_dump(mode="json", exclude={"positions"})
    payload.update(positions=positions, source_path=resolved["source_path"], bureau_control_required=True,
        bureau_source={"warnings": resolved["preview"].get("warnings", []),
                       "positions": {p["reference"]: {"warnings": p.get("warnings", []), "page": p.get("source_page")} for p in originals}})
    if manufacturing_positions:
        payload["bureau_source"]["manufacturing_positions"] = manufacturing_positions
    instructions = {position["reference"]: position["instructions"] for position in positions if position.get("instructions")}
    if instructions:
        payload["bureau_source"]["instructions"] = instructions
    return payload


@router.post("/preview")
async def preview_import(file: UploadFile = File(...), current_user=Depends(_editor)):
    try:
        if not file.filename or not file.filename.lower().endswith(".pdf"):
            raise HTTPException(400, "Seuls les fichiers PDF sont acceptés.")
        validate_content_type(file.content_type, ".pdf")
        content = bytearray()
        while chunk := await file.read(1024 * 1024):
            if len(content) + len(chunk) > MAX_UPLOAD_BYTES:
                raise HTTPException(413, "Fichier trop volumineux (maximum 10 Mo).")
            content.extend(chunk)
        try:
            return await run_in_threadpool(create_preview, bytes(content), current_user["sub"])
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from exc
    finally:
        await file.close()


async def manufacturing_upload(file):
    if not file.filename or not file.filename.lower().endswith(".pdf"):
        raise HTTPException(400, "Seuls les fichiers PDF sont acceptés.")
    validate_content_type(file.content_type, ".pdf")
    content = bytearray()
    while chunk := await file.read(1024 * 1024):
        if len(content) + len(chunk) > MAX_UPLOAD_BYTES:
            raise HTTPException(413, "Fichier trop volumineux (maximum 10 Mo par PDF).")
        content.extend(chunk)
    return bytes(content)


@router.post("/manufacturing-preview")
async def preview_manufacturing_import(plan: UploadFile = File(...), workshop_ticket: UploadFile = File(...),
                                       source_format: Literal["alu", "pvc-proges"] = Form("alu"),
                                       current_user=Depends(_editor)):
    try:
        plan_content = await manufacturing_upload(plan)
        ticket_content = await manufacturing_upload(workshop_ticket)
        return await run_in_threadpool(create_manufacturing_preview, plan_content, ticket_content, current_user["sub"], source_format)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    finally:
        await plan.close()
        await workshop_ticket.close()


@router.get("/{source_id}/workshop-ticket")
def download_workshop_ticket(source_id: str, current_user=Depends(_editor)):
    path = resolve_preview(source_id)["workshop_ticket_path"]
    if not path:
        raise HTTPException(404, "Bon d’atelier introuvable.")
    return FileResponse(path, media_type="application/pdf", filename="bon-atelier.pdf", headers=VISUAL_HEADERS)


@router.get("/{source_id}/manufacturing/{position_index}/{part}")
def manufacturing_visual(source_id: str, position_index: int, part: SheetPart, current_user=Depends(_editor)):
    resolved = resolve_preview(source_id)
    sheets = resolved.get("manufacturing_sheets") or []
    if not 0 <= position_index < len(sheets):
        raise HTTPException(404, "Extrait du plan introuvable.")
    sheet = sheets[position_index]
    if part not in sheet["views"]:
        raise HTTPException(404, "Extrait du plan introuvable.")
    return Response(render_source_regions(resolved["source_path"], sheet, part), media_type="image/png", headers=VISUAL_HEADERS)


@router.post("/confirm", status_code=201)
def confirm_import(item: ConfirmImport, db: Session = Depends(get_db), current_user=Depends(_editor)):
    resolved = resolve_preview(item.source_id)
    payload = confirmed_payload(item, resolved)
    # Delayed import allows this router to load before the execution service is
    # available. This helper returns the serialized DRAFT, and owns the commit.
    from ..services.workshop_execution import create_workshop_order
    return create_workshop_order(db, payload, current_user)


@router.get("/{source_id}/source")
def download_source(source_id: str, current_user=Depends(_editor)):
    resolved = resolve_preview(source_id)
    return FileResponse(resolved["source_path"], media_type="application/pdf", filename="source-atelier.pdf",
                        headers={"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff"})


VISUAL_HEADERS = {"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff"}


def source_visual_path(source_id, position_index):
    path = resolve_preview(source_id)["visual_paths"].get(position_index)
    if path is None:
        raise HTTPException(404, "Visuel introuvable.")
    return path


@router.get("/{source_id}/visual/{position_index}")
def position_visual(source_id: str, position_index: int, current_user=Depends(_editor)):
    return FileResponse(source_visual_path(source_id, position_index), media_type="image/png", headers=VISUAL_HEADERS)


@router.post("/{source_id}/visual/{position_index}/atelier-preview")
def preview_atelier_visual(source_id: str, position_index: int, crop: AtelierCrop, current_user=Depends(_editor)):
    content = render_atelier_crop(source_visual_path(source_id, position_index), crop.model_dump())
    return Response(content, media_type="image/png", headers=VISUAL_HEADERS)


@router.get("/{source_id}/visual/{position_index}/atelier-suggestion")
def suggest_atelier_visual(source_id: str, position_index: int, current_user=Depends(_editor)):
    source = resolve_preview(source_id)
    facts = bureau_source_facts(source)
    candidate = next((row["crop"] for row in facts["positions"].values() if row["index"] == position_index), None)
    if not candidate:
        raise HTTPException(404, "Le plan nécessite un recadrage manuel.")
    return Response(render_technical_crop(source["source_path"], candidate), media_type="image/png", headers=VISUAL_HEADERS)
