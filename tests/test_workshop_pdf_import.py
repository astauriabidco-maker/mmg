"""Synthetic PDFs only; no client documents, databases or credentials.

The parent runs this module inside the protected Mac validation pool.
"""
import hashlib
import json
import os
from types import SimpleNamespace

import fitz
import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from pydantic import ValidationError

from backend.services import workshop_pdf_import as service
from backend.routers import v2_workshop_imports as routes
from backend.routers import v2_workshop as workshop_routes


def pdf_bytes(*pages):
    with fitz.open() as document:
        for text in pages:
            page = document.new_page(width=595, height=842)
            page.insert_text((40, 40), text, fontsize=10)
        return document.tobytes()


PVC = """Offre Nouveau document
PVC99999999-TEST
Client : CLIENT SYNTHETIQUE
Materiau : PVC
Position : 1 Quantite : 2 Largeur 1265 mm Hauteur 400 mm
Article : Fenetre fixe
Systeme : PVC TEST
Couleur : Blanc
Position : ACC-4 Quantite : 3
Article : Corniere PVC
Position : ACC-5 Quantite : 2
Article : Accessoire de finition
"""


@pytest.fixture
def private_storage(tmp_path, monkeypatch):
    monkeypatch.setenv("WORKSHOP_IMPORT_DIR", str(tmp_path / "private-workshop"))
    return tmp_path / "private-workshop"


@pytest.mark.parametrize(("fields", "expected"), [
    ("Date de fin atelier : 18/12/2026\nDate de livraison : 22/12/2026", "2026-12-18"),
    ("Échéance atelier : 2026-12-18", "2026-12-18"),
    ("Date prévue de fin de fabrication\n18 déc. 2026", "2026-12-18"),
    ("Fin de production prévue le 18-12-2026", "2026-12-18"),
    ("Date de livraison : 22/12/2026\nDate du devis : 02/12/2026", None),
    ("Fin de fabrication : 31/02/2026", None),
    ("Date de fin atelier : 18/12/2026 ou 21/12/2026", None),
    ("Date de fin atelier : 18/12/2026\nFin de fabrication : 19/12/2026", None),
    ("Date de fin atelier : 18/12/2026\nFin de fabrication : 18.12.2026", "2026-12-18"),
])
def test_workshop_due_date_requires_an_explicit_unambiguous_end_date(fields, expected):
    preview = service.parse_workshop_pdf(pdf_bytes(fields + "\n" + PVC))
    assert preview["workshop_due_date"] == expected
    assert len(preview["positions"]) == 3


def test_workshop_due_date_does_not_read_legal_terms_or_plans():
    preview = service.parse_workshop_pdf(pdf_bytes(
        PVC + "\nConditions générales de vente\nDate de fin atelier : 18/12/2026",
        "Plan annexe\nDate de fin de fabrication : 19/12/2026",
    ))
    assert preview["workshop_due_date"] is None


def test_workshop_due_date_refreshes_legacy_preview_without_rewriting_manifest(private_storage, monkeypatch):
    content = pdf_bytes("Date de fin atelier : 18/12/2026\n" + PVC)
    parse = service.parse_workshop_pdf

    def legacy_parse(data):
        preview = parse(data)
        preview.pop("workshop_due_date")
        return preview

    monkeypatch.setattr(service, "parse_workshop_pdf", legacy_parse)
    original = service.create_preview(content, "bureau-test")
    manifest = private_storage / original["source_id"] / "manifest.json"
    signed = manifest.read_bytes()
    monkeypatch.setattr(service, "parse_workshop_pdf", parse)
    refreshed = service.create_preview(content, "bureau-test")
    assert refreshed["source_id"] == original["source_id"]
    assert refreshed["workshop_due_date"] == "2026-12-18"
    assert manifest.read_bytes() == signed


def test_pvc_header_dimensions_without_colons_and_accessories():
    result = service.parse_workshop_pdf(pdf_bytes(PVC))
    assert result["reference"] == "PVC99999999-TEST"
    assert result["client_name"] == "CLIENT SYNTHETIQUE"
    assert len(result["positions"]) == 3
    first, fourth, fifth = result["positions"]
    assert first["reference"] == "1"
    assert first["quantity"] == 2 and isinstance(first["quantity"], int)
    assert (first["width"], first["height"]) == (1265, 400)
    assert first["material"] == "PVC"
    assert first["position_type"] == "FABRICATION"
    for accessory in (fourth, fifth):
        assert accessory["position_type"] == "ACCESSORY"
        assert accessory["width"] is None and accessory["height"] is None
        assert any("longueur" in warning for warning in accessory["warnings"])


def test_apr_non_numeric_reference_multiline_and_measure_units():
    result = service.parse_workshop_pdf(pdf_bytes("""DEVIS N° APR-TEST-001
Nom du client : CLIENT DEMO
Aluminium
BAT D-A
2 Pce
Porte deux vantaux
Dimensions : 120 cm x 210 cm
Gamme : TEST ALU
RAL 7016
"""))
    position, = result["positions"]
    assert position["reference"] == "BAT D-A"
    assert position["quantity"] == 2
    assert (position["width"], position["height"]) == (1200, 2100)
    assert position["source_page"] == 1
    assert position["system_type"] == "TEST ALU"
    assert position["color"].startswith("RAL 7016")


@pytest.mark.parametrize("body", [
    "BAT D\nGauche\n1 Pce\nPorte ALU\n1200 x 2100 mm\nBAT D\nDroit\n2 Pce\nPorte ALU\n1300 x 2100 mm",
    "BAT D 1 Pce\nGauche\nPorte ALU\n1200 x 2100 mm\nBAT D 2 Pce\nDroit\nPorte ALU\n1300 x 2100 mm",
])
def test_ars_handed_references_and_explicit_client_priority(body):
    result = service.parse_workshop_pdf(pdf_bytes("Nom d'affaire : AFFAIRE DEMO\nClient Nom du client:\nCLIENT ARS DEMO\n" + body))
    assert result["client_name"] == "CLIENT ARS DEMO"
    assert [p["reference"] for p in result["positions"]] == ["BAT D Gauche", "BAT D Droit"]
    assert [p["quantity"] for p in result["positions"]] == [1, 2]


def test_ferrures_in_window_description_do_not_classify_as_accessory():
    result = service.parse_workshop_pdf(pdf_bytes("F01 1 Pce\nArticle : Fenetre PVC\nFerrures et accessoires inclus\nDimensions : 1200 x 1400 mm"))
    assert result["positions"][0]["position_type"] == "FABRICATION"


def test_empty_client_above_bank_header_and_pvc_article_without_colon():
    result = service.parse_workshop_pdf(pdf_bytes(
        "Nom du client :\nRIB Intitule du Compte\nNom d'affaire : CHANTIER DEMO",
        "Position 4 Quantite 1 mm mm\nVue interieure Systeme KOMMERLING 76\n"
        "Article Corniere 100x100mm\n1 LARGEUR POUR POS 1-2-3",
    ))
    assert result["client_name"] == ""
    assert "Client non identifié : à renseigner." in result["warnings"]
    position, = result["positions"]
    assert position["position_type"] == "ACCESSORY"
    assert (position["width"], position["height"]) == (None, None)
    assert "1 LARGEUR POUR POS 1-2-3" in position["description"]


def test_legal_page_and_annex_footer_never_add_duplicate_positions():
    result = service.parse_workshop_pdf(pdf_bytes(
        "BAT D 1 Pce\nGauche\nPorte ALU\n1200 x 2100 mm",
        "Pos.BAT D\nGauche\nPlan de porte\nFerrure 4 Pce",
        "Conditions generales de vente\nARTICLE 7 Pce\nNe doit pas devenir une position",
    ))
    assert len(result["positions"]) == 1
    assert result["positions"][0]["source_page"] == 1
    assert any("repère exact page 2" in warning for warning in result["positions"][0]["warnings"])
    assert "Conditions generales" not in result["positions"][0]["description"]


def test_ambiguous_annex_does_not_merge_left_and_right():
    result = service.parse_workshop_pdf(pdf_bytes(
        "BAT D 1 Pce\nGauche\nPorte ALU\n1200 x 2100 mm\nBAT D 1 Pce\nDroit\nPorte ALU\n1200 x 2100 mm",
        "Pos.BAT D\nPlan annexe\nFerrure 8 Pce",
    ))
    assert len(result["positions"]) == 2
    assert any("sans correspondance exacte" in warning for warning in result["warnings"])
    assert all(crop["page"] == 0 for crop in result["_crops"])


def test_repeated_position_not_summed_and_conflicting_values_warn():
    result = service.parse_workshop_pdf(pdf_bytes(
        "F-A 1 Pce\nFenetre PVC\n1200 x 1400 mm",
        "F-A 3 Pce\nFenetre PVC\n1500 x 1400 mm",
    ))
    assert len(result["positions"]) == 1
    assert result["positions"][0]["quantity"] == 1
    assert any("différentes" in warning for warning in result["positions"][0]["warnings"])


def test_cgv_on_position_page_does_not_discard_position_or_pollute_crop():
    result = service.parse_workshop_pdf(pdf_bytes("F-A 1 Pce\nFenetre PVC\n1200 x 1400 mm\nConditions generales de vente\nClause privee"))
    assert len(result["positions"]) == 1
    assert "Clause" not in result["positions"][0]["description"]
    assert result["_crops"][0]["rect"][3] < 150


def test_no_invented_positions_for_scan_or_unrecognized_pdf():
    result = service.parse_workshop_pdf(pdf_bytes("PDF sans texte de position reconnu"))
    assert result["positions"] == []
    assert any("Aucune position" in warning for warning in result["warnings"])


@pytest.mark.parametrize("content", [b"not a pdf", b"%PDF-invalid"])
def test_invalid_pdf_is_rejected(content):
    with pytest.raises(ValueError):
        service.parse_workshop_pdf(content)


def test_content_addressed_private_preview_is_signed_and_reusable(private_storage):
    content = pdf_bytes(PVC)
    preview = service.create_preview(content, "bureau-test")
    source_id = hashlib.sha256(content).hexdigest()
    assert preview["source_id"] == source_id
    assert "_crops" not in preview
    resolved = service.resolve_preview(source_id)
    assert resolved["owner"] == "bureau-test"
    assert resolved["source_path"] == str(private_storage / source_id / "source.pdf")
    assert set(resolved["visual_paths"]) == {0, 1, 2}
    assert preview["positions"][0]["visual_url"] == f"/v2/workshop-imports/{source_id}/visual/0"
    assert service.create_preview(content, "autre-bureau") == preview
    for name in ("source.pdf", "manifest.json", "position-0.png"):
        assert (private_storage / source_id / name).stat().st_mode & 0o077 == 0


def test_horizontal_manufacturing_crop_keeps_the_complete_technical_block():
    from backend.services.workshop_manufacturing_import import horizontal_with_annotations

    with fitz.open() as document:
        page = document.new_page(width=595, height=842)
        page.insert_text((20, 578), "2x   Fermeture de recette\n4x   Paumelle de recette",
                         fontsize=6, lineheight=1)
        page.insert_text((20, 590), "28mm  0,85 m²   401 x 2112mm", fontsize=6)
        page.insert_text((300, 750), "Nom d'affaire: DONNÉE PRIVÉE", fontsize=10)
        before = fitz.Rect(15, 400, 430, 578)
        actual = horizontal_with_annotations(page, before)
        kept = page.get_text(clip=actual)
        assert "Fermeture de recette" in kept
        assert "Paumelle de recette" in kept
        assert "401 x 2112mm" in kept
        assert "DONNÉE PRIVÉE" not in kept
        assert list(actual)[:3] == list(before)[:3]
        assert horizontal_with_annotations(page, actual) == actual


def test_horizontal_manufacturing_crop_excludes_a_rotated_dimension_from_a_a():
    from backend.services.workshop_manufacturing_import import horizontal_with_annotations

    with fitz.open() as document:
        page = document.new_page(width=595, height=842)
        page.insert_text((333, 260), "A-A", fontsize=6)
        page.insert_text((337.8, 430), "927,6", fontsize=5, rotate=90)
        page.insert_text((310, 426), "30", fontsize=6)
        page.insert_text((300, 750), "Nom d'affaire: DONNÉE PRIVÉE", fontsize=10)
        boundary = page.search_for("A-A")[0].x0
        adjacent = page.search_for("927,6")[0]
        before = fitz.Rect(15, 400, boundary + 1, 590)
        assert adjacent.x0 < before.x1 < adjacent.x1
        actual = horizontal_with_annotations(page, before)
        assert actual.x1 == adjacent.x0
        assert "30" in page.get_text(clip=actual)
        assert horizontal_with_annotations(page, actual) == actual


def test_workshop_ticket_recovers_aligned_cut_label_in_new_and_saved_import(tmp_path):
    from backend.services.workshop_manufacturing_import import _ticket_lines, restore_wrapped_cut_labels

    row = "         1 (1) Pce 4935          Dormant bi-rail avec goulotte à double         1 690,0    45° - 45°"
    wrapped = " " * row.index("Dormant") + "gorge à tôle"
    glazing = "Vitrage\n1 (1) Pce  401  2112  28,0  DV de test"
    cuts, _ = _ticket_lines([(1, "\n".join(("Profilés", row, wrapped, glazing)))], 1)
    cut, = cuts
    assert cut["designation"] == "Dormant bi-rail avec goulotte à double gorge à tôle"
    assert (cut["reference"], cut["length"], cut["angles"], cut["quantity"]) == ("4935", "1690,0", [45, 45], 1)
    saved_cut = {**cut, "designation": "Dormant bi-rail avec goulotte à double"}
    mismatched_cut = {**saved_cut, "length": "1600,0"}
    ticket_path = tmp_path / "ticket.pdf"
    with fitz.open() as ticket:
        page = ticket.new_page(width=595, height=842)
        page.insert_text((40, 40), "\n".join(("Profilés", row, wrapped)), fontname="cour", fontsize=8)
        ticket.save(ticket_path)
    sheet = {"manufacturing": {"cuts": [saved_cut, mismatched_cut]}}
    restore_wrapped_cut_labels([sheet], ticket_path)
    assert saved_cut == cut
    assert mismatched_cut["designation"].endswith(" à double")
    restore_wrapped_cut_labels([sheet], ticket_path)
    assert saved_cut == cut


def test_legacy_signed_preview_corrects_suggestions_without_rewriting_source(private_storage, monkeypatch):
    content = pdf_bytes("Position 4 Quantite 1 mm mm\nVue interieure Systeme PVC\nArticle Corniere 100x100mm")
    parse = service.parse_workshop_pdf

    def legacy_parse(data):
        preview = parse(data)
        preview.update(client_name="RIB Intitule du Compte", warnings=[])
        preview["positions"][0].update(position_type="FABRICATION", width=100, height=100, warnings=[])
        return preview

    monkeypatch.setattr(service, "parse_workshop_pdf", legacy_parse)
    original = service.create_preview(content, "bureau-test")
    manifest_path = private_storage / original["source_id"] / "manifest.json"
    signed_manifest = manifest_path.read_bytes()

    monkeypatch.setattr(service, "parse_workshop_pdf", parse)
    corrected = service.create_preview(content, "bureau-test")
    position, = corrected["positions"]
    assert corrected["client_name"] == ""
    assert (position["position_type"], position["width"], position["height"]) == ("ACCESSORY", None, None)
    assert position["visual_url"] == original["positions"][0]["visual_url"]
    assert manifest_path.read_bytes() == signed_manifest


def test_failed_render_does_not_block_reimport(private_storage, monkeypatch):
    content = pdf_bytes(PVC)
    original = fitz.Page.get_pixmap

    def fail_render(*args, **kwargs):
        raise RuntimeError("Synthetic rendering failure")

    monkeypatch.setattr(fitz.Page, "get_pixmap", fail_render)
    with pytest.raises(RuntimeError, match="Synthetic rendering failure"):
        service.create_preview(content, "bureau-test")
    assert not (private_storage / hashlib.sha256(content).hexdigest()).exists()
    assert list(private_storage.iterdir()) == []
    monkeypatch.setattr(fitz.Page, "get_pixmap", original)
    preview = service.create_preview(content, "bureau-test")
    assert service.resolve_preview(preview["source_id"])["visual_paths"]


@pytest.mark.parametrize("asset", ["source.pdf", "position-0.png"])
def test_modified_source_or_crop_is_rejected(private_storage, asset):
    preview = service.create_preview(pdf_bytes(PVC), "bureau-test")
    (private_storage / preview["source_id"] / asset).write_bytes(b"modified")
    with pytest.raises(HTTPException) as exc:
        service.resolve_preview(preview["source_id"])
    assert exc.value.status_code == 409


def test_manifest_modification_without_valid_hmac_is_rejected(private_storage):
    preview = service.create_preview(pdf_bytes(PVC), "bureau-test")
    path = private_storage / preview["source_id"] / "manifest.json"
    envelope = json.loads(path.read_text())
    envelope["manifest"]["preview"]["positions"][0]["quantity"] = 100
    path.write_text(json.dumps(envelope))
    with pytest.raises(HTTPException) as exc:
        service.resolve_preview(preview["source_id"])
    assert exc.value.status_code == 409


def test_symlinked_asset_and_traversing_source_ids_are_rejected(private_storage, tmp_path):
    preview = service.create_preview(pdf_bytes(PVC), "bureau-test")
    path = private_storage / preview["source_id"] / "position-0.png"
    other = tmp_path / "other.png"
    other.write_bytes(path.read_bytes())
    path.unlink()
    path.symlink_to(os.path.relpath(other, path.parent))
    with pytest.raises(HTTPException):
        service.resolve_preview(preview["source_id"])
    with pytest.raises(HTTPException) as exc:
        service.resolve_preview("../source.pdf")
    assert exc.value.status_code == 404


def test_public_uploads_cannot_be_configured_as_private_storage(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    monkeypatch.setenv("WORKSHOP_IMPORT_DIR", "uploads/confidential")
    with pytest.raises(RuntimeError, match="hors du stockage public"):
        service._storage_root()


def confirm_model(preview):
    return routes.ConfirmImport(source_id=preview["source_id"], reference=preview["reference"],
                               client_name=preview["client_name"], positions=preview["positions"])


def test_confirmation_reconstructs_urls_pages_and_validates_indexes(private_storage):
    preview = service.create_preview(pdf_bytes(PVC), "bureau-test")
    resolved = service.resolve_preview(preview["source_id"])
    item = confirm_model(preview)
    item.positions[0].visual_url = "https://invalid.example/private-image"
    item.positions[0].source_page = 999
    payload = routes.confirmed_payload(item, resolved)
    assert payload["positions"][0]["visual_url"] == preview["positions"][0]["visual_url"]
    assert payload["positions"][0]["source_page"] == 1
    assert payload["positions"][0]["source_position_index"] == 0
    assert type(payload["positions"][0]["quantity"]) is int
    assert "warnings" not in payload["positions"][0]
    assert payload["source_path"] == resolved["source_path"]
    item.positions = item.positions[1:]
    with pytest.raises(HTTPException):
        routes.confirmed_payload(item, resolved)
    item.positions[0].source_position_index = 1
    item.positions[1].source_position_index = 2
    assert routes.confirmed_payload(item, resolved)["positions"][0]["visual_url"].endswith("/1")
    item.positions[1].source_position_index = 1
    with pytest.raises(HTTPException):
        routes.confirmed_payload(item, resolved)


@pytest.mark.parametrize("changes", [
    {"quantity": True}, {"quantity": 1.5}, {"quantity": 0}, {"quantity": float("inf")},
    {"material": "UNKNOWN"}, {"width": 1200, "height": None}, {"width": float("nan")},
    {"position_type": "WINDOW"}, {"width": None, "height": None},
])
def test_confirm_position_validation_rejects_unsafe_values(changes):
    data = {"reference": "TEST-A", "quantity": 2, "material": "ALU", "width": 1200, "height": 1400}
    data.update(changes)
    with pytest.raises(ValidationError):
        routes.ImportPosition(**data)


def test_confirm_delegates_server_validated_payload_to_execution_service(private_storage, monkeypatch):
    from backend.services import workshop_execution
    preview = service.create_preview(pdf_bytes(PVC), "bureau-test")
    captured = {}
    def create(db, payload, current_user):
        captured.update(payload)
        return {"id": 1, "reference": payload["reference"], "status": "DRAFT"}
    monkeypatch.setattr(workshop_execution, "create_workshop_order", create)
    result = routes.confirm_import(confirm_model(preview), db=object(), current_user={"sub": "bureau-test"})
    assert result["status"] == "DRAFT"
    assert captured["source_id"] == preview["source_id"]
    assert captured["positions"][1]["position_type"] == "ACCESSORY"


def test_private_routes_require_authentication_and_full_pdf_requires_bureau(private_storage, monkeypatch):
    preview = service.create_preview(pdf_bytes(PVC), "bureau-test")
    app = FastAPI()
    app.include_router(routes.router)
    app.dependency_overrides[routes.get_db] = lambda: object()
    with TestClient(app) as client:
        assert client.get(f"/v2/workshop-imports/{preview['source_id']}/source").status_code == 401
        assert client.get(f"/v2/workshop-imports/{preview['source_id']}/visual/0").status_code == 401
        assert client.post('/v2/workshop-imports/preview', files={"file": ("test.pdf", pdf_bytes(PVC), "application/pdf")}).status_code == 401
        app.dependency_overrides[routes.get_current_user] = lambda: {"sub": "operator"}
        monkeypatch.setattr(routes, "_actor", lambda db, user: SimpleNamespace(role_names=["OPERATOR"]))
        monkeypatch.setattr(routes, "_allowed", lambda db, user, *codes: "PROD_VIEW" in codes)
        assert client.get(f"/v2/workshop-imports/{preview['source_id']}/source").status_code == 403
        assert client.get(f"/v2/workshop-imports/{preview['source_id']}/visual/0").status_code == 403


@pytest.mark.parametrize("assigned_to,team,user_team,station,permitted,helper", [
    ("operator", None, None, "PVC_DEBIT", True, False),
    ("other", "TEAM-A", "TEAM-A", "PVC_DEBIT", False, False),
    (None, "TEAM-A", "TEAM-A", "PVC_DEBIT", True, False),
    (None, None, None, "PVC_DEBIT", False, False),
    ("operator", None, None, "OTHER_STATION", False, False),
    ("other", None, None, "PVC_DEBIT", True, True),
    ("other", None, None, "OTHER_STATION", False, True),
])
def test_operator_crop_requires_assignment_and_station(private_storage, monkeypatch, assigned_to, team, user_team, station, permitted, helper):
    preview = service.create_preview(pdf_bytes(PVC), "bureau-test")
    task = SimpleNamespace(assigned_to=assigned_to, team=team, station=station, workshop_members=[SimpleNamespace(user_id=1)] if helper else [])
    user = SimpleNamespace(id=1, username="operator", role="OPERATOR", team=user_team, stations=[SimpleNamespace(code="PVC_DEBIT")])
    position = SimpleNamespace(
        id=1, position_reference="1", visual_url=preview["positions"][0]["visual_url"],
        workshop_batch=SimpleNamespace(status="TO_ASSIGN", source_id=preview["source_id"], bureau_review={"review": {
            "positions": [{"reference": "1", "atelier_crop": {"left": 0, "top": 20, "right": 0, "bottom": 0}}]
        }}),
    )
    db = SimpleNamespace(get=lambda *args: position)
    execution = workshop_routes.service
    monkeypatch.setattr(execution, "actor", lambda db, current: user)
    monkeypatch.setattr(execution, "dispatcher", lambda db, user: False)
    monkeypatch.setattr(execution, "operations", lambda db, position_id: [task])
    if permitted:
        response = workshop_routes.atelier_visual(1, db=db, current_user={"sub": "operator"})
        assert response.media_type == "image/png"
        assert response.headers["cache-control"] == "private, no-store"
        with fitz.open(stream=response.body, filetype="png") as selected, fitz.open(routes.source_visual_path(preview["source_id"], 0)) as raw:
            assert selected[0].rect.height < raw[0].rect.height
        position.workshop_batch.bureau_review = None
        with pytest.raises(HTTPException) as exc:
            workshop_routes.atelier_visual(1, db=db, current_user={"sub": "operator"})
        assert exc.value.status_code == 404
    else:
        with pytest.raises(HTTPException) as exc:
            workshop_routes.atelier_visual(1, db=db, current_user={"sub": "operator"})
        assert exc.value.status_code == 403


def test_crop_prefers_exact_technical_annex_even_when_commercial_page_has_a_drawing():
    with fitz.open(stream=pdf_bytes("F-A 1 Pce\nFenetre PVC\n1200 x 1400 mm", "Pos.F-A\nPlan annexe"), filetype="pdf") as document:
        document[0].draw_rect(fitz.Rect(100, 100, 250, 250), color=(1, 0, 0))
        result = service.parse_workshop_pdf(document.tobytes())
    assert result["_crops"][0]["page"] == 1
    assert result["positions"][0]["source_page"] == 1


def test_explicit_positions_ignore_nested_ventilator_quantity_and_accessory_section_dimensions():
    result = service.parse_workshop_pdf(pdf_bytes('''Offre PVC99999999-DEMO
Client : CLIENT SYNTHETIQUE
KOMMERLING 76
Position : 1 Quantite : 2 Largeur 1265 mm Hauteur 400 mm
Article : Fenetre
Elements supplementaires :
Aerateur fictif
1 PIECES Montage Non
Position : 4 Quantite : 1
Article : Corniere 100x100mm
1 LARGEUR POUR POS 1
'''))
    assert [p['reference'] for p in result['positions']] == ['1', '4']
    assert result['positions'][1]['width'] is None and result['positions'][1]['height'] is None
    assert result['positions'][1]['position_type'] == 'ACCESSORY'


def test_wrapped_handed_reference_after_prices_and_annex_quantity_suffix():
    result = service.parse_workshop_pdf(pdf_bytes('''Commande MMG99999999-DEMO
Client : CLIENT SYNTHETIQUE
Aluminium
BAT B - Etage 1 Pce 2 000,00 2 000,00
Gauche
Vue interieure
chassis 920 mm x 2090 mm
BAT B - Etage 1 Pce 2 000,00 2 000,00
Droit
Vue interieure
chassis 920 mm x 2090 mm
''', '''Pos. BAT B - Etage Gauche, Quantité: 1
Commande: DEMO
Vue exterieure
Plan technique fictif
''', '''Pos. BAT B - Etage Droit, Quantité: 1
Commande: DEMO
Vue exterieure
Plan technique fictif
'''))
    assert [p['reference'] for p in result['positions']] == ['BAT B - Etage Gauche', 'BAT B - Etage Droit']
    assert [crop['page'] for crop in result['_crops']] == [1, 2]


def test_known_cortizo_annex_excludes_cartouche_and_has_explicit_opening(tmp_path):
    with fitz.open() as document:
        commercial = document.new_page()
        commercial.insert_text((20, 90), "BAT D 1 Pce\nPorte ALU 950 x 2100 mm\nSystème : Cortizo COR 70 INDUSTRIAL\nEXT DIN G")
        annex = document.new_page()
        annex.insert_text((18, 43), "Pos. BAT D, Quantité: 1\nSérie : Cortizo COR 70\nVue extérieure")
        annex.draw_rect(fitz.Rect(30, 95, 220, 520), color=(0, 0, 1))
        annex.insert_text((315, 759), "Nom d'affaire : CLIENT FICTIF")
        content = document.tobytes()
    source = tmp_path / "annexe-fictive.pdf"
    source.write_bytes(content)
    result = service.parse_workshop_pdf(content)
    crop, = result["_crops"]
    assert crop["technical"]["page"] == 1
    assert crop["technical"]["rect"][1] > 65
    assert crop["technical"]["rect"][3] < 745
    assert "DIN G" in crop["opening"]
    assert service.render_technical_crop(source, crop["technical"]).startswith(b"\x89PNG")
    assert service._explicit_opening("Int. DIN D") == "Ouverture intérieure · DIN D"
    assert service._explicit_opening("EXT DIN G / INT DIN D") is None


@pytest.mark.parametrize("material, heading", [
    ("ALU", "Cortizo COR 70 INDUSTRIAL Position Prix"),
    ("PVC", "KOMMERLING 76 ADVANCED Position"),
])
def test_known_layout_selects_only_drawing_and_unknown_layout_fails_closed(material, heading):
    with fitz.open() as raster:
        p = raster.new_page(width=160, height=120)
        p.draw_rect(fitz.Rect(10, 10, 150, 110), color=(0, 0, 1))
        png = p.get_pixmap().tobytes("png")
    with fitz.open() as document:
        page = document.new_page()
        page.insert_text((30, 40), heading)
        page.insert_image(fitz.Rect(18, 145, 157, 281), stream=png, keep_proportion=False)
        page.insert_image(fitz.Rect(18, 720, 157, 810), stream=png, keep_proportion=False)
        region = {"page": 0, "rect": [0, 110, 595, 600]}
        candidate = service._technical_crop(page, region, annex=False, material=material)
        assert candidate["rect"] == [18, 145, 157, 281]
        assert service._technical_crop(page, region, annex=False, material="AUTRE") is None
