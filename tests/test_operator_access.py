from backend import models
from backend.core.security import create_access_token, get_password_hash


def test_operator_access_can_be_disabled_and_reactivated_by_current_admin(isolated_client):
    client, sessions = isolated_client
    with sessions.begin() as db:
        db.add(models.Role(name="OPERATOR", permissions=[models.Permission(code="PROD_VIEW")]))
        test_station = models.Station(code="ACIER_RECETTE", display_name="Poste fictif", material="ACIER")
        employee = models.User(username="fictif", role="OPERATOR", access_mode="PIN", invitation_status="ACTIVE",
                               pin_hash=get_password_hash("6543"), stations=[test_station])
        protected = models.User(username="autre-admin", role="ADMIN")
        authorized = models.User(username="bureau-recette", role="ADMIN")
        other = models.User(username="manager-recette", role="MANAGER")
        db.add_all([employee, protected, authorized, other])
        db.flush()
        employee_id, protected_id = employee.id, protected.id

    def headers(name, role):
        token = create_access_token({"sub": name, "role": role, "roles": [role]})
        return {"Authorization": f"Bearer {token}"}

    admin = headers("bureau-recette", "ADMIN")
    worker = headers("fictif", "OPERATOR")
    endpoint = f"/v2/config/users/{employee_id}/operator-access"
    assert client.patch(endpoint, headers=headers("manager-recette", "ADMIN"), json={"is_active": False}).status_code == 403
    assert client.patch(f"/v2/config/users/{protected_id}/operator-access", headers=admin, json={"is_active": False}).status_code == 403
    assert client.patch(endpoint, headers=admin, json={"is_active": "false"}).status_code == 422
    assert client.get("/v2/config/stations", headers=worker).status_code == 200
    assert any(item["id"] == employee_id for item in client.get("/workshop-kiosk/operators?workshop=ACIER").json())
    result = client.patch(endpoint, headers=admin, json={"is_active": False})
    assert result.status_code == 200 and result.json()["is_active"] is False
    assert result.json()["stations"][0]["code"] == "ACIER_RECETTE"
    assert client.get("/v2/config/stations", headers=worker).status_code == 401
    assert not any(item["id"] == employee_id for item in client.get("/workshop-kiosk/operators?workshop=ACIER").json())
    assert client.patch(endpoint, headers=admin, json={"is_active": False}).json()["is_active"] is False
    with sessions() as db:
        assert db.get(models.User, protected_id).is_active is True
    assert client.patch(endpoint, headers=admin, json={"is_active": True}).json()["is_active"] is True
    assert client.get("/v2/config/stations", headers=worker).status_code == 200
