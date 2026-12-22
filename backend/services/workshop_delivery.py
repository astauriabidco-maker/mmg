"""One draft derived from each signed workshop order. Only confirmed dispatches persist."""
from collections import Counter
from .. import models as m


def covered(notes):
    quantities = Counter()
    legacy = set()
    for note in notes:
        if note.workshop_manifest:
            for row in note.workshop_manifest["lines"]:
                quantities[row["id"]] += row["quantity"]
        elif note.order_id:
            legacy.add(note.order_id)
    return quantities, legacy


def delivered_ids(db, sale_id, orders):
    counts, ids = covered(db.query(m.DeliveryNote).filter_by(sale_order_id=sale_id, status="DELIVERED"))
    return ids | {p.id for p in orders if p.quantity and counts[p.id] >= p.quantity}


def remaining(batch, notes):
    counts, legacy = covered(notes)
    lines = []
    for p in sorted(batch.positions, key=lambda p: p.id):
        left = (p.quantity or 0) - counts[p.id]
        if p.id in legacy or left <= 0:
            continue
        dims = f"{p.width:g} × {p.height:g} mm" if p.width and p.height else ""
        label = " · ".join(filter(None, [getattr(p.material, "value", None), p.system_type, p.color, dims]))
        lines.append(dict(id=p.id, reference=p.position_reference or p.reference, label=label or "Ouvrage",
                          quantity=left, total=p.quantity))
    return lines
