from datetime import datetime
import pytest
from fastapi import HTTPException
from test_workshop_execution import db, released, assign, action, ADMIN, ALICE
from test_workshop_goals import goal
from backend.services import workshop_execution as execution, workshop_goals as goals


def test_office_periods(db, monkeypatch):
    for module in (execution, goals):
        monkeypatch.setattr(module, "utcnow", lambda: datetime(2026, 12, 4, 12))
    order = released(db)
    task = order["positions"][0]["operations"][0]
    assign(db, task)
    goal(db, order)
    action(db, task, "start", "start-1")
    action(db, task, "complete", "done-1", quantity=1)
    action(db, task, "complete", "done-1", quantity=1)
    result = goals.office_production(db, ADMIN)
    assert len(result["days"]) == 7
    assert result["days"][-1] == dict(start="2026-12-04", quantity=1, target=3, credited=1)
    monkeypatch.setattr(goals, "utcnow", lambda: datetime(2026, 12, 7, 12))
    assert goals.office_production(db, ADMIN)["weeks"][-1] == dict(
        start="2026-11-30", quantity=1, target=None, credited=0)
    with pytest.raises(HTTPException) as exc:
        goals.office_production(db, ALICE)
    assert exc.value.status_code == 403
