"""Synthetic PROGES layout regression tests. No customer PDF or contact details."""
import hashlib

import fitz
import pytest
from fastapi import HTTPException
from backend.services import workshop_pdf_import as service


def croquis_pdf(*, ambiguous=False, invalid=False, duplicate=False):
    with fitz.open() as doc:
        quote = doc.new_page()
        quote.insert_text((40, 35), "Devis N° PVC999888\nSociété CLIENT SYNTHETIQUE", fontsize=10)
        quote.insert_text((100, 100), "Qté Désignation L H P.U. HT P.T. HT", fontsize=10)
        rows = [(2, 510, 710, "Blanc"), (1, 850, 1390, "Gris"), (1, 750, 1390, "Ivoire")]
        if ambiguous:
            rows.append(rows[2])
        for index, (q, w, h, color) in enumerate(rows):
            quote.insert_text((100, 150 + index * 130),
                f"{q}\n{w}\n{h}\n100,00\n200,00\nKOMMERLING 76 ADVANCED\nFinition : {color}\nFenetre", fontsize=10)
        plan = doc.new_page()
        plan.insert_text((30, 15), "Edition du croquis des châssis: PVC999888", fontsize=10)
        cells = [(8, 35, "0000000001", 1, 750, 1390), (300, 35, "0000000002", 2, 510, 710), (8, 430, "0000000003", 1, 850, 1390)]
        for x, y, ref, q, w, h in cells:
            if invalid and ref == "0000000002":
                q = 1.5
            plan.insert_text((x, y), f"Repère : {ref}\nDORM TEST 4 cotes\nQuantité : {q} L : {w}.0 H : {h}.0", fontsize=10)
            plan.draw_rect(fitz.Rect(x + 25, y + 50, x + 150, y + 180))
            plan.insert_text((x, y + 230), f"Instruction {ref} : verifier la ventilation", fontsize=9)
        plan.insert_text((8, 825), "Page n° 1", fontsize=10)
        if duplicate:
            repeated = doc.new_page()
            repeated.insert_text((30, 15), "Edition du croquis des châssis: PVC999888", fontsize=10)
            repeated.insert_text((8, 35), "Repère : 0000000001\nQuantité : 3 L : 750.0 H : 1390.0", fontsize=10)
        return doc.tobytes()


def test_spatial_cells_preserve_reperes_quantities_and_commercial_matching():
    content = croquis_pdf()
    result = service.parse_workshop_pdf(content)
    assert result["reference"] == "PVC999888"
    assert result["client_name"] == "Société CLIENT SYNTHETIQUE"
    assert [(p["reference"], p["quantity"], p["width"], p["height"]) for p in result["positions"]] == [
        ("0000000001", 1, 750, 1390), ("0000000002", 2, 510, 710), ("0000000003", 1, 850, 1390)]
    assert [p["color"] for p in result["positions"]] == ["Ivoire", "Blanc", "Gris"]
    assert all(p["system_type"] == "KOMMERLING 76 ADVANCED" for p in result["positions"])
    with fitz.open(stream=content, filetype="pdf") as doc:
        for position, crop in zip(result["positions"], result["_crops"]):
            text = doc[crop["page"]].get_text(clip=fitz.Rect(crop["rect"]))
            assert text.count("Repère") == 1
            assert position["reference"] in text
            assert "verifier la ventilation" in text
            assert "verifier la ventilation" in position["instructions"]
            assert "verifier la ventilation" not in position["description"]
            assert "P.U." not in text
            assert crop["technical"]["format"] == "croquis-proges"


def test_ambiguous_commercial_rows_do_not_supply_color_or_system():
    first = service.parse_workshop_pdf(croquis_pdf(ambiguous=True))["positions"][0]
    assert first["color"] is None and first["system_type"] is None
    assert any("ambiguïté" in w for w in first["warnings"])


def test_invalid_quantity_is_not_rounded_or_silently_discarded():
    result = service.parse_workshop_pdf(croquis_pdf(invalid=True))
    assert len(result["positions"]) == 2
    assert any("0000000002" in w and "invalides" in w for w in result["warnings"])


def test_repeated_repere_is_not_summed_and_conflict_is_visible():
    result = service.parse_workshop_pdf(croquis_pdf(duplicate=True))
    assert len(result["positions"]) == 3
    assert result["positions"][0]["quantity"] == 1
    assert any("différentes" in w for w in result["positions"][0]["warnings"])


def test_plain_price_table_cannot_create_workshop_positions():
    content = croquis_pdf()
    with fitz.open(stream=content, filetype="pdf") as doc:
        doc.delete_page(1)
        result = service.parse_workshop_pdf(doc.tobytes())
    assert result["positions"] == []


def test_empty_preview_can_be_reimported_with_original_source_and_audit_backup(tmp_path, monkeypatch):
    monkeypatch.setenv("WORKSHOP_IMPORT_DIR", str(tmp_path / "private"))
    content = croquis_pdf()
    real_parser = service.parse_workshop_pdf
    def legacy(data):
        result = real_parser(data)
        return {**result, "positions": [], "_crops": []}
    monkeypatch.setattr(service, "parse_workshop_pdf", legacy)
    empty = service.create_preview(content, "original-owner")
    folder = tmp_path / "private" / empty["source_id"]
    old_manifest = (folder / "manifest.json").read_bytes()
    monkeypatch.setattr(service, "parse_workshop_pdf", real_parser)
    preview = service.create_preview(content, "second-owner")
    assert len(preview["positions"]) == 3
    assert (folder / "source.pdf").read_bytes() == content
    assert service.resolve_preview(preview["source_id"])["owner"] == "original-owner"
    assert len(service.resolve_preview(preview["source_id"])["visual_paths"]) == 3
    assert [p.read_bytes() for p in (tmp_path / "private").glob(".empty-preview-*.json")] == [old_manifest]
    current = (folder / "manifest.json").read_bytes()
    assert service.create_preview(content, "third-owner") == preview
    assert (folder / "manifest.json").read_bytes() == current


def test_empty_preview_refresh_render_failure_leaves_manifest_unchanged(tmp_path, monkeypatch):
    monkeypatch.setenv("WORKSHOP_IMPORT_DIR", str(tmp_path / "private"))
    content = croquis_pdf(); real_parser = service.parse_workshop_pdf
    monkeypatch.setattr(service, "parse_workshop_pdf", lambda data: {**real_parser(data), "positions": [], "_crops": []})
    empty = service.create_preview(content, "owner")
    folder = tmp_path / "private" / empty["source_id"]
    manifest = (folder / "manifest.json").read_bytes()
    monkeypatch.setattr(service, "parse_workshop_pdf", real_parser)
    def failure(*args, **kwargs):
        raise RuntimeError("synthetic render failure")
    monkeypatch.setattr(fitz.Page, "get_pixmap", failure)
    with pytest.raises(RuntimeError):
        service.create_preview(content, "owner")
    assert (folder / "manifest.json").read_bytes() == manifest
    assert service.resolve_preview(empty["source_id"])["preview"]["positions"] == []


# Drawing-only import: synthetic source, never a customer document.
def dimensioned_raster_cell(*, two_images=False):
    with fitz.open() as image_doc:
        canvas = image_doc.new_page(width=200, height=240)
        canvas.draw_rect(fitz.Rect(35, 25, 150, 195))
        canvas.insert_text((65, 220), "740 mm", fontsize=12)
        raster = canvas.get_pixmap(alpha=False).tobytes("png")
    with fitz.open() as doc:
        page = doc.new_page()
        page.insert_text((30, 15), "Edition du croquis des châssis: PVC999888", fontsize=10)
        page.insert_text((8, 40), "Repère : R1\nQuantité : 1 L : 740 H : 1380", fontsize=10)
        page.insert_image(fitz.Rect(35, 95, 235, 335), stream=raster)
        if two_images:
            page.insert_image(fitz.Rect(300, 95, 500, 335), stream=raster)
        page.insert_text((8, 400), "Instruction technique séparée : ventilation à vérifier", fontsize=10)
        page.insert_text((8, 825), "Page n° 1", fontsize=10)
        return doc.tobytes()


def test_croquis_raster_keeps_dimensioned_image_without_cell_header_or_notes():
    content = dimensioned_raster_cell()
    result = service.parse_workshop_pdf(content)
    position, = result["positions"]
    crop, = result["_crops"]
    assert (position["width"], position["height"]) == (740, 1380)
    assert crop["technical"]["rect"] == [35, 95, 235, 335]
    assert "ventilation" in position["instructions"]
    assert "ventilation" not in position["description"]
    with fitz.open(stream=content, filetype="pdf") as doc:
        assert doc[0].get_text(clip=fitz.Rect(crop["technical"]["rect"])).strip() == ""


def test_croquis_preview_uses_drawing_bounds_and_preserves_original_pdf(tmp_path, monkeypatch):
    monkeypatch.setenv("WORKSHOP_IMPORT_DIR", str(tmp_path / "private"))
    content = dimensioned_raster_cell()
    preview = service.create_preview(content, "synthetic-office")
    source = service.resolve_preview(preview["source_id"])
    assert source["source_path"] and open(source["source_path"], "rb").read() == content
    pix = fitz.Pixmap(str(source["visual_paths"][0]))
    assert (pix.width, pix.height) == (280, 336)


def test_croquis_multiple_images_are_not_automatically_published_as_a_whole_cell():
    result = service.parse_workshop_pdf(dimensioned_raster_cell(two_images=True))
    assert result["_crops"][0]["technical"] is None
    assert any("sélection manuelle" in warning for warning in result["positions"][0]["warnings"])


def test_vector_croquis_excludes_prose_but_keeps_its_shape():
    content = croquis_pdf()
    result = service.parse_workshop_pdf(content)
    with fitz.open(stream=content, filetype="pdf") as doc:
        for crop in result["_crops"]:
            assert crop["technical"]
            rect = fitz.Rect(crop["technical"]["rect"])
            text = doc[crop["page"]].get_text(clip=rect)
            assert "Repère" not in text and "Instruction" not in text
            assert rect.height < 150


def test_legacy_preview_presentation_refresh_does_not_rewrite_signed_assets(tmp_path, monkeypatch):
    monkeypatch.setenv("WORKSHOP_IMPORT_DIR", str(tmp_path / "private"))
    content = dimensioned_raster_cell(); real = service.parse_workshop_pdf
    def legacy(data):
        result = real(data)
        for position in result["positions"]:
            position["description"] = "Ancien extrait avec instruction"
            position.pop("instructions", None)
        return result
    monkeypatch.setattr(service, "parse_workshop_pdf", legacy)
    saved = service.create_preview(content, "owner")
    folder = tmp_path / "private" / saved["source_id"]
    before = {p.name:p.read_bytes() for p in folder.iterdir()}
    monkeypatch.setattr(service, "parse_workshop_pdf", real)
    current = service.create_preview(content, "owner")
    assert "ventilation" in current["positions"][0]["instructions"]
    assert "ventilation" not in current["positions"][0]["description"]
    assert {p.name:p.read_bytes() for p in folder.iterdir()} == before


def test_instructions_do_not_refresh_when_source_geometry_differs():
    saved={"positions":[{"reference":"R1","source_page":1,"quantity":1,"width":10,"height":20,"material":"PVC","description":"ancienne"}]}
    parsed={"positions":[{**saved["positions"][0],"width":11,"description":"nouvelle","instructions":"instruction"}]}
    assert service._current_preview_content(saved,parsed) == saved


def test_import_confirmation_keeps_instructions_separate_from_private_notes(tmp_path, monkeypatch):
    from backend.routers.v2_workshop_imports import ConfirmImport, confirmed_payload
    monkeypatch.setenv("WORKSHOP_IMPORT_DIR", str(tmp_path / "private"))
    preview = service.create_preview(dimensioned_raster_cell(), "owner")
    preview["positions"][0]["material"] = "PVC"
    model = ConfirmImport(source_id=preview["source_id"], reference=preview["reference"],
                          client_name="CLIENT SYNTHETIQUE", positions=preview["positions"])
    model.positions[0].notes = "Note privée synthétique"
    payload = confirmed_payload(model, service.resolve_preview(preview["source_id"]))
    assert payload["bureau_source"]["instructions"]["R1"] == preview["positions"][0]["instructions"]
    assert payload["positions"][0]["notes"] == "Note privée synthétique"
    assert "Note privée" not in payload["bureau_source"]["instructions"]["R1"]


def test_empty_instructions_do_not_change_legacy_confirmation_shape(tmp_path, monkeypatch):
    from backend.routers.v2_workshop_imports import ConfirmImport, confirmed_payload
    monkeypatch.setenv("WORKSHOP_IMPORT_DIR", str(tmp_path / "private"))
    preview = service.create_preview(dimensioned_raster_cell(), "owner")
    preview["positions"][0].update(material="PVC", instructions=None)
    model = ConfirmImport(source_id=preview["source_id"], reference=preview["reference"],
                          client_name="CLIENT SYNTHETIQUE", positions=preview["positions"])
    payload = confirmed_payload(model, service.resolve_preview(preview["source_id"]))
    assert "instructions" not in payload["bureau_source"]
    assert "instructions" not in payload["positions"][0]
