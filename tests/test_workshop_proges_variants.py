"""Synthetic PROGES layouts. No customer files required."""
from types import SimpleNamespace

import pytest

from backend.services.workshop_proges_import import opening_data
from backend.services.workshop_bureau import proges_pending, POSITION_CHECKS


def test_handing_and_handle_are_explicit():
    data = opening_data("Ouvrant à Gauche\nH Poignée = 500,5 mm\nConception : A", 1300)
    assert data == {"opening_side": "Ouvrant à gauche", "handle_height_mm": 500.5}
    assert opening_data("Ouvrant à Droite\nH Poignée = 510,0", 1200)["opening_side"] == "Ouvrant à droite"
    assert not opening_data("Pivot droit\nCrémone D:900", 1200)["opening_side"]
    assert opening_data("H Poignée = 1210", 1200)["handle_height_mm"] is None
    assert opening_data("H Poignée = 340\nH Poignée = 500", 1200)["handle_height_mm"] is None


def test_explicit_control_per_pvc_position():
    assessment = {"positions": [{"reference": ref, "proges": {"page": 1}} for ref in ("A", "B")]}
    review = {"document": {"version_checked": True, "counts_checked": True},
              "positions": [{"reference": "A", "checks": dict.fromkeys(POSITION_CHECKS, True)}]}
    assert len(proges_pending(assessment, review)) == 1
    review["positions"].append({"reference": "B", "checks": dict.fromkeys(POSITION_CHECKS, True)})
    assert not proges_pending(assessment, review)
    review["document"]["version_checked"] = False
    assert proges_pending(assessment, review)
    assert not proges_pending({"positions": [{"reference": "ALU"}]}, {})

from backend.services.workshop_proges_import import REPORT_DIMENSIONS, fabrication_positions, report_tables


class GlassPage:
    rect = SimpleNamespace(width=595)

    def __init__(self, note):
        self.note = note

    def get_text(self, mode, **kwargs):
        if mode == "dict":
            return {"blocks": []}
        header = "Référence Désignation Qté Larg. Haut.".split()
        return [(20 * i, 20, 0, 0, word) for i, word in enumerate(header)] + [(126, 40, 0, 0, self.note)]


def test_dimensions_with_and_without_glass():
    for insert in ("", " Ep. Vitre = 28,0 mm"):
        match = REPORT_DIMENSIONS.search("Qté = 3 Largeur = 830,0" + insert + "\n Hauteur = 1420,0")
        assert match.groups() == ("3", "830,0", "1420,0")


def test_continuation_glass():
    prior = {"name": "Double", "code": "TESTOPAQ"}
    page = GlassPage("Avec petits-bois : collés 26 x 9mm")
    report_tables(page, 4, prior)
    assert prior["bars"] == page.note and prior["bars_page"] == 4
    for target in (None, prior):
        with pytest.raises(ValueError):
            report_tables(page, 4, target)
    with pytest.raises(ValueError):
        report_tables(GlassPage("texte inconnu"), 4, {"name": "Double"})


def test_wrong_report_rejected():
    page = SimpleNamespace(get_text=lambda **kwargs: "Affaire : PVC991234 PVC991234\nFICHE DE FABRICATION")
    with pytest.raises(ValueError, match="ne correspond pas"):
        fabrication_positions([page], ("PVC991235", "TEST"), {})
