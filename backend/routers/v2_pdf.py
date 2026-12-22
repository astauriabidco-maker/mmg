from io import BytesIO
from datetime import timedelta
from typing import Optional
from xml.sax.saxutils import escape
import hmac
from fastapi import APIRouter, Depends, HTTPException, Response
from sqlalchemy.orm import Session
from sqlalchemy.orm import joinedload
from reportlab.lib.pagesizes import A4
from reportlab.lib import colors
from reportlab.lib.styles import getSampleStyleSheet, ParagraphStyle
from reportlab.platypus import SimpleDocTemplate, Paragraph, Spacer, Table, TableStyle
from reportlab.platypus import Image as RLImage
import os

from ..database import get_db
from .. import models
from ..core.security import get_current_user
from ..services.document_issuer import current_issuer

router = APIRouter(prefix="/v2/pdf", tags=["PDF"], dependencies=[Depends(get_current_user)])

# Accès public limité : le portail client (/portal/sign/:token) télécharge le PDF
# du devis via son token de signature, sans compte utilisateur.
public_router = APIRouter(prefix="/v2/pdf", tags=["PDF public"])

LEGACY_BILLING_HEADER = "<b>MMG MENUISERIES</b><br/>123 Zone Industrielle<br/>75000 PARIS<br/>Tél: 01 23 45 67 89"

QUOTE_STATUS_LABELS = {
    "DRAFT": "Brouillon",
    "SENT": "Envoyé au client",
    "VALIDATED": "Signé / validé",
    "ACCEPTED": "Accepté",
    "CANCELLED": "Annulé",
    "IN_DESIGN": "Bureau d'études",
    "READY_FOR_PROD": "Prêt pour production",
    "IN_PRODUCTION": "En production",
}


def _pdf_text(value: str) -> str:
    return escape(value).replace("\n", "<br/>")


def _issuer_header(issuer: dict[str, str] | None, legacy_header: str, style):
    if issuer is None:
        return Paragraph(legacy_header, style)

    lines = [f"<b>{_pdf_text(issuer['company_name'])}</b>"]
    for field in ("billing_address", "contact_email", "phone"):
        if value := issuer.get(field):
            lines.append(_pdf_text(value))
    for field, label in (("siret", "SIRET"), ("vat_number", "TVA intracommunautaire")):
        if value := issuer.get(field):
            lines.append(f"{label} : {_pdf_text(value)}")
    return Paragraph("<br/>".join(lines), style)


def _append_document_text(elements, title: str, text: str, style):
    elements.append(Paragraph(f"<b>{title}</b>", style))
    elements.append(Paragraph(_pdf_text(text), style))


def _money(value: float, currency: str = "EUR") -> str:
    return f"{float(value or 0):,.2f} {currency}".replace(",", " ").replace(".", ",")


def _percent(value: float) -> str:
    return f"{float(value or 0):g}".replace(".", ",")


def _line_type_label(line_type: Optional[str]) -> str:
    return "Article stock" if (line_type or "").upper() == "STOCK_ITEM" else "Prestation"


def _line_net_total(line: models.SaleOrderLine) -> float:
    gross = float(line.quantity or 0) * float(line.unit_price or 0)
    discount = max(min(float(line.discount_pct or 0), 100), 0)
    return gross * (1 - discount / 100)


def _variant_reference(line: models.SaleOrderLine) -> str:
    if not line.variant:
        return ""
    if line.variant.reference:
        return line.variant.reference
    product = line.variant.product
    return product.reference_base if product else ""


@router.get("/workshop-preparation/{preparation_id}")
def generate_workshop_preparation_pdf(preparation_id: int, db: Session = Depends(get_db)):
    preparation = (
        db.query(models.WorkshopPreparation)
        .options(
            joinedload(models.WorkshopPreparation.lines)
            .joinedload(models.WorkshopPreparationLine.variant)
            .joinedload(models.ProductVariant.product),
            joinedload(models.WorkshopPreparation.reservation),
            joinedload(models.WorkshopPreparation.source_location),
            joinedload(models.WorkshopPreparation.destination_location),
        )
        .filter(models.WorkshopPreparation.id == preparation_id)
        .first()
    )
    if not preparation:
        raise HTTPException(status_code=404, detail="Bon de préparation introuvable")

    styles = getSampleStyleSheet()
    normal = styles["Normal"]
    muted = ParagraphStyle(
        name="WorkshopPreparationMuted",
        parent=normal,
        fontSize=9,
        textColor=colors.HexColor("#64748b"),
    )
    title = ParagraphStyle(
        name="WorkshopPreparationTitle",
        parent=styles["Heading1"],
        fontSize=22,
        textColor=colors.HexColor("#0f172a"),
        spaceAfter=10,
    )
    status_labels = {
        "draft": "En préparation",
        "ready": "Prêt à remettre",
        "handed_over": "Remis à l'atelier",
        "consumed": "Consommé au débit réel",
        "returned": "Retourné au magasin",
        "cancelled": "Annulé",
    }
    context_reference = (
        preparation.reservation.order_reference
        or preparation.reservation.project_reference
        or preparation.reservation.reference
    )

    buffer = BytesIO()
    doc = SimpleDocTemplate(buffer, pagesize=A4, rightMargin=40, leftMargin=40, topMargin=40, bottomMargin=40)
    elements = [
        Table(
            [[
                Paragraph("<b>MMG MENUISERIES</b><br/>Magasin & production", normal),
                Paragraph(
                    f"<b>BON DE PRÉPARATION ATELIER</b><br/>"
                    f"Réf: {escape(preparation.reference)}<br/>"
                    f"Statut: {escape(status_labels.get(preparation.status, preparation.status))}",
                    normal,
                ),
            ]],
            colWidths=[300, 200],
            style=[("VALIGN", (0, 0), (-1, -1), "TOP"), ("ALIGN", (1, 0), (1, 0), "RIGHT")],
        ),
        Spacer(1, 24),
        Paragraph(f"BON N° {escape(preparation.reference)}", title),
        Paragraph("Mise à disposition interne. Ce document ne constitue pas encore un débit réel de matière.", muted),
        Spacer(1, 18),
        Table(
            [[
                Paragraph(
                    f"<b>Commande / ordre</b><br/>{escape(context_reference or '-')}<br/>"
                    f"Réservation: {escape(preparation.reservation.reference)}",
                    normal,
                ),
                Paragraph(
                    f"<b>Parcours physique</b><br/>{escape(preparation.source_location.name)}"
                    f" → {escape(preparation.destination_location.name)}<br/>"
                    f"Créé par: {escape(preparation.created_by or '-')}",
                    normal,
                ),
            ]],
            colWidths=[250, 250],
            style=[
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
                ("BACKGROUND", (0, 0), (-1, -1), colors.HexColor("#f8fafc")),
                ("BOX", (0, 0), (-1, -1), 0.5, colors.HexColor("#cbd5e1")),
                ("INNERGRID", (0, 0), (-1, -1), 0.5, colors.HexColor("#e2e8f0")),
                ("PADDING", (0, 0), (-1, -1), 10),
            ],
        ),
        Spacer(1, 20),
    ]
    rows = [["Référence", "Désignation", "Prévu", "Préparé", "Statut"]]
    for line in preparation.lines:
        variant = line.variant
        product = variant.product if variant else None
        rows.append([
            escape((variant.reference if variant else "") or "-"),
            Paragraph(escape((product.name if product else "") or "Article stock"), normal),
            f"{float(line.planned_quantity or 0):g}",
            f"{float(line.prepared_quantity or 0):g}",
            escape(line.status or ""),
        ])
    lines_table = Table(rows, colWidths=[105, 205, 60, 60, 80], repeatRows=1)
    lines_table.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#0f172a")),
        ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
        ("FONTNAME", (0, 0), (-1, 0), "Helvetica-Bold"),
        ("GRID", (0, 0), (-1, -1), 0.5, colors.HexColor("#cbd5e1")),
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
        ("TOPPADDING", (0, 0), (-1, -1), 8),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 8),
    ]))
    elements.extend([
        lines_table,
        Spacer(1, 24),
        Paragraph(
            f"<b>Remis par :</b> {escape(preparation.handed_over_by or '________________')} &nbsp;&nbsp;&nbsp; "
            f"<b>Reçu à l'atelier par :</b> ______________________________",
            normal,
        ),
    ])
    doc.build(elements)
    pdf_value = buffer.getvalue()
    buffer.close()
    return Response(
        content=pdf_value,
        media_type="application/pdf",
        headers={"Content-Disposition": f"attachment; filename={preparation.reference}.pdf"},
    )


@router.get("/quote/{sale_id}")
def generate_quote_pdf(sale_id: int, db: Session = Depends(get_db)):
    sale = db.query(models.SaleOrder).filter(models.SaleOrder.id == sale_id).first()
    if not sale:
        raise HTTPException(status_code=404, detail="SaleOrder not found")

    buffer = BytesIO()
    doc = SimpleDocTemplate(buffer, pagesize=A4, rightMargin=40, leftMargin=40, topMargin=40, bottomMargin=40)
    elements = []
    styles = getSampleStyleSheet()
    
    title_style = ParagraphStyle(
        name='TitleStyle',
        parent=styles['Heading1'],
        fontSize=22,
        textColor=colors.HexColor("#1e293b"),
        spaceAfter=12,
    )
    normal_style = styles["Normal"]
    small_style = ParagraphStyle(name="SmallStyle", parent=styles["Normal"], fontSize=8, leading=10)
    muted_style = ParagraphStyle(name="MutedStyle", parent=styles["Normal"], fontSize=9, textColor=colors.HexColor("#64748b"))

    status_label = QUOTE_STATUS_LABELS.get(sale.status, sale.status)
    valid_until = sale.created_at + timedelta(days=sale.validity_days or 30)
    currency = sale.currency or "EUR"
    tax_rate = float(sale.tax_rate if sale.tax_rate is not None else 20.0)

    # Un brouillon affiche les coordonnées actuelles. Un devis émis utilise sa copie figée.
    issuer = sale.issuer_snapshot
    if issuer is None and sale.status == "DRAFT":
        issuer = current_issuer(db, text_field="sales_terms")

    # --- HEADER ---
    header_data = [
        [
            _issuer_header(issuer, LEGACY_BILLING_HEADER, normal_style),
            Paragraph(
                f"<b>DEVIS CLIENT</b><br/>"
                f"Réf: {escape(sale.reference)}<br/>"
                f"Statut: {escape(status_label)}<br/>"
                f"Date: {sale.created_at.strftime('%d/%m/%Y')}<br/>"
                f"Valable jusqu'au: {valid_until.strftime('%d/%m/%Y')}",
                normal_style,
            )
        ]
    ]
    header_table = Table(header_data, colWidths=[300, 200])
    header_table.setStyle(TableStyle([
        ('VALIGN', (0, 0), (-1, -1), 'TOP'),
        ('ALIGN', (1, 0), (1, 0), 'RIGHT'),
    ]))
    elements.append(header_table)
    elements.append(Spacer(1, 30))
    
    # --- CLIENT INFO ---
    client_info = (
        "<b>À l'attention de :</b><br/>"
        f"{escape(sale.client_name or 'Client non renseigné')}<br/>"
        f"{escape(sale.client_address or 'Adresse non renseignée')}<br/>"
        f"{escape(sale.client_contact or '')}"
        f"{' - ' if sale.client_contact and sale.client_email else ''}"
        f"{escape(sale.client_email or '')}"
    )
    elements.append(Paragraph(client_info, normal_style))
    elements.append(Spacer(1, 22))
    
    # --- TITLE ---
    elements.append(Paragraph(f"DEVIS N° {sale.reference}", title_style))
    elements.append(Paragraph("Pièces, accessoires, prestations et conditions commerciales", muted_style))
    elements.append(Spacer(1, 18))
    
    # --- ITEMS TABLE ---
    table_data = [["Type", "Réf.", "Description", "Qté", "PU HT", "Remise", "Total HT"]]
    
    total_ht = 0
    for line in sale.lines:
        line_total = _line_net_total(line)
        total_ht += line_total
        reference = _variant_reference(line)
        table_data.append([
            Paragraph(escape(_line_type_label(line.line_type)), small_style),
            Paragraph(escape(reference or "-"), small_style),
            Paragraph(escape(line.description or ""), normal_style),
            f"{float(line.quantity or 0):g}",
            _money(line.unit_price, currency),
            f"{float(line.discount_pct or 0):g} %",
            _money(line_total, currency),
        ])
        
    t = Table(table_data, colWidths=[68, 70, 186, 42, 64, 52, 72], repeatRows=1)
    t.setStyle(TableStyle([
        ('BACKGROUND', (0, 0), (-1, 0), colors.HexColor("#1e293b")),
        ('TEXTCOLOR', (0, 0), (-1, 0), colors.whitesmoke),
        ('ALIGN', (0, 0), (-1, 0), 'CENTER'),
        ('FONTNAME', (0, 0), (-1, 0), 'Helvetica-Bold'),
        ('FONTSIZE', (0, 0), (-1, 0), 8),
        ('BOTTOMPADDING', (0, 0), (-1, 0), 8),
        ('BACKGROUND', (0, 1), (-1, -1), colors.HexColor("#f8fafc")),
        ('TEXTCOLOR', (0, 1), (-1, -1), colors.HexColor("#334155")),
        ('ALIGN', (3, 1), (-1, -1), 'RIGHT'),
        ('FONTNAME', (0, 1), (-1, -1), 'Helvetica'),
        ('FONTSIZE', (0, 1), (-1, -1), 8),
        ('TOPPADDING', (0, 1), (-1, -1), 8),
        ('BOTTOMPADDING', (0, 1), (-1, -1), 8),
        ('GRID', (0, 0), (-1, -1), 0.5, colors.HexColor("#cbd5e1"))
    ]))
    elements.append(t)
    elements.append(Spacer(1, 20))
    
    # --- TOTALS ---
    tva = total_ht * (tax_rate / 100)
    total_ttc = total_ht + tva
    
    totals_data = [
        ["Total HT:", _money(total_ht, currency)],
        [f"TVA ({_percent(tax_rate)}%):", _money(tva, currency)],
        ["Total TTC:", _money(total_ttc, currency)]
    ]
    totals_table = Table(totals_data, colWidths=[100, 100])
    totals_table.setStyle(TableStyle([
        ('ALIGN', (0, 0), (-1, -1), 'RIGHT'),
        ('FONTNAME', (0, 2), (-1, 2), 'Helvetica-Bold'),
        ('FONTSIZE', (0, 2), (-1, 2), 12),
        ('TEXTCOLOR', (0, 2), (-1, 2), colors.HexColor("#1e293b")),
        ('TOPPADDING', (0, 2), (-1, 2), 10),
        ('LINEABOVE', (0, 2), (-1, 2), 1, colors.HexColor("#1e293b")),
    ]))
    
    # Push totals to the right
    wrapper_table = Table([["", totals_table]], colWidths=[310, 200])
    elements.append(wrapper_table)
    
    if sale.notes:
        elements.append(Spacer(1, 22))
        elements.append(Paragraph("<b>Notes commerciales</b>", normal_style))
        elements.append(Paragraph(escape(sale.notes).replace("\n", "<br/>"), normal_style))

    # --- FOOTER ---
    elements.append(Spacer(1, 28))
    if issuer is None:
        footer_text = (
            "<b>Conditions de vente</b><br/>"
            "Acompte selon accord commercial, solde à la livraison, pose ou fin d'intervention.<br/>"
            f"Validité du devis: {sale.validity_days or 30} jours. "
            "Les articles stock sont réservés uniquement après validation/signature du devis, "
            "dans la limite des disponibilités constatées.<br/><br/>"
            "Signature précédée de la mention \"Bon pour accord\" :"
        )
        elements.append(Paragraph(footer_text, normal_style))
    else:
        elements.append(Paragraph(f"Validité du devis: {sale.validity_days or 30} jours.", normal_style))
        if terms := issuer.get("sales_terms"):
            elements.append(Spacer(1, 10))
            _append_document_text(elements, "Conditions générales de vente", terms, normal_style)
            elements.append(Spacer(1, 10))
        elements.append(Paragraph('Signature précédée de la mention "Bon pour accord" :', normal_style))

    # Build PDF
    doc.build(elements)
    
    pdf_value = buffer.getvalue()
    buffer.close()
    
    return Response(
        content=pdf_value,
        media_type="application/pdf",
        headers={
            "Content-Disposition": f"attachment; filename=Devis_{sale.reference}.pdf"
        }
    )

@public_router.get("/portal/quote/{sale_id}")
def generate_portal_quote_pdf(sale_id: int, token: str, db: Session = Depends(get_db)):
    """PDF du devis pour le portail client, validé par le token de signature du devis."""
    sale = db.query(models.SaleOrder).filter(models.SaleOrder.id == sale_id).first()
    if not sale or not sale.signature_token or not hmac.compare_digest(sale.signature_token, token):
        raise HTTPException(status_code=404, detail="Lien invalide ou expiré.")
    return generate_quote_pdf(sale_id, db)


@router.get("/invoice/{invoice_id}")
def generate_invoice_pdf(invoice_id: int, db: Session = Depends(get_db)):
    invoice = db.query(models.Invoice).filter(models.Invoice.id == invoice_id).first()
    if not invoice:
        raise HTTPException(status_code=404, detail="Invoice not found")
    is_credit_note = invoice.status == "AVOIR" or str(invoice.reference or "").startswith("AV-")
    document_label = "AVOIR CLIENT" if is_credit_note else "FACTURE CLIENT"
    document_title = "AVOIR" if is_credit_note else "FACTURE"

    buffer = BytesIO()
    doc = SimpleDocTemplate(buffer, pagesize=A4, rightMargin=40, leftMargin=40, topMargin=40, bottomMargin=40)
    elements = []
    styles = getSampleStyleSheet()
    
    title_style = ParagraphStyle(
        name='TitleStyle',
        parent=styles['Heading1'],
        fontSize=24,
        textColor=colors.HexColor("#1e293b"),
        spaceAfter=20,
    )
    
    normal_style = styles["Normal"]
    
    # --- HEADER ---
    header_data = [
        [
            _issuer_header(invoice.issuer_snapshot, LEGACY_BILLING_HEADER, normal_style),
            Paragraph(f"<b>{document_label}</b><br/>Réf: {invoice.reference}<br/>Date: {invoice.issue_date.strftime('%d/%m/%Y')}", normal_style)
        ]
    ]
    header_table = Table(header_data, colWidths=[300, 200])
    header_table.setStyle(TableStyle([
        ('VALIGN', (0, 0), (-1, -1), 'TOP'),
        ('ALIGN', (1, 0), (1, 0), 'RIGHT'),
    ]))
    elements.append(header_table)
    elements.append(Spacer(1, 30))
    
    # --- CLIENT INFO ---
    client_info = f"""
    <b>Facturé à :</b><br/>
    {invoice.client_name}<br/>
    {invoice.client_address or 'Adresse non renseignée'}<br/>
    {('SIRET: ' + invoice.client_siret) if invoice.client_siret else ''}
    """
    elements.append(Paragraph(client_info, normal_style))
    elements.append(Spacer(1, 30))
    
    # --- TITLE ---
    elements.append(Paragraph(f"{document_title} N° {invoice.reference}", title_style))
    elements.append(Spacer(1, 20))
    
    # --- ITEMS TABLE ---
    table_data = [["Description", "Quantité", "Prix Unitaire (HT)", "Total (HT)"]]
    
    for line in invoice.lines:
        line_total = float(line.quantity or 0) * float(line.unit_price or 0)
        table_data.append([
            Paragraph(line.description, normal_style),
            str(line.quantity),
            f"{line.unit_price:.2f} €",
            f"{line_total:.2f} €"
        ])
        
    t = Table(table_data, colWidths=[280, 70, 80, 80])
    t.setStyle(TableStyle([
        ('BACKGROUND', (0, 0), (-1, 0), colors.HexColor("#1e293b")),
        ('TEXTCOLOR', (0, 0), (-1, 0), colors.whitesmoke),
        ('ALIGN', (0, 0), (-1, 0), 'CENTER'),
        ('FONTNAME', (0, 0), (-1, 0), 'Helvetica-Bold'),
        ('FONTSIZE', (0, 0), (-1, 0), 10),
        ('BOTTOMPADDING', (0, 0), (-1, 0), 10),
        ('BACKGROUND', (0, 1), (-1, -1), colors.HexColor("#f8fafc")),
        ('TEXTCOLOR', (0, 1), (-1, -1), colors.HexColor("#334155")),
        ('ALIGN', (1, 1), (-1, -1), 'RIGHT'),
        ('FONTNAME', (0, 1), (-1, -1), 'Helvetica'),
        ('FONTSIZE', (0, 1), (-1, -1), 9),
        ('TOPPADDING', (0, 1), (-1, -1), 10),
        ('BOTTOMPADDING', (0, 1), (-1, -1), 10),
        ('GRID', (0, 0), (-1, -1), 0.5, colors.HexColor("#cbd5e1"))
    ]))
    elements.append(t)
    elements.append(Spacer(1, 20))
    
    # --- TOTALS ---
    totals_data = [
        ["Total HT:", f"{invoice.subtotal:.2f} €"],
        [f"TVA ({invoice.tax_rate}%):", f"{invoice.tax_amount:.2f} €"],
        ["Total TTC:", f"{invoice.total:.2f} €"]
    ]
    
    total_paid = sum(p.amount for p in invoice.payments)
    remainder = invoice.total - total_paid
    
    totals_data.append(["Déjà Payé:", f"- {total_paid:.2f} €"])
    totals_data.append(["Reste à payer:", f"{remainder:.2f} €"])
    
    totals_table = Table(totals_data, colWidths=[100, 100])
    totals_table.setStyle(TableStyle([
        ('ALIGN', (0, 0), (-1, -1), 'RIGHT'),
        ('FONTNAME', (0, 2), (-1, 2), 'Helvetica-Bold'),
        ('FONTSIZE', (0, 2), (-1, 2), 12),
        ('TEXTCOLOR', (0, 2), (-1, 2), colors.HexColor("#1e293b")),
        ('TOPPADDING', (0, 2), (-1, 2), 10),
        ('LINEABOVE', (0, 2), (-1, 2), 1, colors.HexColor("#1e293b")),
        ('FONTNAME', (0, 4), (-1, 4), 'Helvetica-Bold'),
        ('TEXTCOLOR', (0, 4), (-1, 4), colors.HexColor("#dc2626")), # Red for remainder
    ]))
    
    wrapper_table = Table([["", totals_table]], colWidths=[310, 200])
    elements.append(wrapper_table)
    
    # --- FOOTER ---
    elements.append(Spacer(1, 40))
    if invoice.issuer_snapshot is None:
        footer_text = """
        <b>Mentions Légales:</b><br/>
        En cas de retard de paiement, indemnité forfaitaire pour frais de recouvrement: 40 euros.<br/>
        <br/>
        """
        if invoice.qr_code_hash:
            footer_text += f"<font size='7' color='gray'>Signature NF525: {invoice.qr_code_hash}</font>"

        elements.append(Paragraph(footer_text, normal_style))
    else:
        if footer := invoice.issuer_snapshot.get("invoice_footer"):
            _append_document_text(elements, "Mentions de facturation", footer, normal_style)
        if invoice.qr_code_hash:
            elements.append(Paragraph(
                f"<font size='7' color='gray'>Signature NF525: {escape(invoice.qr_code_hash)}</font>",
                normal_style,
            ))

    doc.build(elements)
    
    pdf_value = buffer.getvalue()
    buffer.close()
    
    return Response(
        content=pdf_value,
        media_type="application/pdf",
        headers={
            "Content-Disposition": f"attachment; filename={'Avoir' if is_credit_note else 'Facture'}_{invoice.reference}.pdf"
        }
    )


@router.get("/delivery-note/{note_id}")
def generate_delivery_note_pdf(note_id: int, db: Session = Depends(get_db), current=Depends(get_current_user)):
    from .v2_logistics import logistics_access
    logistics_access(current, db)
    note = (
        db.query(models.DeliveryNote)
        .options(
            joinedload(models.DeliveryNote.sale_order)
            .joinedload(models.SaleOrder.lines)
            .joinedload(models.SaleOrderLine.variant)
            .joinedload(models.ProductVariant.product),
            joinedload(models.DeliveryNote.order),
        )
        .filter(models.DeliveryNote.id == note_id)
        .first()
    )
    if not note:
        raise HTTPException(status_code=404, detail="Delivery note not found")

    if note.workshop_manifest and note.status not in {"DELIVERED", "CANCELLED"}:
        from .v2_logistics import check_workshop_note
        check_workshop_note(db, note)
    return render_delivery_note(note, db)


def workshop_thumbnail(db, line):
    from ..services.workshop_execution import atelier_visual_selection
    from ..services.workshop_pdf_import import render_atelier_crop, render_technical_crop, resolve_preview
    from .v2_workshop_imports import source_visual_path
    from .v2_workshop import AtelierCrop
    from PIL import Image
    position = db.get(models.Order, line["id"])
    if not position:
        return "—"
    try:
        selection = atelier_visual_selection(position)
        if not selection:
            return "—"
        source_id, index, margins = selection
        if "rect" in margins:
            image = render_technical_crop(resolve_preview(source_id)["source_path"], margins)
        else:
            image = render_atelier_crop(source_visual_path(source_id, index), AtelierCrop.model_validate(margins).model_dump())
        with Image.open(BytesIO(image)) as raw:
            raw.thumbnail((180, 180))
            thumb = BytesIO()
            raw.save(thumb, "PNG")
        thumb.seek(0)
        return RLImage(thumb, width=54, height=54, kind="proportional")
    except (HTTPException, OSError, ValueError, KeyError):
        return "—"


def render_delivery_note(note, db):
    manifest = note.workshop_manifest
    position = note.order if not manifest and note.reference.startswith("BL-AT-") else None
    reservations = []
    if note.sale_order_id and not position and not manifest:
        reservations = (
            db.query(models.StockReservation)
            .options(
                joinedload(models.StockReservation.lines)
                .joinedload(models.StockReservationLine.variant)
                .joinedload(models.ProductVariant.product)
            )
            .filter(models.StockReservation.sale_order_id == note.sale_order_id)
            .order_by(models.StockReservation.created_at.desc())
            .all()
        )

    buffer = BytesIO()
    doc = SimpleDocTemplate(buffer, pagesize=A4, rightMargin=40, leftMargin=40, topMargin=40, bottomMargin=40)
    elements = []
    styles = getSampleStyleSheet()
    title_style = ParagraphStyle(
        name="DeliveryTitleStyle",
        parent=styles["Heading1"],
        fontSize=22,
        textColor=colors.HexColor("#1e293b"),
        spaceAfter=12,
    )
    normal_style = styles["Normal"]
    small_style = ParagraphStyle(name="DeliverySmallStyle", parent=styles["Normal"], fontSize=8, leading=10)
    muted_style = ParagraphStyle(name="DeliveryMutedStyle", parent=styles["Normal"], fontSize=9, textColor=colors.HexColor("#64748b"))

    source_reference = note.sale_order.reference if note.sale_order else (note.order.reference if note.order else "-")
    status_label = "Livré" if note.status == "DELIVERED" else note.status
    date_value = note.signed_at or note.sale_order.signed_at if note.sale_order else note.signed_at

    if position or manifest:
        source_reference = manifest["reference"] if manifest else position.workshop_batch.reference
        date_value = note.signed_at
        status_label = {"DRAFT": "Brouillon non validé", "READY": "À planifier", "ASSIGNED": "Planifié", "IN_TRANSIT": "En route",
                        "RETURNED": "Retour", "ISSUE": "Incident"}.get(note.status, status_label)
    header_data = [
        [
            _issuer_header(
                note.issuer_snapshot, "<b>MMG MENUISERIES</b><br/>Bon de livraison / reçu de sortie client", normal_style
            ),
            Paragraph(
                f"<b>BON DE LIVRAISON</b><br/>"
                f"Réf: {escape(note.reference)}<br/>"
                f"Statut: {escape(status_label or '')}<br/>"
                f"Document lié: {escape(source_reference or '-')}",
                normal_style,
            ),
        ]
    ]
    header_table = Table(header_data, colWidths=[300, 200])
    header_table.setStyle(TableStyle([
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("ALIGN", (1, 0), (1, 0), "RIGHT"),
    ]))
    elements.append(header_table)
    elements.append(Spacer(1, 26))

    elements.append(Paragraph(f"BON DE LIVRAISON N° {escape(note.reference)}", title_style))
    elements.append(Paragraph("Ouvrage fabriqué en atelier" if position or manifest else "Reçu de remise client généré depuis une sortie stock validée.", muted_style))
    elements.append(Spacer(1, 18))

    client_info = (
        "<b>Client / destinataire</b><br/>"
        f"{escape(note.client_name or 'Client non renseigné')}<br/>"
        f"{escape(note.delivery_address or 'Adresse non renseignée')}<br/>"
        f"{escape(note.contact_phone or '')}"
    )
    meta_info = (
        "<b>Traçabilité</b><br/>"
        f"Devis / ordre: {escape(source_reference or '-')}<br/>"
        f"{'Date de signature' if position or manifest else 'Date de sortie'}: {date_value.strftime('%d/%m/%Y %H:%M') if date_value else '-'}<br/>"
        f"Origine: {'Atelier' if position or manifest else 'Sortie client'}"
    )
    info_table = Table([[Paragraph(client_info, normal_style), Paragraph(meta_info, normal_style)]], colWidths=[260, 240])
    info_table.setStyle(TableStyle([
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("BACKGROUND", (0, 0), (-1, -1), colors.HexColor("#f8fafc")),
        ("BOX", (0, 0), (-1, -1), 0.5, colors.HexColor("#cbd5e1")),
        ("INNERGRID", (0, 0), (-1, -1), 0.5, colors.HexColor("#e2e8f0")),
        ("TOPPADDING", (0, 0), (-1, -1), 10),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 10),
        ("LEFTPADDING", (0, 0), (-1, -1), 10),
        ("RIGHTPADDING", (0, 0), (-1, -1), 10),
    ]))
    elements.append(info_table)
    elements.append(Spacer(1, 20))

    table_data = [["Réf.", "Désignation", "Qté livrée", "Unité", "Réservation"]]
    delivered_lines = 0
    if manifest:
        table_data = [["Croquis", "Position", "Ouvrage", "Quantité", "Unité"]]
        for row in manifest["lines"]:
            table_data.append([workshop_thumbnail(db, row), Paragraph(escape(row["reference"]), small_style),
                               Paragraph(escape(row["label"]), normal_style), str(row["quantity"]), "u"])
        delivered_lines = len(manifest["lines"])
    if position:
        dims = f"{position.width:g} × {position.height:g} mm" if position.width and position.height else ""
        label = " · ".join(filter(None, [getattr(position.material, "value", None),
                                         position.system_type, position.color, dims]))
        table_data = [["Position", "Ouvrage", "Quantité", "Unité", "Chantier"],
                      [Paragraph(escape(position.position_reference or position.reference), small_style),
                       Paragraph(escape(label or "Ouvrage"), normal_style), str(position.quantity), "u",
                       Paragraph(escape(source_reference), small_style)]]
        delivered_lines = 1
    for reservation in reservations:
        for line in reservation.lines:
            quantity = float(line.consumed_quantity or line.reserved_quantity or 0)
            if quantity <= 0:
                continue
            product = line.variant.product if line.variant else None
            reference = line.supplier_reference or (line.variant.reference if line.variant else "") or (product.reference_base if product else "")
            designation = line.designation or (product.name if product else "") or "Article stock"
            unit = line.unit or (product.unit if product else "") or "u"
            table_data.append([
                Paragraph(escape(reference or "-"), small_style),
                Paragraph(escape(designation), normal_style),
                f"{quantity:g}",
                escape(unit),
                Paragraph(escape(reservation.reference), small_style),
            ])
            delivered_lines += 1

    if delivered_lines == 0 and note.sale_order:
        for sale_line in note.sale_order.lines:
            if sale_line.line_type != "STOCK_ITEM":
                continue
            reference = _variant_reference(sale_line)
            table_data.append([
                Paragraph(escape(reference or "-"), small_style),
                Paragraph(escape(sale_line.description or "Article stock"), normal_style),
                f"{float(sale_line.quantity or 0):g}",
                "u",
                "-",
            ])
            delivered_lines += 1

    if delivered_lines == 0:
        table_data.append(["-", "Aucune ligne stock rattachée", "-", "-", "-"])

    lines_table = Table(table_data, colWidths=[75, 85, 220, 75, 50] if manifest else [80, 210, 70, 45, 100] if position else [90, 245, 70, 45, 100], repeatRows=1)
    lines_table.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#1e293b")),
        ("TEXTCOLOR", (0, 0), (-1, 0), colors.whitesmoke),
        ("FONTNAME", (0, 0), (-1, 0), "Helvetica-Bold"),
        ("FONTSIZE", (0, 0), (-1, 0), 8),
        ("ALIGN", (2, 1), (3, -1), "RIGHT"),
        ("BACKGROUND", (0, 1), (-1, -1), colors.HexColor("#f8fafc")),
        ("GRID", (0, 0), (-1, -1), 0.5, colors.HexColor("#cbd5e1")),
        ("TOPPADDING", (0, 0), (-1, -1), 8),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 8),
    ]))
    elements.append(lines_table)

    if note.delivery_notes:
        elements.append(Spacer(1, 18))
        elements.append(Paragraph("<b>Notes de livraison</b>", normal_style))
        elements.append(Paragraph(escape(note.delivery_notes), normal_style))

    elements.append(Spacer(1, 36))
    received_cell = Paragraph("<b>Reçu par le client</b><br/><br/><br/>Signature :", normal_style)
    # Signature client capturée à la livraison (app chauffeur) : on l'incruste
    # dans la case « Reçu par le client » quand le fichier existe encore.
    if note.signature_path and os.path.isfile(note.signature_path):
        try:
            signature_image = RLImage(note.signature_path, width=180, height=60, kind="proportional")
            signed_label = (
                f"Signé électroniquement le {note.signed_at.strftime('%d/%m/%Y %H:%M')}"
                if note.signed_at else "Signé électroniquement"
            )
            received_cell = [
                Paragraph("<b>Reçu par le client</b>", normal_style),
                Spacer(1, 6),
                signature_image,
                Spacer(1, 4),
                Paragraph(escape(signed_label), small_style),
            ]
        except Exception:
            # Image illisible/corrompue : on retombe sur la case signature vierge.
            received_cell = Paragraph("<b>Reçu par le client</b><br/><br/><br/>Signature :", normal_style)
    signature_table = Table(
        [[Paragraph(
            f"<b>Remis par {escape(note.issuer_snapshot['company_name'] if note.issuer_snapshot else 'MMG')}</b>"
            "<br/><br/><br/>Signature :", normal_style
        ), received_cell]],
        colWidths=[250, 250],
    )
    signature_table.setStyle(TableStyle([
        ("BOX", (0, 0), (-1, -1), 0.5, colors.HexColor("#cbd5e1")),
        ("INNERGRID", (0, 0), (-1, -1), 0.5, colors.HexColor("#e2e8f0")),
        ("TOPPADDING", (0, 0), (-1, -1), 12),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 42),
        ("LEFTPADDING", (0, 0), (-1, -1), 12),
        ("RIGHTPADDING", (0, 0), (-1, -1), 12),
    ]))
    if note.status != "DRAFT":
        elements.append(signature_table)

    doc.build(elements)

    pdf_value = buffer.getvalue()
    buffer.close()
    return Response(
        content=pdf_value,
        media_type="application/pdf",
        headers={"Content-Disposition": f"attachment; filename=Bon_Livraison_{note.reference}.pdf"},
    )
