import pytest
from uuid import uuid4

from backend import models as m
from backend.core import security
from backend.services import workshop_internal_activities as activity
from test_workshop_execution import db  # noqa: F401
from test_workshop_internal_activities import client, as_user, send, WORKER, OFFICE, CREATE  # noqa: F401


@pytest.mark.parametrize("case", ["ok", "taken", "paused", "stale", "duplicate", "other", "capability", "operator"])
def test_folding_selection(client, db, case):
    cut = m.Station(code=security.PLIAGE_CUTTING_STATION_CODE, display_name="Coupe", material="AUTRES", order_index=5)
    fold = m.Station(code=security.PLIAGE_STATION_CODE, display_name="Pliage", material="AUTRES", order_index=10)
    db.add_all([cut, fold, m.Role(name=security.PVC_PLIAGE_LEAD_ROLE)])
    bob = db.query(m.User).filter_by(username="bob").one()
    bob.role = security.PVC_PLIAGE_LEAD_ROLE
    bob.stations = [fold, cut]
    bob.secondary_roles = []
    bob.workshop_operator_pin_hash = None
    alice = db.query(m.User).filter_by(username="alice").one()
    alice.stations = [cut] if case == "capability" else [cut, fold]
    db.commit()

    jobs = [send(client, "POST", "", OFFICE, {**CREATE, "category":"folding", "activity_type":kind}, expected=201)
            for kind in ("cutting", "folding")]
    if case == "other":
        jobs[1] = send(client, "POST", "", OFFICE, CREATE, expected=201)
    tasks = [{"id": job["id"], "revision":1} for job in jobs]
    last = db.get(activity.Activity, tasks[1]["id"])
    if case == "paused":
        last.status = "PAUSED"
        last.elapsed_ms = 36000
    if case == "taken":
        last.assignee_id = alice.id
    if case == "duplicate":
        tasks[1] = tasks[0]
    if case == "stale":
        tasks[1]["revision"] = 2
    db.commit()
    data = {"tasks": tasks, "operator_id":alice.id}
    route = "/folding-selection"
    expected = {"ok":200, "other":404, "operator":403, "capability":422, "duplicate":422}.get(case,409)
    key = str(uuid4())
    def call():
        return send(client, "PATCH", route, WORKER if case == "operator" else as_user("bob"), data,
                    expected=expected, request_id=key)
    result = call()
    if case == "ok":
        assert result == call() == {"assigned_ids":[job["id"] for job in jobs]}
        assert db.query(activity.Event).filter_by(action="assign").count() == 2
    else:
        assert db.query(activity.Event).filter_by(action="assign").count() == 0
    db.expire_all()
    first = db.get(activity.Activity, jobs[0]["id"])
    assert first.assignee_id == (alice.id if case == "ok" else None)
    assert first.revision == (2 if case == "ok" else 1)
    assert first.status == "PENDING" and not first.elapsed_ms
    if case == "paused":
        assert last.status == "PAUSED" and last.elapsed_ms == 36000
