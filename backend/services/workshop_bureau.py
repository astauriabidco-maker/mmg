"""Pure bureau control rules. Technical assertions are explicit human checks, never inferred consent."""
import hashlib
import json

DOCUMENT_CHECKS = ('authorized', 'version_checked', 'counts_checked')
POSITION_CHECKS = ('quantity', 'dimensions', 'configuration', 'visual', 'opening')


def technical_snapshot(positions):
    return hashlib.sha256(json.dumps([
        {key: float(p[key]) if key in ('width', 'height') and p.get(key) is not None else p.get(key) for key in ('reference', 'quantity', 'width', 'height', 'material',
                                     'position_type', 'color', 'system_type', 'notes', 'visual_url')}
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
        if p.get('material') not in ('PVC', 'ALU'):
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
        flags = source.get('positions', {}).get(ref, {}).get('warnings', [])
        if any('différentes' in warning for warning in flags) and not row.get('resolution', '').strip():
            missing('résoudre les valeurs contradictoires dans le PDF')
    if not positions: errors.append('Aucune position à transmettre')
    return errors
