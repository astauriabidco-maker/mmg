"""Approved, position-specific technical data and crops from the private quote."""
import re
from math import ceil, floor
from typing import Annotated, Literal

import fitz
from pydantic import BaseModel, ConfigDict, Field, StrictBool, StrictInt, model_validator

from . import workshop_execution as workshop
from .workshop_manufacturing_import import horizontal_with_annotations
from .workshop_pdf_import import bureau_source_facts, resolve_preview

SheetPart = Literal["front", "vertical", "horizontal"]
Disclosure = re.compile(r"[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}|\b(?:iban|rib|ttc)\b|€", re.I)
AnnexReference = re.compile(r"^[ \t]*Pos[ \t]*\.[ \t]*(.+?)[ \t]*,?[ \t]*Quantit[ée][ \t]*:", re.I | re.M)


class SheetModel(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True, allow_inf_nan=False)


class Region(SheetModel):
    x0: float = Field(ge=0)
    y0: float = Field(ge=0)
    x1: float = Field(gt=0)
    y1: float = Field(gt=0)

    @model_validator(mode="after")
    def dimensions(self):
        if self.x1 - self.x0 < 12 or self.y1 - self.y0 < 12:
            raise ValueError("Le recadrage doit mesurer au moins 12 points par côté.")
        return self


class Views(SheetModel):
    front: Region
    vertical: Region | None = None
    horizontal: Region | None = None


Text = Annotated[str, Field(max_length=180)]
HardwareLine = Annotated[str, Field(min_length=1, max_length=120)]


class Specs(SheetModel):
    variant: Text = ""
    opening: Text = ""
    finish: Text = ""
    handle: Text = ""
    other_dimensions: Text = ""
    glazing: Text = ""
    glazing_detail: Text = ""
    panel: Text = ""
    panel_detail: Text = ""
    performance: Text = ""
    hardware: list[HardwareLine] = Field(default_factory=list, max_length=8)


ShortText = Annotated[str, Field(min_length=1, max_length=32)]
Designation = Annotated[str, Field(min_length=1, max_length=150)]


class PvcPart(SheetModel):
    reference: ShortText
    designation: Designation
    color: ShortText
    quantity: StrictInt = Field(ge=1, le=99999)


class PvcFitting(PvcPart):
    unit: ShortText


class PvcCut(PvcPart):
    length: str = Field(max_length=16, pattern=r"^[0-9]{1,8}(?:[.,][0-9]{1,3})?$")
    angles: ShortText
    marker: ShortText


class PvcDetails(SheetModel):
    opening_detail: Text = ""
    frame: Text = ""
    frame_detail: Text = ""
    window_performance: Text = ""
    hardware_group: Text = ""
    hardware_detail: Text = ""
    corner: Text = ""
    corner_detail: Text = ""
    ventilation: Text = ""
    ventilation_detail: Text = ""
    note: Text = ""
    note_position: Text = ""
    note_detail: Text = ""
    profile_source: Text = ""
    design: Text = ""
    measurements: list[PvcCut] = Field(default_factory=list, max_length=8)
    cuts: list[PvcCut] = Field(min_length=1, max_length=24)
    fittings: list[PvcFitting] = Field(default_factory=list, max_length=48)


class SheetDraft(SheetModel):
    layout: Literal["cuts", "pvc"] = "cuts"
    page: StrictInt = Field(ge=1)
    views: Views

    @model_validator(mode="after")
    def selected_views(self):
        extra_views = self.views.vertical, self.views.horizontal
        if self.layout == "cuts" and not all(extra_views):
            raise ValueError("Préparez le croquis et les deux coupes.")
        if self.layout == "pvc" and any(extra_views):
            raise ValueError("Indiquez uniquement le croquis de la position PVC.")
        return self


class Sheet(SheetDraft):
    specs: Specs
    pvc: PvcDetails | None = None

    @model_validator(mode="after")
    def layout_matches_details(self):
        if (self.layout == "pvc") != (self.pvc is not None):
            raise ValueError("Renseignez les données de débit uniquement pour la fiche PVC.")
        return self


class SheetPublication(SheetModel):
    expected_revision: StrictInt = Field(ge=1)
    confirmed_safe: StrictBool = False
    sheet: Sheet | None


def normalize_reference(value):
    return " ".join(value.casefold().split())


def checked_position(batch, position_id):
    position = next((p for p in batch.positions if p.id == position_id), None)
    if not position or batch.status in ("DRAFT", "CANCELLED") or not batch.source_id:
        workshop.fail("Fiche enrichie indisponible pour cette position.", 404)
    return position


def safe_content(text, batch):
    reference = (batch.reference or "").strip().casefold()
    return not (workshop.contains_client_identity(text, batch) or Disclosure.search(text)
                or reference and reference in text.casefold())


def source_for(position, draft):
    resolved = resolve_preview(position.workshop_batch.source_id)
    if draft.get("layout") not in {"pvc", "pvc-proges"}:
        return resolved["source_path"], None
    if workshop.value(position.material) != "PVC":
        workshop.fail("La fiche de débit est réservée à une position PVC.", 422)
    detected = bureau_source_facts(resolved)["positions"].get(position.position_reference, {}).get("crop")
    if not detected or detected.get("format") != "croquis-proges" or draft["page"] != detected["page"] + 1:
        workshop.fail("Choisissez la page du croquis PVC rapproché de ce repère.", 422)
    return resolved["source_path"], fitz.Rect(detected["rect"])


def checked_page(doc, position, draft):
    if not 1 <= draft["page"] <= len(doc):
        workshop.fail("La page est hors du PDF source.", 422)
    page = doc[draft["page"] - 1]
    if draft.get("layout") in {"pvc", "pvc-proges"}:
        # source_for already restricts the region and page to this signed position.
        return page
    matches = {normalize_reference(ref.rstrip(" ,")) for ref in AnnexReference.findall(page.get_text())}
    if matches != {normalize_reference(position.position_reference)}:
        workshop.fail("L’annexe doit porter exactement le repère de cette position.", 422)
    return page


def checked_region(page, batch, region, allowed=None, *, include_horizontal_annotations=False):
    rect = fitz.Rect(region["x0"], region["y0"], region["x1"], region["y1"])
    if include_horizontal_annotations:
        rect = horizontal_with_annotations(page, rect)
    if not page.rect.contains(rect):
        workshop.fail("Le recadrage dépasse la page du plan.", 422)
    if allowed is not None and not allowed.contains(rect):
        workshop.fail("Conservez le recadrage dans le seul croquis de cette position PVC.", 422)
    if not safe_content(page.get_text(clip=rect), batch):
        workshop.fail("Retirez les données client ou commerciales du recadrage.", 422)
    return rect


def render_source_regions(source_path, draft, part):
    """Render a server-extracted manufacturing crop for the authenticated Bureau preview."""
    with fitz.open(source_path) as doc:
        page = doc[draft["page"] - 1]
        rect = fitz.Rect(
            *(draft["views"][part][key] for key in ("x0", "y0", "x1", "y1")))
        if part == "horizontal":
            rect = horizontal_with_annotations(page, rect)
        if not page.rect.contains(rect) or rect.is_empty:
            workshop.fail("Visuel technique indisponible.", 404)
        return _render_region(page, rect, technical_pair=True)


def _render_region(page, rect, *, technical_pair=False):
    scale = min(6, 2700 / max(rect.width, rect.height)) if technical_pair else min(3.2, 2200 / max(rect.width, rect.height))
    inside = fitz.Rect(ceil(rect.x0 * scale) / scale, ceil(rect.y0 * scale) / scale,
                       floor(rect.x1 * scale) / scale, floor(rect.y1 * scale) / scale)
    return page.get_pixmap(matrix=fitz.Matrix(scale, scale), clip=inside, alpha=False, annots=False).tobytes("png")


def render_crop(position, draft, part):
    region = draft["views"].get(part)
    if region is None:
        workshop.fail("Ce visuel n’est pas publié pour cette fiche.", 404)
    source_path, allowed = source_for(position, draft)
    with fitz.open(source_path) as doc:
        page = checked_page(doc, position, draft)
        technical_pair = draft.get("layout") == "alu-manufacturing"
        rect = checked_region(page, position.workshop_batch, region, allowed,
                              include_horizontal_annotations=technical_pair and part == "horizontal")
        return _render_region(page, rect, technical_pair=technical_pair)


def preview(db, batch_id, position_id, draft, part, current_user):
    user = workshop.actor(db, current_user)
    workshop.require(db, user, "SALES_EDIT")
    position = checked_position(workshop.batch_by_id(db, batch_id), position_id)
    return render_crop(position, draft, part)


def publish(db, batch_id, position_id, payload, current_user):
    user = workshop.actor(db, current_user)
    workshop.require(db, user, "SALES_EDIT")
    batch = workshop.batch_by_id(db, batch_id, lock=True)
    position = checked_position(batch, position_id)
    envelope = dict(batch.bureau_review or {})
    review = dict(envelope.get("review") or {})
    rows = {row["reference"]: dict(row) for row in review.get("positions", [])}
    row = rows.setdefault(position.position_reference, {"reference": position.position_reference, "checks": {}})
    previous = row.get("operator_sheet")
    sheet = payload["sheet"]
    if sheet is not None:
        sheet = {**sheet, "views": {part: region for part, region in sheet["views"].items() if region is not None}}
        if sheet["pvc"] is None:
            sheet.pop("pvc")
        if sheet["layout"] == "cuts":
            sheet.pop("layout")
    if batch.revision != payload["expected_revision"]:
        workshop.fail("Révision obsolète, rechargez le dossier")
    if previous == sheet:
        return workshop.serialize_workshop_order(db, batch)
    if sheet is not None:
        if not payload["confirmed_safe"] or row.get("checks", {}).get("atelier_text") is not True:
            workshop.fail("Validez les libellés atelier et confirmez la confidentialité des vues préparées.", 422)
        if not (any(sheet["specs"].values()) or sheet.get("pvc")):
            workshop.fail("Renseignez les caractéristiques techniques de la position.", 422)
        texts = [value for key, value in sheet["specs"].items() if key != "hardware"] + sheet["specs"]["hardware"]
        if pvc := sheet.get("pvc"):
            texts += [value for value in pvc.values() if isinstance(value, str)]
            texts += [value for key in ("measurements", "cuts", "fittings") for row in pvc[key]
                      for value in row.values() if isinstance(value, str)]
        if any(not safe_content(text, batch) for text in texts):
            workshop.fail("Retirez les informations client ou commerciales des caractéristiques.", 422)
        source_path, allowed = source_for(position, sheet)
        with fitz.open(source_path) as doc:
            page = checked_page(doc, position, sheet)
            for region in sheet["views"].values():
                checked_region(page, batch, region, allowed)
        row["operator_sheet"] = sheet
    else:
        row.pop("operator_sheet", None)
    workshop.touch(db, batch, payload["expected_revision"], username=user.username)
    review["positions"] = list(rows.values())
    batch.bureau_review = {**envelope, "review": review}
    workshop.supervision.before_revision(db, batch)
    first_task = next(iter(workshop.operations(db, position_id)), None)
    if first_task:
        db.add(workshop.m.WorkshopEvent(request_id="operator-sheet-" + workshop.uuid4().hex,
            task_id=first_task.id, user_id=user.id, action="operator-sheet-review", payload_hash=workshop.digest(payload),
            response={"before": previous, "after": sheet, "batch_id": batch.id}))
    db.flush()
    return workshop.serialize_workshop_order(db, batch)
