"""Plan a route change without moving work that has already started."""
from .station_retirement import REPLACEMENTS


def plan_route(batch, tasks, snapshot, configured, approved, delivery, digest):
    def protected(reason):
        return {"route_candidate": False, "route_reason": reason}

    target = [s["code"] for s in configured if not s["optional"]]
    old = [t.station for t in tasks]
    if not tasks or not target or not any(not delivery(c) for c in target):
        return protected("Aucun parcours de fabrication applicable.")
    if approved or batch.status not in ("DRAFT", "TO_ASSIGN", "ASSIGNED", "IN_PROGRESS"):
        return protected("Dossier clôturé ou en attente de visa.")
    if len(set(old)) != len(old):
        return protected("Plusieurs opérations au même poste. Vérification requise.")
    if any(t.id in snapshot["active_lots"] for t in tasks):
        return protected("Lot actif à conserver.")
    if any(t.status == "ISSUE" or t.issue_notes for t in tasks):
        return protected("Incident ou consigne de reprise à conserver.")
    if all(t.status == "DONE" for t in tasks if not delivery(t.station)):
        return protected("Fabrication terminée. Historique conservé.")

    def started(t):
        return (t.status != "PENDING" or t.completed_quantity or t.id in snapshot["worked_ids"]
                or any(snapshot[k].get(t.id) for k in ("sessions", "machine_cycles", "lot_times")))

    frozen = max((i + 1 for i, t in enumerate(tasks) if started(t)), default=0)
    if frozen:
        # A merged station cannot stand in for a partially executed pair of operations.
        anchor = old[frozen - 1]
        if anchor not in target or delivery(anchor) or anchor not in snapshot["stations"]:
            return protected("Dernier poste engagé remplacé. Vérification technique requise.")
        boundary = target.index(anchor)
        mapped = [REPLACEMENTS.get(c, c) if c not in target else c for c in old]
        if (any(c in target[boundary + 1:] for c in mapped[:frozen])
                or any(c in target[:boundary + 1] for c in mapped[frozen:])):
            return protected("Ordre des postes incompatible avec la fabrication engagée.")
        target = old[:frozen] + target[boundary + 1:]
    if frozen and frozen == len(target) and old != target:
        return protected("Aucune étape de remplacement après le poste engagé.")
    if target == old:
        return protected("Étapes restantes déjà à jour." if frozen else "Gamme à jour.")
    for t in tasks[frozen:]:
        if t.station in target:
            continue
        if t.assigned_to or t.team or t.workshop_members:
            return protected("Un ancien poste est affecté. Vérifiez sa réaffectation.")
        if (t.id in snapshot["route_events"] or t.scheduled_start or t.scheduled_end
                or t.estimated_minutes or t.autonomous_allowed or t.priority != batch.priority):
            return protected("Un poste à remplacer contient un historique ou un réglage à conserver.")
    reason = (f"Parcours conservé jusqu’au poste {snapshot['stations'][old[frozen-1]].display_name} inclus."
              if frozen else "Affectations conservées sur les postes identiques.")
    fingerprint = digest([batch.revision, target, frozen,
                          [(t.id, t.station, t.status, t.completed_quantity, t.assigned_to, t.team,
                            sorted(m.user_id for m in t.workshop_members)) for t in tasks]])
    return {"route_candidate": True, "route_reason": reason, "route_target": target,
            "route_frozen": frozen, "route_confirmation": fingerprint}

