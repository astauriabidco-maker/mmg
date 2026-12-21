"""Private technical PDFs. Office approval controls what the workshop can read."""

import re
from math import ceil, floor

import fitz
from fastapi import HTTPException
from sqlalchemy import or_

from .. import models as m
from ..core.uploads import MAX_UPLOAD_BYTES
from . import workshop_execution as workshop
from .workshop_pdf_import import bureau_source_facts, resolve_preview


MAX_PAGES = 25
MAX_RENDER_SIDE = 2800
Document = m.WorkshopTechnicalDocument


def make_static_pdf(content):
    """Keep printable pages only. Source filenames, metadata, links and hidden files stay out."""
    if not content.startswith(b"%PDF-"):
        workshop.fail("Le fichier doit être un PDF valide.", 422)
    try:
        with fitz.open(stream=content, filetype="pdf") as source:
            if source.needs_pass or not 1 <= source.page_count <= MAX_PAGES:
                workshop.fail(f"Choisissez un PDF sans mot de passe de 1 à {MAX_PAGES} pages.", 422)
            return render_pdf((page, page.rect) for page in source)
    except (ValueError, RuntimeError, ZeroDivisionError) as exc:
        raise HTTPException(422, "Ce PDF ne peut pas être préparé pour l’atelier.") from exc


def render_pdf(pages):
    with fitz.open() as result:
        size = 0
        for page, rect in pages:
            scale = min(200 / 72, MAX_RENDER_SIDE / max(rect.width, rect.height))
            # Snap inward to the pixel grid so neighbours of the selected area
            # cannot leak into the flattened PDF through raster rounding.
            inside = fitz.Rect(
                ceil(rect.x0 * scale) / scale, ceil(rect.y0 * scale) / scale,
                floor(rect.x1 * scale) / scale, floor(rect.y1 * scale) / scale,
            )
            if inside.is_empty:
                workshop.fail("Le recadrage est trop petit.", 422)
            image = page.get_pixmap(matrix=fitz.Matrix(scale, scale), clip=inside, colorspace=fitz.csRGB, annots=False)
            jpg = image.tobytes("jpeg", jpg_quality=94)
            size += len(jpg)
            if size > MAX_UPLOAD_BYTES:
                workshop.fail("Le PDF préparé dépasse 10 Mo. Réduisez sa taille ou scindez-le.", 413)
            output_page = result.new_page(width=rect.width, height=rect.height)
            output_page.insert_image(output_page.rect, stream=jpg, keep_proportion=False)
        rendered = result.tobytes(garbage=3, deflate=True)
    if len(rendered) > MAX_UPLOAD_BYTES:
        workshop.fail("Le PDF préparé dépasse 10 Mo. Réduisez sa taille ou scindez-le.", 413)
    return rendered


def source_selection(source_id, positions):
    resolved = resolve_preview(source_id)
    facts = bureau_source_facts(resolved)["positions"]
    suggestions = []
    with fitz.open(resolved["source_path"]) as source:
        for position_id, reference in positions:
            crop = facts.get(reference, {}).get("crop")
            if not crop:
                continue
            rect = source[crop["page"]].rect
            clip = fitz.Rect(crop["rect"]) & rect
            # Round towards the interior. A detected proposal must never extend
            # beyond the known technical drawing merely because of UI precision.
            margins = dict(zip(("left", "top", "right", "bottom"), (
                ceil((clip.x0 - rect.x0) / rect.width * 10000) / 100,
                ceil((clip.y0 - rect.y0) / rect.height * 10000) / 100,
                ceil((rect.x1 - clip.x1) / rect.width * 10000) / 100,
                ceil((rect.y1 - clip.y1) / rect.height * 10000) / 100,
            )))
            suggestions.append({"position_id": position_id, "page": crop["page"] + 1, **margins,
                                "annex": crop["format"] == "annexe-cortizo"})
        return {"page_count": source.page_count, "suggestions": suggestions}


def _normalise_text(text):
    return " ".join((text or "").casefold().split())


def render_source_selection(source_id, selection, client_name, commercial_reference):
    """Create a new PDF using only the requested page regions of a signed import."""
    resolved = resolve_preview(source_id)
    business_labels = [_normalise_text(value) for value in (client_name, commercial_reference)]
    try:
        with fitz.open(resolved["source_path"]) as source:
            pages = []
            for item in selection:
                if not 1 <= item["page"] <= source.page_count:
                    workshop.fail("Une page sélectionnée est hors du PDF source.", 422)
                page = source[item["page"] - 1]
                rect = page.rect
                clip = fitz.Rect(
                    rect.x0 + rect.width * item["left"] / 100, rect.y0 + rect.height * item["top"] / 100,
                    rect.x1 - rect.width * item["right"] / 100, rect.y1 - rect.height * item["bottom"] / 100,
                )
                visible_text = _normalise_text(page.get_text(clip=clip))
                if any(len(label) >= 3 and label in visible_text for label in business_labels) or re.search(
                    r"[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}|\b(?:iban|rib)\b", visible_text
                ):
                    workshop.fail(f"Page {item['page']} : retirez les données client ou commerciales du recadrage.", 422)
                pages.append((page, clip))
            return render_pdf(pages)
    except (ValueError, RuntimeError, ZeroDivisionError) as exc:
        raise HTTPException(422, "La sélection ne peut pas être préparée.") from exc


def office_user(db, current_user):
    user = workshop.actor(db, current_user)
    workshop.require(db, user, "SALES_EDIT")
    return user


def summary(document, *, office=False):
    result = {"id": document.id, "title": document.title, "version": document.version,
              "position_id": document.position_id}
    if office:
        result["status"] = ("WITHDRAWN" if document.withdrawn_at else
                            "APPROVED" if document.approved_at else "PENDING")
    return result


def list_for_office(db, batch_id, current_user):
    office_user(db, current_user)
    workshop.batch_by_id(db, batch_id)
    rows = db.query(Document).filter_by(batch_id=batch_id).order_by(Document.id.desc()).all()
    return [summary(row, office=True) for row in rows]


def add(db, batch_id, position_id, title, version, source_digest, content, user):
    batch = workshop.batch_by_id(db, batch_id, lock=True)
    if batch.status == "CANCELLED":
        workshop.fail("Ce dossier est annulé.")
    if position_id is not None and not any(position.id == position_id for position in batch.positions):
        workshop.fail("La position n’appartient pas à ce dossier.", 422)
    key = workshop.digest([position_id, title, version, source_digest])
    existing = db.query(Document).filter_by(batch_id=batch_id, upload_key=key).first()
    if existing:
        return summary(existing, office=True)
    row = Document(batch_id=batch_id, position_id=position_id, title=title, version=version,
                   upload_key=key, content=content, uploaded_by=user.username)
    db.add(row)
    db.flush()
    return summary(row, office=True)


def office_document(db, batch_id, document_id):
    row = db.query(Document).filter_by(id=document_id, batch_id=batch_id).first()
    if row is None:
        workshop.fail("Fiche technique introuvable.", 404)
    return row


def preview(db, batch_id, document_id, current_user):
    office_user(db, current_user)
    return office_document(db, batch_id, document_id).content


def review(db, batch_id, document_id, action, confirmed_safe, current_user):
    user = office_user(db, current_user)
    batch = workshop.batch_by_id(db, batch_id, lock=True)
    row = office_document(db, batch_id, document_id)
    now = workshop.utcnow()
    if action == "withdraw":
        if not row.withdrawn_at:
            workshop.touch(db, batch, username=user.username)
            workshop.supervision.before_revision(db, batch)
            row.withdrawn_at = now
            row.withdrawn_by = user.username
            row.publication_slot = None
        return summary(row, office=True)
    if not confirmed_safe:
        workshop.fail("Confirmez la version et l’absence de données client.", 422)
    if row.withdrawn_at or batch.status == "CANCELLED":
        workshop.fail("Ce document ne peut plus être diffusé.")
    if row.approved_at:
        return summary(row, office=True)
    workshop.touch(db, batch, username=user.username)
    workshop.supervision.before_revision(db, batch)
    slot = workshop.digest([batch_id, row.position_id, row.title.casefold()])
    previous = db.query(Document).filter_by(publication_slot=slot).first()
    if previous is not None:
        previous.publication_slot = None
        previous.withdrawn_at = now
        previous.withdrawn_by = user.username
        db.flush()
    row.publication_slot = slot
    row.approved_at = now
    row.approved_by = user.username
    db.flush()
    return summary(row, office=True)


def published_for_position(db, position_id, current_user):
    user = workshop.actor(db, current_user)
    position = db.get(m.Order, position_id)
    if not position or not position.workshop_batch or position.workshop_batch.status in ("DRAFT", "CANCELLED"):
        workshop.fail("Documents atelier introuvables.", 404)
    if not workshop.dispatcher(db, user):
        if not any(workshop.can_work_task(user, task) for task in workshop.operations(db, position_id)):
            workshop.fail("Documents réservés à votre affectation.", 403)
    return db.query(Document).filter(
        Document.batch_id == position.batch_id,
        or_(Document.position_id.is_(None), Document.position_id == position_id),
        Document.publication_slot.is_not(None),
    )


def list_for_position(db, position_id, current_user):
    documents = published_for_position(db, position_id, current_user).order_by(Document.title, Document.id).all()
    result = []
    for document in documents:
        item = summary(document)
        batch = workshop.batch_by_id(db, document.batch_id)
        if workshop.contains_client_identity(item.get("title"), batch):
            item["title"] = f"Fiche technique {document.id}"
        if workshop.contains_client_identity(item.get("version"), batch):
            item["version"] = "Version approuvée"
        result.append(item)
    return result


def open_published(db, position_id, document_id, current_user):
    row = published_for_position(db, position_id, current_user).filter_by(id=document_id).first()
    if row is None:
        workshop.fail("Fiche technique introuvable.", 404)
    return row.content
