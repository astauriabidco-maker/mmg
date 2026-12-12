from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session
from datetime import datetime
from typing import List
import time

from ..database import get_db
from .. import models, schemas
from ..core.security import get_current_user
from ..services.stock_service import InventoryService
from ..services.document_issuer import current_issuer
from .v2_accounting import generate_invoice_reference, compute_qr_seal
from ..core.time import utcnow
from ..services import accounting

router = APIRouter(
    prefix="/v2/pos",
    tags=["pos_v2"],
    dependencies=[Depends(get_current_user)],
    responses={404: {"description": "Non trouvé"}}
)

CARD_PAYMENT_METHODS = {"CB", "CARD"}


def _money(value) -> float:
    return float(value or 0)


def _resolve_pos_source_location_id(db: Session, variant_id: int, quantity: float) -> int:
    requested_quantity = float(quantity or 0)
    candidates = (
        db.query(models.StockQuant)
        .join(models.StockLocation, models.StockQuant.location_id == models.StockLocation.id)
        .filter(
            models.StockQuant.variant_id == variant_id,
            models.StockLocation.usage == "internal",
            models.StockLocation.is_active == True,
            models.StockQuant.quantity >= requested_quantity,
        )
        .all()
    )
    if candidates:
        candidates.sort(
            key=lambda quant: (
                quant.location.name != "WH/Stock",
                -float(quant.quantity or 0),
                quant.location_id,
            )
        )
        return candidates[0].location_id

    total_internal = (
        db.query(models.StockQuant)
        .join(models.StockLocation, models.StockQuant.location_id == models.StockLocation.id)
        .filter(
            models.StockQuant.variant_id == variant_id,
            models.StockLocation.usage == "internal",
            models.StockLocation.is_active == True,
        )
        .all()
    )
    available = sum(float(quant.quantity or 0) for quant in total_internal)
    raise ValueError(f"Stock POS insuffisant: {available:g} disponible < {requested_quantity:g} demandé.")


def _session_invoice_payments(db: Session, session: models.POSSession) -> list[models.Payment]:
    session_marker = f"Payé en Caisse ({session.reference})"
    return (
        db.query(models.Payment)
        .filter(models.Payment.reference == session_marker)
        .all()
    )

@router.get("/sessions/active", response_model=schemas.POSSessionSchema)
def get_active_session(db: Session = Depends(get_db)):
    session = db.query(models.POSSession).filter(models.POSSession.status == "OPEN").order_by(models.POSSession.id.desc()).first()
    if not session:
        raise HTTPException(status_code=404, detail="Aucune caisse ouverte.")
    return session

@router.get("/invoices/pending")
def get_pending_invoices(db: Session = Depends(get_db)):
    invoices = db.query(models.Invoice).filter(models.Invoice.status.in_(["DRAFT", "UNPAID", "PARTIAL"])).all()
    credit_totals = accounting.linked_credit_totals(db, [invoice.id for invoice in invoices])
    results = []
    for inv in invoices:
        balance = accounting.invoice_balance(inv, credit_totals.get(inv.id, 0))
        due_amount = float(balance['balance_due'])
        if balance['can_pay']:
            results.append({
                "id": inv.id,
                "reference": inv.reference,
                "client_name": inv.client_name,
                "total": inv.total,
                "due_amount": due_amount,
                "issue_date": inv.issue_date
            })
    return results

@router.post("/invoices/{invoice_id}/pay")
def pay_invoice_pos(invoice_id: int, req: schemas.POSInvoicePaymentReq, db: Session = Depends(get_db)):
    session = db.query(models.POSSession).filter(models.POSSession.status == "OPEN").first()
    if not session:
        raise HTTPException(status_code=400, detail="Caisse fermée.")
        
    invoice = db.query(models.Invoice).filter(models.Invoice.id == invoice_id).first()
    if not invoice:
        raise HTTPException(404, "Facture non trouvée")

    if req.amount <= 0:
        raise HTTPException(status_code=400, detail="Le montant du paiement doit être positif.")

    balance = accounting.invoice_response(db, invoice)
    if not balance.can_pay:
        raise HTTPException(status_code=400, detail="Aucun solde à encaisser sur cette pièce (payée, créditée ou non émise).")
    paid_before = accounting.money(balance.total_paid)
    remaining_amount = accounting.money(balance.balance_due)
    if accounting.money(req.amount) > remaining_amount:
        raise HTTPException(status_code=400, detail="Le paiement dépasse le solde restant dû.")
        
    pmt = models.Payment(
        invoice_id=invoice.id,
        amount=req.amount,
        method=req.method,
        reference=f"Payé en Caisse ({session.reference})"
    )
    db.add(pmt)
    
    if req.method == "CASH":
        mv = models.POSCashMovement(
            session_id=session.id,
            movement_type="IN",
            amount=req.amount,
            reason=f"Paiement Facture {invoice.reference}",
            author=req.author
        )
        db.add(mv)
        
    db.flush()
    paid_amount = paid_before + accounting.money(req.amount)
    if paid_amount >= accounting.money(balance.net_total):
        invoice.status = "PAID"
    else:
        invoice.status = "PARTIAL"
        
    db.commit()
    return {"message": "Facture encaissée avec succès"}

@router.get("/items")
def get_pos_items(db: Session = Depends(get_db)):
    variants = db.query(models.ProductVariant).join(models.ProductVariant.product).filter(
        models.Product.available_in_pos == True
    ).all()
    
    results = []
    for v in variants:
        cat_name = "Général"
        if v.product and getattr(v.product, "category", None) and getattr(v.product.category, "name", None):
            cat_name = v.product.category.name
            
        results.append({
            "variant_id": v.id,
            "product_name": f"{v.product.name} ({v.color or 'Std'})",
            "reference": v.reference,
            "barcode": v.barcode,
            "price": v.cost_price or 0, # Note: using cost_price as sell_price for mockup
            "stock": v.quantity_in_stock,
            "category": cat_name
        })
    return results

@router.put("/items/{variant_id}")
def update_pos_item(variant_id: int, price: float = None, stock: float = None, reason: str = None, db: Session = Depends(get_db), current_user: dict = Depends(get_current_user)):
    variant = db.query(models.ProductVariant).filter(models.ProductVariant.id == variant_id).first()
    if not variant:
        raise HTTPException(status_code=404, detail="Article non trouvé")

    if price is not None:
        variant.cost_price = price
    if stock is not None:
        # Ajustement d'inventaire tracé : passage par le moteur (StockMove +
        # quants) au lieu d'écraser le cache quantity_in_stock. Le delta est
        # calculé entre le stock interne actuel (Σ quants internes) et la
        # cible, et régularisé via l'emplacement virtuel d'inventaire.
        target = float(stock)
        if target < 0:
            raise HTTPException(status_code=400, detail="Le stock cible ne peut pas être négatif.")

        global_location = db.query(models.StockLocation).filter(
            models.StockLocation.id == 1,
            models.StockLocation.usage == "internal",
            models.StockLocation.is_active == True,
        ).first()
        if not global_location:
            global_location = InventoryService.get_or_create_location(db, "WH/Stock", "internal")
        if global_location.usage != "internal" or not global_location.is_active:
            raise HTTPException(400, "L'emplacement POS doit être un emplacement interne actif.")
        inventory_location = InventoryService.get_or_create_location(db, "Virtual/Inventory", "inventory")

        internal_quants = (
            db.query(models.StockQuant)
            .join(models.StockLocation, models.StockQuant.location_id == models.StockLocation.id)
            .filter(
                models.StockQuant.variant_id == variant.id,
                models.StockLocation.usage == "internal",
                models.StockLocation.is_active == True,
            )
            .all()
        )
        current_internal = sum(float(q.quantity or 0) for q in internal_quants)
        delta = target - current_internal

        if abs(delta) > 1e-9:
            business_reason = (reason or "").strip() or "Ajustement manuel POS"
            try:
                InventoryService.move_stock(
                    db,
                    variant_id=variant.id,
                    quantity=abs(delta),
                    source_location_id=inventory_location.id if delta > 0 else global_location.id,
                    dest_location_id=global_location.id if delta > 0 else inventory_location.id,
                    reference=f"POS-ADJ-{int(time.time()*1000)}",
                    author=current_user.get("sub", "POS"),
                    notes=f"Ajustement manuel depuis l'écran Caisse : {current_internal:g} -> {target:g}",
                    source_screen="pos",
                    document_type="manual_inventory_adjustment",
                    business_reason=business_reason,
                )
            except ValueError as exc:
                detail = str(exc)
                status_code = 423 if "Zone gelée" in detail else 400
                raise HTTPException(status_code=status_code, detail=detail) from exc
        else:
            # Pas de mouvement nécessaire : on resynchronise juste le cache.
            InventoryService.sync_variant_internal_stock(db, variant.id)

    db.commit()
    return {"message": "Article mis à jour", "price": variant.cost_price, "stock": variant.quantity_in_stock}

@router.post("/sessions/open", response_model=schemas.POSSessionSchema)
def open_session(
    starting_cash: float = 0.0,
    db: Session = Depends(get_db),
    current_user: dict = Depends(get_current_user),
):
    active = db.query(models.POSSession).filter(models.POSSession.status == "OPEN").first()
    if active:
        raise HTTPException(status_code=400, detail="Une session est déjà ouverte.")
        
    date_str = datetime.now().strftime("%Y%m%d%H%M")
    ref = f"POS-S-{date_str}"
    
    new_session = models.POSSession(
        reference=ref,
        opened_by_user=current_user.get("sub", "unknown"),
        starting_cash=starting_cash,
        status="OPEN"
    )
    db.add(new_session)
    db.commit()
    db.refresh(new_session)
    return new_session

@router.post("/sessions/{session_id}/movements", response_model=schemas.POSCashMovementSchema)
def create_cash_movement(session_id: int, req: schemas.POSCashMovementRequest, db: Session = Depends(get_db)):
    session = db.query(models.POSSession).filter(models.POSSession.id == session_id).first()
    if not session or session.status == "CLOSED":
        raise HTTPException(status_code=400, detail="Session invalide ou fermée.")
        
    mv = models.POSCashMovement(
        session_id=session.id,
        movement_type=req.movement_type,
        amount=req.amount,
        reason=req.reason,
        author=req.author
    )
    db.add(mv)
    db.commit()
    db.refresh(mv)
    return mv

@router.post("/sessions/{session_id}/close")
def close_session(session_id: int, closing_cash: float, db: Session = Depends(get_db)):
    session = db.query(models.POSSession).filter(models.POSSession.id == session_id).first()
    if not session:
        raise HTTPException(status_code=404, detail="Session non trouvée.")
    if session.status == "CLOSED":
        raise HTTPException(status_code=400, detail="Session déjà fermée.")
        
    # Calculate expected cash
    cash_orders = db.query(models.POSOrder).filter(
        models.POSOrder.session_id == session.id,
        models.POSOrder.payment_method == "CASH"
    ).all()
    total_cash_sales = sum(_money(o.amount_total) for o in cash_orders)
    
    # Calculate movements
    movements = db.query(models.POSCashMovement).filter(models.POSCashMovement.session_id == session.id).all()
    cash_in = sum(_money(m.amount) for m in movements if m.movement_type == "IN")
    cash_out = sum(_money(m.amount) for m in movements if m.movement_type == "OUT")
    
    expected_cash = _money(session.starting_cash) + total_cash_sales + cash_in - cash_out
    
    session.status = "CLOSED"
    session.closed_at = utcnow()
    session.closing_cash = closing_cash
    db.commit()
    
    difference = _money(closing_cash) - expected_cash
    
    return {
        "message": "Caisse fermée avec succès", 
        "expected": expected_cash,
        "actual": _money(closing_cash),
        "difference": difference
    }

@router.get("/sessions/{session_id}/report")
def get_session_report(session_id: int, db: Session = Depends(get_db)):
    session = db.query(models.POSSession).filter(models.POSSession.id == session_id).first()
    if not session:
        raise HTTPException(status_code=404, detail="Session non trouvée.")
        
    orders = db.query(models.POSOrder).filter(models.POSOrder.session_id == session.id).all()
    total_sales = sum(_money(o.amount_total) for o in orders)
    total_cash = sum(_money(o.amount_total) for o in orders if o.payment_method == "CASH")
    total_cb = sum(_money(o.amount_total) for o in orders if o.payment_method in CARD_PAYMENT_METHODS)

    invoice_payments = _session_invoice_payments(db, session)
    invoice_payment_total = sum(_money(p.amount) for p in invoice_payments)
    invoice_payment_cash = sum(_money(p.amount) for p in invoice_payments if p.method == "CASH")
    invoice_payment_cb = sum(_money(p.amount) for p in invoice_payments if p.method in CARD_PAYMENT_METHODS)
    
    movements = db.query(models.POSCashMovement).filter(models.POSCashMovement.session_id == session.id).all()
    cash_in = sum(_money(m.amount) for m in movements if m.movement_type == "IN")
    cash_out = sum(_money(m.amount) for m in movements if m.movement_type == "OUT")
    
    expected_cash = _money(session.starting_cash) + total_cash + cash_in - cash_out
    
    # Best-selling products logic
    product_sales = {}
    for o in orders:
        for line in o.lines:
            product_sales[line.product_name] = product_sales.get(line.product_name, 0) + line.quantity
            
    top_products = sorted([{"name": k, "qty": v} for k, v in product_sales.items()], key=lambda x: x["qty"], reverse=True)[:5]
    
    return {
        "session_reference": session.reference,
        "status": session.status,
        "opened_at": session.opened_at,
        "starting_cash": _money(session.starting_cash),
        "total_sales": total_sales,
        "ticket_sales_total": total_sales,
        "invoice_payment_total": invoice_payment_total,
        "invoice_payment_cash": invoice_payment_cash,
        "invoice_payment_cb": invoice_payment_cb,
        "total_collected": total_sales + invoice_payment_total,
        "total_cash_collected": total_cash + invoice_payment_cash,
        "total_cb_collected": total_cb + invoice_payment_cb,
        "cash_in": cash_in,
        "cash_out": cash_out,
        "expected_cash_in_drawer": expected_cash,
        "top_products": top_products,
        "ticket_count": len(orders)
    }

@router.post("/checkout", response_model=schemas.POSOrderSchema)
def pos_checkout(req: schemas.POSCheckoutRequest, db: Session = Depends(get_db)):
    session = db.query(models.POSSession).filter(models.POSSession.status == "OPEN").first()
    if not session:
        raise HTTPException(status_code=400, detail="Aucune session de caisse ouverte.")
        
    if not req.items:
        raise HTTPException(status_code=400, detail="Panier vide")

    if req.amount_paid < 0:
        raise HTTPException(status_code=400, detail="Montant encaissé invalide.")
        
    # Calculate sum
    amount_total = sum(item.quantity * item.price for item in req.items)
    if req.amount_paid < amount_total:
        raise HTTPException(status_code=400, detail="Le montant encaissé ne couvre pas le total du ticket.")

    # Return 
    amount_return = max(0.0, req.amount_paid - amount_total)
    
    date_str = datetime.now().strftime("%Y%m%d%H%M%S")
    ref = f"TK-{date_str}"
    
    order = models.POSOrder(
        session_id=session.id,
        reference=ref,
        payment_method=req.payment_method,
        tax_rate=req.tax_rate,
        currency=req.currency,
        amount_total=amount_total,
        amount_paid=req.amount_paid,
        amount_return=amount_return,
        seller_name=req.seller_name
    )
    db.add(order)
    db.flush()
    
    customer_location = InventoryService.get_or_create_location(db, "Partner/Customer", "customer")
    
    for item in req.items:
        ol = models.POSOrderLine(
            order_id=order.id,
            variant_id=item.variant_id,
            product_name=item.product_name,
            quantity=item.quantity,
            unit_price=item.price
        )
        db.add(ol)
        
        try:
            source_location_id = _resolve_pos_source_location_id(db, item.variant_id, item.quantity)
            InventoryService.move_stock(
                db,
                variant_id=item.variant_id,
                source_location_id=source_location_id,
                dest_location_id=customer_location.id,
                quantity=item.quantity,
                reference=f"POS Out - {ref}",
                author="POS System",
                notes=f"Vente Caisse Ticket {ref}",
                source_screen="pos.checkout",
                document_type="pos_order",
                document_reference=ref,
                business_reason="Vente comptoir",
            )
        except ValueError as exc:
            status_code = 423 if "Zone gelée" in str(exc) else 400
            raise HTTPException(status_code=status_code, detail=str(exc)) from exc
        
        # Log to Chatter
        audit_log = models.ChatterMessage(
            model_name="variant",
            record_id=item.variant_id,
            body=f"Vente effectuée au comptoir (Caisse) - Ticket {ref}. Quantité décrémentée : {item.quantity}",
            author=req.seller_name or "Vendeur POS",
            is_system_log=True
        )
        db.add(audit_log)
        
        
    # --- AUTO-GENERATE NF525 INVOICE ---
    subtotal = amount_total / (1 + (req.tax_rate / 100.0))
    tax_amount = amount_total - subtotal
    
    new_invoice = models.Invoice(
        issuer_snapshot=current_issuer(db, text_field="invoice_footer"),
        reference=generate_invoice_reference(db),
        sale_order_id=None,
        client_name="Client Comptoir (POS)",
        client_address="Vente au détail",
        due_date=utcnow(),
        status="PAID", # POS sales are paid immediately
        subtotal=subtotal,
        tax_rate=req.tax_rate,
        tax_amount=tax_amount,
        total=amount_total
    )
    db.add(new_invoice)
    db.flush()
    
    # Auto-Payment
    new_payment = models.Payment(
        invoice_id=new_invoice.id,
        amount=req.amount_paid if req.amount_paid <= amount_total else amount_total, # Only record what covers the invoice
        method=req.payment_method,
        reference=f"POS Ticket {ref}"
    )
    db.add(new_payment)
    
    for item in req.items:
        db_inv_line = models.InvoiceLine(
            invoice_id=new_invoice.id,
            description=item.product_name,
            quantity=item.quantity,
            unit_price=item.price / (1 + (req.tax_rate / 100.0)), # Price in POS is usually TTC, invoice line needs HT
            tax_rate=req.tax_rate
        )
        db.add(db_inv_line)
        
    new_invoice.qr_code_hash = compute_qr_seal(db, new_invoice)
        
    db.commit()
    db.refresh(order)
    
    # Attach NF525 ref to order temporarily if needed (we can return it in the schema, but order schema doesn't have it yet)
    # We will just return the order.
    return order
