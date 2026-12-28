"""Pure bureau control rules. Technical assertions are explicit human checks, never inferred consent."""
import hashlib
import json

from .workshop_materials import WORKSHOP_MATERIALS

DOCUMENT_CHECKS = ('authorized', 'version_checked', 'counts_checked')
POSITION_CHECKS = ('quantity', 'dimensions', 'configuration', 'visual', 'opening')


def technical_snapshot(positions):
    keys = ('reference', 'quantity', 'width', 'height', 'material', 'position_type', 'color', 'system_type', 'notes', 'visual_url')
    if any(p.get('instructions') for p in positions):
        keys += ('instructions',)
    return hashlib.sha256(json.dumps([
        {key: float(p[key]) if key in ('width', 'height') and p.get(key) is not None else p.get(key) for key in keys}
        for p in positions], sort_keys=True, ensure_ascii=False, default=str).encode()).hexdigest()


def bureau_blockers(reference, client, positions, envelope):
    review = (envelope or {}).get('review') or {}
    source = (envelope or {}).get('source') or {}
    errors = []
    if not reference or not client:
        errors.append('Référence et client requis')
    checks = review.get('document', {})
    labels = {'authorized': 'Autorisation de fabrication', 'version_checked': 'Référence et version', 'counts_checked': 'Rapprochement du nombre de positions et des quantités'}
    errors.extend(labels[key] + ' à confirmer' for key in DOCUMENT_CHECKS if checks.get(key) is not True)
    source_refs = set(source.get('positions', {}))
    current_refs = {p['reference'] for p in positions}
    if source_refs and source_refs != current_refs and not review.get('document_resolution', '').strip():
        errors.append('Justifier les positions retirées ou les repères corrigés')
    if any('sans correspondance' in warning or 'répétée' in warning for warning in source.get('warnings', [])) and not review.get('document_resolution', '').strip():
        errors.append('Résoudre les doublons ou plans annexes non associés')
    rows = review.get('positions', [])
    by_ref = {row['reference']: row for row in rows}
    if len(by_ref) != len(rows) or set(by_ref) != current_refs:
        errors.append('Contrôler chaque position une seule fois, avec son repère complet')
    for p in positions:
        ref = p['reference']; row = by_ref.get(ref, {}); verified = row.get('checks', {})
        def missing(message): errors.append(ref + ' : ' + message)
        if not isinstance(p.get('quantity'), int) or p['quantity'] <= 0:
            missing('quantité entière positive requise')
        if p.get('material') not in WORKSHOP_MATERIALS:
            missing('matière à confirmer')
        accessory = p.get('position_type') == 'ACCESSORY'
        required = ('quantity', 'configuration', 'accessories') if accessory else POSITION_CHECKS
        for key in required:
            if verified.get(key) is not True: missing({'quantity':'quantité', 'dimensions':'dimensions et unités', 'configuration':'configuration technique', 'visual':'association et lisibilité du visuel', 'opening':'ouverture et point de vue', 'accessories':'préparation des accessoires'}[key] + ' à contrôler')
        if accessory:
            if not row.get('accessory_preparation', '').strip(): missing('longueurs, unités, nombre de coupes et ouvrages concernés requis')
        else:
            if not p.get('width') or not p.get('height'): missing('dimensions d’ouvrage requises')
            if not p.get('system_type') or not p.get('color'): missing('système et finition requis')
            if not row.get('opening', '').strip(): missing('sens d’ouverture et vue de référence requis')
            if not row.get('technical_document', '').strip(): missing('référence du plan ou document technique contrôlé requise')
        source_sheet = source.get("manufacturing_positions", {}).get(ref)
        if source_sheet and row.get("operator_sheet", {}).get("layout") != source_sheet["layout"]:
            missing("fiche de fabrication à valider avant transmission")
        sheet = source.get("manufacturing_positions", {}).get(ref, {})
        if sheet.get("manufacturing", {}).get("warnings") and not (
                row.get("technical_hold") or row.get("resolution", "").strip()):
            missing("décision technique du Bureau requise")
        flags = source.get('positions', {}).get(ref, {}).get('warnings', [])
        if any('différentes' in warning for warning in flags) and not row.get('resolution', '').strip():
            missing('résoudre les valeurs contradictoires dans le PDF')
    if not positions: errors.append('Aucune position à transmettre')
    return errors


def assess_exceptions(order, facts, review):
    """Derive review requirements from the signed source and the actual saved values."""
    sources = facts["positions"]
    manual = {row["reference"]: row for row in review.get("positions", [])}
    document_issues = []
    if not order["reference"] or not order["client_name"]:
        document_issues.append("Renseigner la référence et le client au bureau.")
    if facts["reference"].casefold() != order["reference"].casefold() or set(sources) != {p["reference"] for p in order["positions"]} or any(
        "sans correspondance" in message or "répétée" in message for message in facts["warnings"]
    ):
        if not review.get("document_resolution", "").strip():
            document_issues.append("Justifier la référence, les repères modifiés, les exclusions ou les annexes sans correspondance.")
    if not order["positions"]:
        document_issues.append("Aucune position à transmettre.")

    rows = []
    for position in order["positions"]:
        ref = position["reference"]
        source = sources.get(ref, {})
        row = manual.get(ref, {})
        accessory = position["position_type"] == "ACCESSORY"
        issues = []
        fields = ("quantity", "position_type", "material") if accessory else ("quantity", "position_type", "material", "width", "height", "color", "system_type")
        changed = [key for key in fields if source.get(key) and position.get(key) != source[key]]
        manufacturing = source.get("manufacturing")
        technical_alerts = manufacturing.get("warnings", []) if manufacturing else []
        if manufacturing and changed:
            issues.append("Les deux PDF techniques doivent être réimportés après une modification technique.")
        deferred = row.get("defer_technical_validation") is True
        if deferred and not technical_alerts:
            issues.append("Le report de validation est réservé aux positions avec une alerte technique.")
        if technical_alerts and not deferred and not row.get("resolution", "").strip():
            issues.append("Renseigner la décision technique du Bureau pour l’alerte du bon d’atelier.")
        source_uncertain = not source or any("différentes" in warning for warning in source.get("warnings", []))
        if source_uncertain or changed:
            if not row.get("resolution", "").strip():
                issues.append("Écart avec le PDF ou repère non rapproché. Justifier la valeur retenue.")
        if not isinstance(position["quantity"], int) or position["quantity"] < 1 or position["material"] not in WORKSHOP_MATERIALS:
            issues.append("Compléter la quantité et la matière.")
        opening = row.get("opening", "").strip() or source.get("opening") or ""
        proges = {}
        if manufacturing and manufacturing.get("format") == "pvc-proges":
            side = manufacturing.get("opening_side", "")
            if opening.startswith("Élévation cotée · "):
                opening = side
            handle = manufacturing.get("handle_height_mm")
            proges = {"side": side, "height": handle, "page": manufacturing["pages"][0],
                      "has_handle": any(part["name"].casefold().startswith("poign") for part in manufacturing["accessories"])}
            if side and not opening.casefold().startswith(side.casefold()):
                issues.append("Le sens d’ouverture diffère de la fiche de fabrication.")
            if proges["has_handle"] and not handle:
                issues.append("Hauteur de poignée absente ou ambiguë sur la fiche de fabrication.")
        crop = source.get("crop") if source.get("source_page") == position.get("source_page") else None
        technical_document = row.get("technical_document", "").strip() or (f"PDF source · page {crop['page'] + 1}" if crop else "")
        manual_crop = row.get("atelier_crop")
        if accessory:
            if not row.get("accessory_preparation", "").strip():
                issues.append("Renseigner les longueurs, les coupes et les ouvrages concernés.")
            crop = None
            manual_crop = None
        else:
            if not all(position.get(key) for key in ("width", "height", "system_type", "color")):
                issues.append("Compléter les cotes, la gamme et la finition.")
            if not opening:
                issues.append("Confirmer le sens d’ouverture et le point de vue.")
            if not technical_document:
                issues.append("Préciser le plan technique vérifié.")
            if manual_crop is None and not crop:
                issues.append("Recadrage à vérifier. Préparer et approuver le plan atelier.")
            if manual_crop is not None and not position.get("visual_url"):
                issues.append("Aucun extrait source disponible pour le recadrage manuel.")
        rows.append({"id": position["id"], "reference": ref, "issues": issues, "opening": opening,
            "technical_document": technical_document, "automatic_crop": crop if manual_crop is None else None,
            **({"proges": proges} if proges else {}),
            "source_index": source.get("index"), "accessory": accessory,
            "suggested_specs": {key: source[key] for key in ("system_type", "color") if not position.get(key) and source.get(key)},
            "source_comparison": {key: source.get(key) for key in fields}, "source_uncertain": source_uncertain,
            **({"technical_alerts": technical_alerts, "manufacturing": True,
                "defer_technical_validation": deferred} if manufacturing else {}),
            "accessory_preparation": row.get("accessory_preparation", ""), "resolution": row.get("resolution", ""), "atelier_crop": manual_crop})
    return {"document_issues": document_issues, "positions": rows}


def proges_pending(assessment, review):
    positions = [item for item in assessment["positions"] if item.get("proges")]
    if not positions:
        return []
    checks = review.get("document", {})
    pending = []
    if not all(checks.get(key) is True for key in ("version_checked", "counts_checked")):
        pending.append("Confirmer les documents et les quantités PVC.")
    by_ref = {row["reference"]: row.get("checks", {}) for row in review.get("positions", [])}
    for position in positions:
        ref = position["reference"]
        if not all(by_ref.get(ref, {}).get(key) is True for key in POSITION_CHECKS):
            pending.append(f"{ref} · Contrôle technique PVC à confirmer.")
    return pending


def completed_exception_review(assessment, review):
    """Record one human authorization together with the derived position checks."""
    return {"document": dict.fromkeys(DOCUMENT_CHECKS, True), "document_resolution": review.get("document_resolution", ""),
        "positions": [{"reference": row["reference"], "checks": dict.fromkeys((*POSITION_CHECKS, "accessories", "atelier_text"), True),
            **{key: row[key] for key in ("opening", "technical_document", "accessory_preparation", "resolution", "atelier_crop")},
            "atelier_auto_crop": row["automatic_crop"],
            **({"defer_technical_validation": True} if row.get("defer_technical_validation") else {})}
            for row in assessment["positions"]]}
