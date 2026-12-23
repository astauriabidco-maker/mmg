"""Retire obsolete default stations without detaching historical tasks or users."""
from .. import models as m
from ..core.time import utcnow
from fastapi import HTTPException

REPLACEMENTS = {
    "ALU_CONTROLE": "ALU_CONTROLES_EMBALLAGES",
    "ALU_EMBALLAGE": "ALU_CONTROLES_EMBALLAGES",
    "PVC_SOUDURE": "PVC_SOUDURE_BAVURE",
    "PVC_VITRAGE": "PVC_VITRAGE_CONTROLE",
    "PVC_CONTROLE": "PVC_VITRAGE_CONTROLE",
    "PVC_EMBALLAGE": "PVC_COLIS_ACCESSOIRES",
}


def retire(db, codes, username):
    if len(codes) != len(REPLACEMENTS) or set(codes) != set(REPLACEMENTS):
        raise HTTPException(422, "Vérifiez les six anciens postes.")
    stations = {s.code: s for s in db.query(m.Station).filter(
        m.Station.archived_at.is_(None)).order_by(m.Station.id).with_for_update().all()}
    from ..seed_stations import DEFAULT_STATIONS
    for code, label, material, idx in DEFAULT_STATIONS:
        if code not in REPLACEMENTS:
            continue
        old, new = stations.get(code), stations.get(REPLACEMENTS[code])
        if not old or not new or old.material != new.material or old.material.value != material or old.display_name != label:
            raise HTTPException(409, "La gamme a changé. Vérifiez les postes avant de continuer.")
    now = utcnow()
    for code in codes:
        stations[code].archived_at = now
        stations[code].archived_by = username
    db.flush()
    return {"archived": sorted(codes)}

