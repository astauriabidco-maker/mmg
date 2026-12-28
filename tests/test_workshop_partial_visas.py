"""Only in-memory synthetic positions. Never generates a delivery in a live workshop."""
from backend import models as m
from backend.services import workshop_supervision as sv, workshop_subcontract
from test_workshop_execution import db, ADMIN, decide, payload, reject, released, workshop


def setup_order(db):
    template = payload()["positions"][0]
    info = released(db, payload(positions=[
        dict(template, reference="P1"), dict(template, reference="P2"),
        dict(template, reference="A1", material="ALU")]))
    batch = db.get(m.WorkshopBatch, info["id"])
    db.add(m.User(username="chef", role="WORKSHOP_PVC_PLIAGE_LEAD", is_active=True))
    for task in sv.tasks_for(db, batch):
        task.status = "DONE"
        task.completed_quantity = task.order.quantity
    sv.after_production(db, batch)
    db.commit()
    return info, batch, {p.position_reference: p.id for p in batch.positions}


def sign(db, info, pid, who=ADMIN, note="Remplacement pendant absence", **kw):
    batch = db.get(m.WorkshopBatch, info["id"])
    group = [p for p in batch.positions if p.id == pid]
    checks = kw.get("checks", [r["id"] for r in sv._rules(batch, group)])
    return decide(db, info, "approve", who, position_ids=[pid], checks=checks, note=note)


def test_partial_authority_motive_and_cross_workshop(db):
    info, batch, ids = setup_order(db)
    chef = {"sub": "chef"}
    p1, p2, alu = ids["P1"], ids["P2"], ids["A1"]
    reject(db, lambda: sign(db, info, alu, chef), 403)
    reject(db, lambda: sign(db, info, p1, note="  "), 422)
    reject(db, lambda: sign(db, info, p1, chef, checks=[]), 422)
    sign(db, info, p1, chef, "")
    assert sv.approved_position_ids(db, batch) == {p1}
    reject(db, lambda: sign(db, info, p1))
    sign(db, info, alu)
    assert not sv.approval(batch)["approved"]
    visible = workshop.list_orders(db, chef)[0]
    assert set(visible["visa"]["position_visas"]) == {str(p1)}
    assert all(r["id"].startswith("PVC-") for r in visible["quality_checks"])
    sign(db, info, p2, chef, "")
    assert sv.approval(batch)["approved"] and batch.status == "DONE"
    assert sv.approval(batch)["position_visas"][str(alu)]["bureau"]
    sv.before_revision(db, batch, {p2})
    assert sv.approved_position_ids(db, batch) == {p1, alu}
    assert not sv.approval(batch)["approved"]


def test_return_pending_and_partial_manifest_lock(db, monkeypatch):
    info, batch, ids = setup_order(db)
    p1, p2 = ids["P1"], ids["P2"]
    monkeypatch.setattr(workshop_subcontract, "pending_position_ids", lambda db,batch: {p2})
    reject(db, lambda: sign(db, info, p2))
    sign(db, info, p1)
    monkeypatch.setattr(workshop_subcontract, "pending_position_ids", lambda db,batch: set())
    sign(db, info, p2)
    db.add(m.DeliveryNote(reference="BL-AT-FICTIF", order_id=p1, status="IN_TRANSIT",
                          workshop_manifest={"batch_id":batch.id,"lines":[{"id":p2,"quantity":1}]}))
    db.commit()
    reject(db, lambda: sv.before_revision(db, batch, {p2}))
    sv.before_revision(db, batch, {p1})
    assert sv.approved_position_ids(db, batch) == {p2}


def test_preexisting_whole_approval_and_single_invalidation(db):
    _, batch, ids = setup_order(db)
    sv.set_approval(batch, {"approved":True, "by":"chef", "revision":1})
    assert sv.approved_position_ids(db, batch) == set(ids.values())
    sv.before_revision(db, batch, {ids["P2"]})
    assert sv.approved_position_ids(db, batch) == {ids["P1"], ids["A1"]}


def test_partial_rework_keeps_other_approved_positions_during_parallel_work(db):
    info, batch, ids = setup_order(db)
    p1, p2 = ids["P1"], ids["P2"]
    sign(db, info, p1)
    target = next(t for t in sv.tasks_for(db, batch) if t.order_id == p2)
    decide(db, info, "rework", task_ids=[target.id], note="Réglage", operator="alice", quantity=1)
    batch.status = "IN_PROGRESS"
    db.commit()
    assert workshop.quality.mine(db, {"sub":"alice"})[0]["quantity"] == 1
    for action in ("start", "submit"):
        workshop.quality.transition(db, batch.id, {"action":action,"note":"Réglé",
            "expected_revision":batch.revision, "request_id":"reprise-"+action}, {"sub":"alice"})
        db.commit()
        assert sv.approved_position_ids(db, batch) == {p1}
    decide(db, info, "corrected", note="Contrôle effectué")
    assert sv.approved_position_ids(db, batch) == {p1}
    sign(db, info, p2)
    assert sv.approved_position_ids(db, batch) == {p1, p2}


def test_pvc_preparation_is_eighth_before_visa_and_sav_on_request(db):
    from test_workshop_execution import action, assign

    codes = ["PVC_PREPARATION", "PVC_DEBIT", "PVC_USINAGE_RENFORT", "PVC_SOUDURE_BAVURE",
             "PVC_ASSEMBLAGE", "PVC_COLIS_ACCESSOIRES", "PVC_VITRAGE_CONTROLE",
             "PVC_PREP_ENL_LIVRAISON"]
    alice = db.query(m.User).filter_by(username="alice").one()
    db.query(m.Station).filter_by(code="PVC_SOUDURE").one().code = codes[3]
    for index, code in enumerate(codes + ["PVC_SAV", "PVC_LIVRAISON"], 1):
        if code in (codes[1], codes[3]):
            continue
        label = "Préparation Livraison / Enlèvement" if code == codes[-1] else code
        alice.stations.append(m.Station(code=code, display_name=label, material="PVC", order_index=5*index))
    db.add(m.User(username="chef", role="WORKSHOP_PVC_PLIAGE_LEAD", is_active=True))
    db.commit()
    assert sv.delivery("PVC_LIVRAISON") and sv.delivery("PVC_LIV")
    assert not sv.delivery(codes[-1])
    info = released(db)
    batch = db.get(m.WorkshopBatch, info["id"])
    pid = batch.positions[0].id
    tasks = info["positions"][0]["operations"]
    assert [t["station"] for t in tasks] == codes
    assert not any(t["delivery"] for t in tasks)
    for task in tasks:
        assign(db, task)
    for task in tasks[:-1]:
        action(db, task, "start", "start-"+task["station"])
        action(db, task, "complete", "end-"+task["station"], quantity=3)
    chef = {"sub": "chef"}
    assert batch.status != "AWAITING_VISA"
    for actor in (chef, ADMIN):
        reject(db, lambda: sign(db, info, pid, actor))
    action(db, tasks[-1], "start", "start-packaging")
    reject(db, lambda: sign(db, info, pid, chef))
    action(db, tasks[-1], "complete", "end-packaging", quantity=3)
    assert batch.status == "AWAITING_VISA"
    assert not sv.approved_position_ids(db, batch)
    sign(db, info, pid, chef, "")
    assert batch.status == "DONE" and sv.approved_position_ids(db, batch) == {pid}
