"""Synthetic PROGES layouts. No customer files required."""
from types import SimpleNamespace

import pytest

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
