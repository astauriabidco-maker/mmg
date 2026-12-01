"""Synthetic format-boundary and spatial-association tests."""
import fitz
import pytest
from backend.services import workshop_pdf_import as service


def document(*pages):
    with fitz.open() as doc:
        for text in pages:
            page = doc.new_page()
            page.insert_text((40, 45), text, fontsize=10)
        return doc.tobytes()


def test_fabrication_sheet_is_rejected_before_hardware_becomes_positions():
    content = document("FICHE DE FABRICATION\nREPERE : 00001\nQté = 2\nVis 30 Pce\nFenetre 800 x 1200 mm")
    with pytest.raises(ValueError, match="composants ne sont pas des ouvrages"):
        service.parse_workshop_pdf(content)
    with pytest.raises(ValueError, match="lecture dédiée"):
        service.create_preview(content, "synthetic-owner")


def test_native_client_label_is_not_lost_to_horizontal_bank_columns():
    with fitz.open() as doc:
        page = doc.new_page()
        page.insert_text((330, 50), "Nom du client :\nCLIENT TEST", fontsize=10)
        page.insert_text((40, 64), "RIB Intitule du Compte", fontsize=10)
        page.insert_text((40, 160), "Position A Quantite 1\nFenetre PVC\n800 x 1200 mm", fontsize=10)
        assert service.parse_workshop_pdf(doc.tobytes())["client_name"] == "CLIENT TEST"


def test_bank_name_is_never_used_as_client():
    result = service.parse_workshop_pdf(document("Nom du client :\nRIB Intitule du Compte\nPosition A Quantite 1\nFenetre PVC\n800 x 1200 mm"))
    assert result["client_name"] == ""


def test_unlabeled_proges_client_box_does_not_pick_issuer_or_phone():
    with fitz.open() as doc:
        page = doc.new_page()
        page.insert_text((400, 60), "Devis N° PVC999777", fontsize=10)
        page.insert_text((370, 125), "CLIENT SYNTHETIQUE\nAdresse fictive", fontsize=10)
        page.insert_text((370, 170), "Tel client : 0000000000", fontsize=10)
        page.insert_text((40, 300), "DESCRIPTIF\nPosition A Quantite 1\nFenetre PVC\n800 x 1200 mm", fontsize=10)
        assert service.parse_workshop_pdf(doc.tobytes())["client_name"] == "CLIENT SYNTHETIQUE"


def test_special_croquis_reference_is_preserved_and_cells_remain_separate():
    with fitz.open() as doc:
        page = doc.new_page()
        page.insert_text((40, 15), "Edition du croquis des châssis: PVC999777", fontsize=10)
        page.insert_text((8, 40), "Repère : $$$009\nCoulissant ALU\nQuantité : 1 L : 3000 H : 2200", fontsize=10)
        page.insert_text((300, 40), "Repère : 00001\nFenetre PVC\nQuantité : 2 L : 800 H : 1200", fontsize=10)
        result = service.parse_workshop_pdf(doc.tobytes())
        assert [p["reference"] for p in result["positions"]] == ["$$$009", "00001"]
        assert [p["material"] for p in result["positions"]] == ["ALU", "PVC"]
        for p,c in zip(result["positions"],result["_crops"]):
            assert doc[0].get_text(clip=fitz.Rect(c["rect"])).count("Repère") == 1


def test_mixed_quote_does_not_guess_material_for_unknown_cell():
    content = document("PVC et Aluminium", "Edition du croquis des châssis: MMG999777\nRepère : X\nOuvrage sans matiere\nQuantité : 1 L : 800 H : 1200")
    assert service.parse_workshop_pdf(content)["positions"][0]["material"] is None


def test_delivery_row_is_reported_but_not_turned_into_fabrication():
    content = document("01 1 Pce\nFenetre ALU\n5000 x 3440 mm\n02 1 Pce\nLivraison\nFrais Livraison")
    result = service.parse_workshop_pdf(content)
    assert [p["reference"] for p in result["positions"]] == ["01"]
    assert any("02" in warning and "commerciale" in warning for warning in result["warnings"])


def test_numeric_annex_alias_is_unique_and_does_not_merge_distinct_positions():
    positions = [{"reference":"01"}]
    assert service._annex_position_index("001",positions) == 0
    assert service._annex_position_index("001",positions+[{"reference":"1"}]) is None
    assert service._annex_position_index("01",positions+[{"reference":"1"}]) == 0
    assert service._annex_position_index("A01",positions) is None


def test_cortizo_annex_accepts_lower_title_but_excludes_identifying_footer():
    with fitz.open() as doc:
        page = doc.new_page()
        page.insert_text((40, 180), "Pos.01, Quantité: 1\nSerie: Cortizo COR 2000\nVue extérieure", fontsize=10)
        page.draw_rect(fitz.Rect(50,240,450,600))
        page.insert_text((180, 770), "Nom d'affaire: CLIENT PRIVE", fontsize=10)
        crop={"page":0,"rect":list(page.rect)}
        technical=service._technical_crop(page,crop,annex=True,material="ALU")
        assert technical is not None
        text=page.get_text(clip=fitz.Rect(technical["rect"]))
        assert "CLIENT PRIVE" not in text and "Nom d'affaire" not in text


def test_cortizo_annex_with_contact_inside_drawing_region_is_not_auto_approved():
    with fitz.open() as doc:
        page=doc.new_page()
        page.insert_text((40,70),"Cortizo COR 70\nVue extérieure",fontsize=10)
        page.insert_text((50,350),"client: CONFIDENTIEL",fontsize=10)
        page.insert_text((180,770),"Nom d'affaire: PRIVE",fontsize=10)
        assert service._technical_crop(page,{"page":0,"rect":list(page.rect)},annex=True,material="ALU") is None


def test_multiline_client_label_skips_blank_lines_without_choosing_bank():
    content=document("Nom du client : \n \nCLIENT TEST\nPosition A Quantite 1\nFenetre PVC\n800 x 1200 mm")
    assert service.parse_workshop_pdf(content)["client_name"] == "CLIENT TEST"


def test_mention_of_fabrication_sheet_in_quote_does_not_block_quote():
    content=document("Position A Quantite 1\nFenetre PVC\n800 x 1200 mm\nJoindre la fiche de fabrication pour controle.")
    assert len(service.parse_workshop_pdf(content)["positions"]) == 1


def test_shutter_cell_does_not_inherit_window_material_without_evidence():
    content=document("Menuiseries PVC", "Edition du croquis des châssis: PVC999777\nRepère : $$$001\nVOLET ROULANT\nQuantité : 1 L : 800 H : 1200")
    position,=service.parse_workshop_pdf(content)["positions"]
    assert position["material"] is None
    assert any("ouvrage distinct" in warning for warning in position["warnings"])
