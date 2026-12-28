"""Native workshop PDF extraction and private, tamper-evident import sources.

No stock movements, OCR subprocesses, network calls or customer fixtures here.
Page numbers in the public contract are one-based. Crop indexes are zero-based.
"""
from __future__ import annotations

from datetime import date
import errno
import fcntl
from functools import lru_cache
import hashlib
import hmac
import json
import math
import os
from pathlib import Path
import re
import tempfile
import unicodedata

import fitz
from fastapi import HTTPException

from ..core.security import SECRET_KEY
from ..core.uploads import MAX_UPLOAD_BYTES

MAX_PAGES = 150
MAX_POSITIONS = 500
_SOURCE_ID = re.compile(r"^[a-f0-9]{64}$")
_NUMBER = r"\d+(?:[.,]\d+)?"
_EXPLICIT = re.compile(
    r"(?im)^[ \t]*Position[ \t]*:?[ \t\n]*([^\n:]+?(?:\n[ \t]*(?:Gauche|Droit[e]?))?)"
    r"[ \t\n]+(?:Quantit[eé]|Qt[eé])[ \t]*:?[ \t\n]*(" + _NUMBER + r")\b"
)
_PIECES = re.compile(
    r"(?im)^[ \t]*(?:(.+?)[ \t]+)?(" + _NUMBER + r")[ \t\n]*(?:pces?|pi[eè]ces?)\b\.?"
)
_ACCESSORY_WARNING = "Accessoire : longueur à préciser par le bureau avant préparation au débit."
_CLIENT_WARNING = "Client non identifié : à renseigner."
_WORKSHOP_DATE_LABEL = re.compile(
    r"^[ \t]*(?:(?:date[ \t]+(?:prevue[ \t]+)?(?:de[ \t]+)?)?fin"
    r"[ \t]+(?:(?:en|de(?:[ \t]+la)?)[ \t]+|d['’][ \t]*)?(?:atelier|fabrication|production)"
    r"(?:[ \t]+prevue)?|echeance[ \t]+(?:(?:de|en)[ \t]+)?(?:atelier|fabrication|production)"
    r"|date[ \t]+attendue[ \t]+(?:en[ \t]+)?atelier)"
    r"(?=$|[ \t:=–—-])[ \t]*[:=–—-]?[ \t]*"
)
_WORKSHOP_DATE_VALUE = re.compile(
    r"^(?:le[ \t]+)?(?:"
    r"(?P<iso>[0-9]{4}-[0-9]{2}-[0-9]{2})|"
    r"(?P<day>[0-9]{1,2})(?P<separator>[/.-])(?P<month>[0-9]{1,2})(?P=separator)(?P<year>[0-9]{4})|"
    r"(?P<text_day>[0-9]{1,2})(?:er)?[ \t]+(?P<text_month>[a-z]+)\.?[ \t]+(?P<text_year>[0-9]{4})"
    r")(?=$|[ \t;,.|])"
)
_FRENCH_MONTHS = {
    label: number
    for number, labels in enumerate((
        ("janvier", "janv"), ("fevrier", "fevr", "fev"), ("mars",), ("avril", "avr"), ("mai",),
        ("juin",), ("juillet", "juil"), ("aout",), ("septembre", "sept"), ("octobre", "oct"),
        ("novembre", "nov"), ("decembre", "dec"),
    ), start=1)
    for label in labels
}
_WORKSHOP_DATE_CONFLICT = "Plusieurs dates de fin atelier différentes figurent dans le PDF. Renseignez l’échéance retenue."
_WORKSHOP_DATE_UNCLEAR = "Date de fin atelier illisible ou ambiguë dans le PDF. Vérifiez l’échéance."
_WORKSHOP_DATE_WARNINGS = {_WORKSHOP_DATE_CONFLICT, _WORKSHOP_DATE_UNCLEAR}


def _fold(value: str) -> str:
    return "".join(c for c in unicodedata.normalize("NFKD", value) if not unicodedata.combining(c)).lower()


def _read_workshop_date(value: str) -> date | None:
    match = _WORKSHOP_DATE_VALUE.match(value)
    if not match:
        return None
    suffix = value[match.end():].lstrip()
    if re.match(r"(?:[/–—-]\s*|(?:ou|au|a|et)\s+)[0-9]", suffix):
        return None
    try:
        if match["iso"]:
            return date.fromisoformat(match["iso"])
        if match["day"]:
            return date(int(match["year"]), int(match["month"]), int(match["day"]))
        return date(int(match["text_year"]), _FRENCH_MONTHS[match["text_month"]], int(match["text_day"]))
    except (ValueError, KeyError):
        return None


def _workshop_due_date(texts: list[str], warnings: list[str]) -> str | None:
    dates = set()
    unclear = False
    for text in texts:
        # Keep legal terms outside the date search, including on an otherwise useful page.
        text = re.split(r"(?m)^[ \t]*(?:conditions generales(?: de vente)?|cgv)\b", _fold(text), maxsplit=1)[0]
        lines = text.splitlines()
        for index, line in enumerate(lines):
            label = _WORKSHOP_DATE_LABEL.match(line)
            if not label:
                continue
            value = line[label.end():].strip()
            if not value and index + 1 < len(lines):
                value = lines[index + 1].strip()
            if not value:
                continue
            parsed = _read_workshop_date(value)
            if parsed is None:
                unclear = True
            else:
                dates.add(parsed)
    if len(dates) > 1:
        warnings.append(_WORKSHOP_DATE_CONFLICT)
    elif unclear:
        warnings.append(_WORKSHOP_DATE_UNCLEAR)
    elif dates:
        return dates.pop().isoformat()
    return None


def _number(value):
    return float(value.replace(" ", "").replace(",", ".")) if value else None


def _overlap_area(rectangle, clip):
    intersection = fitz.Rect(rectangle) & clip
    return max(0, intersection.width) * max(0, intersection.height)


def _field(text, label):
    match = re.search(r"(?im)^[ \t]*(?:" + label + r")[ \t]*[:=][ \t]*([^\n]+)", text)
    return match.group(1).strip() if match else None


def _bank_line(value):
    return bool(re.match(r"\s*(?:rib|iban|bic|intitule du compte)\b", _fold(value)))


def _is_accessory(section):
    article = _field(section, r"article|d[eé]signation")
    if not article:
        heading = "\n".join(section.splitlines()[:5])
        match = re.search(r"(?im)^[ \t]*(?:article|d[eé]signation)[ \t]+([^\n]+)", heading)
        article = match.group(1) if match else section.partition("\n")[0]
    return bool(re.search(r"\b(corniere|accessoires?)\b", _fold(article)))


def _normalize_saved_preview(preview):
    """Correct two legacy suggestions after validating the signed source."""
    if _bank_line(preview["client_name"]):
        preview["client_name"] = ""
        if _CLIENT_WARNING not in preview["warnings"]:
            preview["warnings"].append(_CLIENT_WARNING)
    for position in preview["positions"]:
        if position["position_type"] == "FABRICATION" and _is_accessory(position["description"]):
            position.update(position_type="ACCESSORY", width=None, height=None)
            if _ACCESSORY_WARNING not in position["warnings"]:
                position["warnings"].append(_ACCESSORY_WARNING)
    return preview


def _page_text(page):
    # Reassemble spans on the same baseline: APR/ARS often put the quantity
    # in a separate text block horizontally aligned with the position label.
    rows = []
    for block in page.get_text("dict", flags=fitz.TEXTFLAGS_DICT & ~fitz.TEXT_PRESERVE_IMAGES)["blocks"]:
        for line in block.get("lines", []):
            value = "".join(span["text"] for span in line["spans"]).strip()
            if value:
                rows.append((line["bbox"][1], line["bbox"][0], value))
    rows.sort(key=lambda row: (round(row[0] / 3), row[1]))
    grouped = []
    for y, x, value in rows:
        if grouped and abs(grouped[-1][0] - y) < 3:
            grouped[-1][1].append((x, value))
        else:
            grouped.append([y, [(x, value)]])
    text, offsets = "", []
    for y, parts in grouped:
        offsets.append((len(text), y))
        text += " ".join(value for _, value in sorted(parts)) + "\n"
    return text, offsets


def _anchors(text):
    explicit = list(_EXPLICIT.finditer(text))
    found = [(m.start(), m.end(), re.sub(r"\s+", " ", m.group(1).strip()), _number(m.group(2))) for m in explicit]
    if explicit:
        return sorted(found)  # Nested glazing/ventilator quantities are not positions.
    for match in _PIECES.finditer(text):
        if any(start <= match.start() < end for start, end, _, _ in found):
            continue
        reference = (match.group(1) or "").strip()
        start = match.start()
        if not reference:
            # Reference on its own line immediately above "2 Pce".
            previous = text[:start].rstrip(" \t\n")
            previous_start = previous.rfind("\n") + 1
            reference = previous[previous_start:].strip()
            start = previous_start
        if not reference or len(reference) > 100:
            continue
        if re.fullmatch(r"(?i)\(?\s*(?:gauche|droit[e]?)\s*\)?", reference):
            previous = text[:start].rstrip(" \t\n")
            previous_start = previous.rfind("\n") + 1
            label = previous[previous_start:].strip()
            if label and len(label) < 100:
                reference = f"{label} {reference}"
                start = previous_start
        if re.search(r"(?i)\b(total|quantit[eé]|prix|page|surface|poids)\b", reference):
            continue
        found.append((start, match.end(), reference, _number(match.group(2))))
    return sorted(found)


def _dimensions(text):
    # A bare pair of numbers could be a price, plan coordinate or a profile
    # reference. Require explicit dimension labels or a physical unit.
    width = re.search(r"(?i)\b(?:largeur|larg\.?|L)\s*[:=]?\s*(" + _NUMBER + r")\s*(mm|cm|m)?\b", text)
    height = re.search(r"(?i)\b(?:hauteur|haut\.?|H)\s*[:=]?\s*(" + _NUMBER + r")\s*(mm|cm|m)?\b", text)
    if width and height:
        return tuple(_number(m.group(1)) * {"cm": 10, "m": 1000}.get((m.group(2) or "mm").lower(), 1) for m in (width, height))
    pair = re.search(r"(?i)(" + _NUMBER + r")\s*(mm|cm|m)?\s*[x×]\s*(" + _NUMBER + r")\s*(mm|cm|m)\b", text)
    if not pair:
        pair = re.search(r"(?i)\b(?:dimensions?|ch[âa]ssis)\s*[:=]?\s*(" + _NUMBER + r")\s*(mm|cm|m)?\s*[x×]\s*(" + _NUMBER + r")\s*(mm|cm|m)?\b", text)
    if pair:
        return (_number(pair.group(1)) * {"cm": 10, "m": 1000}.get((pair.group(2) or pair.group(4) or "mm").lower(), 1),
                _number(pair.group(3)) * {"cm": 10, "m": 1000}.get((pair.group(4) or pair.group(2) or "mm").lower(), 1))
    return None, None


def _material_candidates(text):
    folded = _fold(text)
    candidates = []
    if re.search(r"(?m)^[ 	]*(?:atelier|gamme atelier)[ 	]*:[ 	]*volet[ _-]+roulant[ 	]*$", folded):
        candidates.append("VOLET_ROULANT")
    # The word « acier » alone may describe hardware or reinforcements on a PVC/ALU position.
    if re.search(r"(?m)^[ \t]*(?:matiere|materiau)[ \t]*:[ \t]*acier\b", folded):
        candidates.append("ACIER")
    if re.search(r"\b(pvc|kommerling|komerling|veka|salamander)\b", folded):
        candidates.append("PVC")
    if re.search(r"\b(alu|aluminium|aluminum|cortizo|sepalumic)\b", folded):
        candidates.append("ALU")
    return candidates


def _material(text):
    return next(iter(_material_candidates(text)), None)


def _ignored_page(text):
    # Footer mentions of CGV must not discard a real position page.
    heading = _fold("\n".join(text.splitlines()[:8]))
    annex = re.search(r"plan[s]? (?:annexe|de reperage)|annexe[s]?\s*[:\-]?\s*plan|dessins? techniques?|(?:^|\n)\s*pos\s*\.", heading)
    legal = re.search(r"conditions generales|(?:^|\n)\s*cgv\b", heading)
    anchors = _anchors(text)
    return bool(annex or (legal and (not anchors or legal.start() < anchors[0][0])))


def _annex_reference(text):
    lines = text.splitlines()[:12]
    for index, line in enumerate(lines):
        match = re.match(r"(?i)^\s*Pos\s*\.\s*(.+?)\s*$", line)
        if match:
            reference = re.split(r"(?i),?\s*Quantit[eé]\s*:", match.group(1), maxsplit=1)[0].strip()
            if index + 1 < len(lines) and re.fullmatch(r"(?i)\s*(gauche|droit[e]?)\s*", lines[index + 1]):
                reference += " " + lines[index + 1].strip()
            return re.sub(r"\s+", " ", reference).strip()
    return None


def _croquis_drawing(page, section, page_index):
    """Keep a single dimensioned drawing, excluding cell labels and free notes."""
    images = {tuple(info["bbox"]) for info in page.get_image_info()
              if info["width"] >= 100 and info["height"] >= 100
              and section.contains(fitz.Rect(info["bbox"]))}
    if len(images) > 1:
        return None  # Several illustrations cannot be associated safely.
    if images:
        region = fitz.Rect(next(iter(images)))
    else:
        # Vector plans: ignore the cell frame and everything after the first
        # prose instruction. Keep nearby numeric dimension annotations.
        lines = [(fitz.Rect(line["bbox"]), "".join(span["text"] for span in line["spans"]).strip())
                 for block in page.get_text("dict")["blocks"] for line in block.get("lines", [])
                 if section.contains(fitz.Rect(line["bbox"]))]
        headers = [rect.y1 for rect, text in lines if re.search(r"Quantit[eé]\s*:", text, re.I)]
        if len(headers) != 1:
            return None
        top = headers[0] + 2
        numeric = lambda text: bool(re.fullmatch(r"[\d\s.,()+/×x°-]+(?:mm|cm)?", text, re.I))
        bottom = min((rect.y0 - 2 for rect, text in lines
                      if text and rect.y0 >= top and not numeric(text)), default=section.y1)
        content = fitz.Rect(section.x0 + 2, top, section.x1 - 2, bottom)
        strokes = [fitz.Rect(item["rect"]) for item in page.get_drawings()
                   if "s" in item["type"] and content.contains(fitz.Rect(item["rect"]))]
        shapes = [rect for rect in strokes if rect.width >= 15 and rect.height >= 15]
        if not shapes:
            return None
        region = fitz.Rect(shapes[0])
        for rect in strokes:
            region |= rect
        for rect, text in lines:
            if text and numeric(text) and content.contains(rect):
                region |= rect
        region = fitz.Rect(region.x0 - 3, region.y0 - 3, region.x1 + 3, region.y1 + 3) & content
    return {"page": page_index, "rect": list(region), "format": "croquis-proges"}


def _technical_crop(page, crop, *, annex, material):
    """A candidate for office review, tied to one identifiable drawing or annex."""
    rect = page.rect
    text = _fold(page.get_text())
    if annex:
        views = page.search_for("Vue extérieure") + page.search_for("Vue intérieure")
        footer = page.search_for("Nom d'affaire")
        if not re.search(r"\bcortizo cor \d+", text) or len(views) != 1 or len(footer) != 1:
            return None
        top, bottom = views[0].y1 + 4, footer[0].y0 - 5
        if not (0.04 * rect.height < top < 0.35 * rect.height and 0.7 * rect.height < bottom < 0.98 * rect.height):
            return None
        region = fitz.Rect(rect.x0, top, rect.x1, bottom)
        if re.search(r"\b(?:client|iban|rib|devis|nom d.affaire)\b|@|€", _fold(page.get_text(clip=region))):
            return None
        return {"page": crop["page"], "rect": list(region), "format": "annexe-cortizo"}

    format_name = "menuiserie-pvc" if material == "PVC" and "kommerling 76" in text else None
    if material == "ALU" and "cortizo cor 70" in text and "position" in text and "prix" in text:
        format_name = "tableau-cortizo"
    if not format_name:
        return None
    section = fitz.Rect(crop["rect"])
    drawings = [fitz.Rect(info["bbox"]) for info in page.get_image_info()
                if info["width"] >= 120 and info["height"] >= 100]
    drawings = [drawing for drawing in drawings if section.contains(drawing) and
                0.10 * rect.width <= drawing.width <= 0.32 * rect.width and
                drawing.x1 < 0.37 * rect.width and drawing.y0 >= section.y0 + 8]
    if len(drawings) == 1:
        return {"page": crop["page"], "rect": list(drawings[0]), "format": format_name}
    return None


def render_technical_crop(source_path, crop):
    """Rasterize only the retained region of the verified source PDF."""
    with fitz.open(source_path) as doc:
        page = doc[crop["page"]]
        rect = fitz.Rect(crop["rect"]) & page.rect
        if rect.is_empty:
            raise HTTPException(422, "Aucune zone technique exploitable.")
        scale = min(2, 1600 / max(rect.width, rect.height))
        # Snap inward on the raster grid so rounding cannot include adjacent content.
        rect = fitz.Rect(math.ceil(rect.x0 * scale) / scale, math.ceil(rect.y0 * scale) / scale,
                         math.floor(rect.x1 * scale) / scale, math.floor(rect.y1 * scale) / scale)
        return page.get_pixmap(matrix=fitz.Matrix(scale, scale), clip=rect, alpha=False, annots=False).tobytes("png")


def bureau_source_facts(resolved):
    if sheets := resolved.get("manufacturing_sheets"):
        from .workshop_proges_import import refresh_openings
        refresh_openings(resolved)
        preview = resolved["preview"]
        return {"reference": preview["reference"], "warnings": preview["warnings"], "positions": {
            position["reference"]: {**position, "index": index,
                "crop": {"page": sheet["page"] - 1, "rect": [sheet["views"]["front"][key] for key in ("x0", "y0", "x1", "y1")], "format": "croquis-proges" if sheet.get("layout") == "pvc-proges" else "plan-alu-affaire"},
                "opening": sheet["specs"]["opening"], "manufacturing": sheet["manufacturing"]}
            for index, (position, sheet) in enumerate(zip(preview["positions"], sheets))
        }}
    """Reassess an existing immutable source without changing its manifest or assets."""
    if resolved.get("source_id"):
        parsed = _cached_technical_facts(resolved["source_path"], resolved["source_id"])
    else:
        parsed = parse_workshop_pdf(Path(resolved["source_path"]).read_bytes())
    signed_positions = {(p["reference"], p["source_page"]): i for i, p in enumerate(resolved["preview"]["positions"])}
    rows = {}
    for position, crop in zip(parsed["positions"], parsed["_crops"]):
        index = signed_positions.get((position["reference"], position["source_page"]))
        if index is not None:
            rows[position["reference"]] = {**position, "index": index, "crop": crop.get("technical"), "opening": crop.get("opening")}
    return {"positions": rows, "warnings": parsed["warnings"], "reference": parsed["reference"]}


@lru_cache(maxsize=4)
def _cached_technical_facts(source_path, source_id):
    # The signed source is verified by the caller. Keep derived facts, never PDF bytes.
    content = Path(source_path).read_bytes()
    if hashlib.sha256(content).hexdigest() != source_id:
        raise HTTPException(409, "Le PDF source a été modifié.")
    parsed = parse_workshop_pdf(content)
    for position in parsed["positions"]:
        position.pop("description", None)
    return parsed


def _explicit_opening(section):
    folded = _fold(section)
    matches = {(side[:3], hand) for side, hand in re.findall(r"\b(ext(?:erieur(?:e)?)?|int(?:erieur(?:e)?)?)\.?\s+din\s*([dg])\b", folded)}
    if len(matches) == 1:
        side, hand = matches.pop()
        return f"Ouverture {'extérieure' if side == 'ext' else 'intérieure'} · DIN {hand.upper()}"
    return None



def _croquis_positions(doc, default_material):
    """Read explicit, spatially separate PROGES drawing cells, never price rows.

    Commercial rows enrich a cell only on a unique quantity/dimension match.
    Drawings retain their own repere, regardless of commercial ordering.
    """
    commercial = []
    for page in doc:
        text = _fold(page.get_text())
        if "designation" not in text or "p.u." not in text:
            continue
        for block in page.get_text("blocks"):
            lines = [line.strip() for line in block[4].splitlines() if line.strip()]
            if len(lines) < 6 or not all(re.fullmatch(r"[\d .,]+", line) for line in lines[:5]):
                continue
            values = [_number(line.replace(" ", "")) for line in lines[:5]]
            q, w, h = values[:3]
            if q > 0 and q.is_integer() and w > 0 and h > 0:
                commercial.append((int(q), w, h, "\n".join(lines[5:])))
    positions, crops, seen, diagnostics = [], [], {}, []
    for page_index, page in enumerate(doc):
        if not re.search(r"edition du croquis des chassis\s*:", _fold(page.get_text())):
            continue
        headers = []
        for block in page.get_text("dict")["blocks"]:
            for line in block.get("lines", []):
                text = "".join(span["text"] for span in line["spans"]).strip()
                match = re.fullmatch(r"Rep[eè]re\s*:\s*([^\s:]{1,100})", text, re.I)
                if match:
                    headers.append((fitz.Rect(line["bbox"]), match.group(1)))
        headers.sort(key=lambda item: (item[0].y0, item[0].x0))
        footer = min((b[1] for b in page.get_text("blocks") if b[1] > page.rect.height * .8
                      and re.search(r"(?i)page\s*n[°ºo]", b[4])), default=page.rect.height)
        for header, reference in headers:
            right = min((other.x0 - 4 for other, _ in headers if other.x0 > header.x0 + 30), default=page.rect.x1)
            bottom = min((other.y0 - 4 for other, _ in headers if abs(other.x0 - header.x0) < 30
                          and other.y0 > header.y0 + 10), default=footer - 4)
            region = fitz.Rect(max(0, header.x0 - 4), header.y0 - 1, right, bottom)
            section = page.get_text(clip=region).strip()
            count = re.search(r"Quantit[eé]\s*:\s*(" + _NUMBER + r")\b", section, re.I)
            width, height = _dimensions(section)
            if not count or width is None or height is None:
                diagnostics.append(f"Repère {reference} page {page_index + 1} non importé : quantité ou dimensions absentes.")
                continue
            quantity = _number(count.group(1))
            if not quantity.is_integer() or quantity <= 0 or width <= 0 or height <= 0:
                diagnostics.append(f"Repère {reference} page {page_index + 1} non importé : quantité ou dimensions invalides.")
                continue
            quantity = int(quantity)
            matches = [row[3] for row in commercial if row[:3] == (quantity, width, height)]
            warnings = ["Devis et croquis : contrôle bureau requis avant fabrication."]
            drawing = _croquis_drawing(page, region, page_index)
            instructions = None
            description = section
            if drawing:
                graphic = fitz.Rect(drawing["rect"])
                lines = [(fitz.Rect(line["bbox"]), "".join(span["text"] for span in line["spans"]).strip())
                         for block in page.get_text("dict")["blocks"] for line in block.get("lines", [])
                         if region.contains(fitz.Rect(line["bbox"]))]
                annotations = [text for box, text in lines if text and box.y0 >= graphic.y1 - 1]
                instructions = "\n".join(annotations) or None
                description = "\n".join(text for box, text in lines if text and box.y1 <= graphic.y0
                                        and not re.match(r"(?i)^(?:Rep[eè]re|Quantit[eé])\s*:", text))
            color, system = None, None
            if len(matches) == 1:
                annotations_folded = {_fold(line) for line in (instructions or "").splitlines()}
                technical_lines = [line for line in matches[0].splitlines() if _fold(line) not in annotations_folded]
                description += "\n\nDescriptif du devis (correspondance unique quantité/dimensions) :\n" + "\n".join(technical_lines)
                color = _field(matches[0], r"finition|couleur|coloris")
                system_match = re.search(r"(?im)^((?:KOMMERLING|VEKA|SALAMANDER)\b[^\n]*)", matches[0])
                system = system_match.group(1) if system_match else _field(matches[0], r"syst[eè]me|gamme")
            else:
                warnings.append("Descriptif commercial non associé sans ambiguïté : vérifier manuellement le devis.")
            is_shutter = bool(re.search(r"\bvolet rou", _fold(description)))
            material = _material(description) or (None if is_shutter else default_material)
            if is_shutter:
                warnings.append("Volet roulant : ouvrage distinct ; matériau et circuit atelier à confirmer au bureau, ne pas l'assimiler à une fenêtre.")
            if not material:
                warnings.append("Matériau non identifié : à renseigner avant validation.")
            position = {"reference": reference, "description": description[:4000], "position_type": "FABRICATION",
                        "quantity": quantity, "width": width, "height": height, "material": material,
                        "color": color, "system_type": system, "visual_url": None,
                        "source_page": page_index + 1, "notes": None, "instructions": instructions, "warnings": warnings}
            key = _fold(reference)
            if key in seen:
                old = positions[seen[key]]
                if any(old[k] != position[k] for k in ("quantity", "width", "height")):
                    old["warnings"].append("Repère répété avec valeurs différentes : vérifier le croquis.")
                continue
            if len(positions) >= MAX_POSITIONS:
                raise ValueError(f"Maximum {MAX_POSITIONS} positions par import.")
            seen[key] = len(positions)
            positions.append(position)
            safe = not re.search(r"\b(?:client|iban|rib|devis)\b|@|€", _fold(section))
            drawing = _croquis_drawing(page, region, page_index) if safe else None
            if drawing is None:
                position["warnings"].append("Croquis coté non isolé avec certitude : sélection manuelle nécessaire au bureau.")
            crops.append({"page": page_index, "rect": list(region), "technical": drawing})
    return positions, crops, diagnostics



def _document_client(doc):
    """Use native block order for labeled clients, not merged horizontal rows.

    Never turn an issuer, bank heading, email or street into a customer name.
    The unlabeled fallback is limited to the known PROGES client box.
    """
    first = doc[0]
    raw = first.get_text()
    labeled = re.search(r"(?im)^[ \t]*(?:Client[ \t]+)?Nom du client[ \t]*:[ \t]*(?:\n[ \t]*)*([^\s][^\n]*)", raw)
    if labeled:
        value = labeled.group(1).strip()
        if not _bank_line(value) and not re.search(r"(?i)@|\b(?:contact|devis|iban)\b", value):
            return value
    if "descriptif" not in _fold(raw) or not re.search(r"(?i)devis\s*n[°ºo]\s*PVC", raw):
        return ""
    candidates = []
    for block in first.get_text("blocks"):
        if not (first.rect.width * .55 < block[0] < first.rect.width * .8
                and first.rect.height * .10 < block[1] < first.rect.height * .19):
            continue
        lines = [line.strip() for line in block[4].splitlines() if line.strip()]
        if not lines:
            continue
        value = lines[0]
        if _bank_line(value) or re.search(r"(?i)@|\d{4,}|\b(?:tel|mail|devis|page|pantin|rue|avenue|boulevard)\b", _fold(value)):
            continue
        candidates.append(value)
    return candidates[0] if len(candidates) == 1 else ""


def _annex_position_index(reference, positions):
    exact = [i for i, p in enumerate(positions) if _fold(p["reference"]) == _fold(reference)]
    if len(exact) == 1:
        return exact[0]
    # Leading zeros vary between commercial tables and technical annexes.
    # Keep all native position identities; never collapse two numeric matches.
    if reference.isdecimal():
        numeric = [i for i, p in enumerate(positions) if p["reference"].isdecimal()
                   and int(p["reference"]) == int(reference)]
        if len(numeric) == 1:
            return numeric[0]
    return None


def parse_workshop_pdf(content: bytes) -> dict:
    """Return editable contract fields and internal crop regions from PDF bytes.

    Callers exposing the result must remove ``_crops``. No filesystem writes.
    Unknown values stay null; quantities are never inferred as one.
    """
    if not content.startswith(b"%PDF-") or len(content) > MAX_UPLOAD_BYTES:
        raise ValueError("PDF invalide ou trop volumineux (maximum 10 Mo).")
    try:
        doc = fitz.open(stream=content, filetype="pdf")
    except (RuntimeError, ValueError) as exc:
        raise ValueError("PDF illisible.") from exc
    with doc:
        if doc.needs_pass:
            raise ValueError("Les PDF protégés par mot de passe ne sont pas acceptés.")
        if not 0 < len(doc) <= MAX_PAGES:
            raise ValueError(f"Le PDF doit contenir entre 1 et {MAX_PAGES} pages.")
        pages = [_page_text(page) for page in doc]
        if any(re.search(r"(?m)^[ \t]*fiche de fabrication[ \t]*$", _fold(text)) for text, _ in pages):
            raise ValueError("Fiche de fabrication détectée : les composants ne sont pas des ouvrages. Utilisez le devis associé ; ce format nécessite une lecture dédiée.")
        main_pages = [text for text, _ in pages if not _ignored_page(text)]
        all_text = "\n".join(main_pages)
        reference_match = re.search(r"(?i)\b((?:PVC|MMG)[- ]?\d{5,}[\w./-]*)\b", all_text)
        if not reference_match:
            reference_match = re.search(r"(?im)Offre\s+Nouveau\s+document[ \t]*\n[ \t]*([\w][\w./-]+)", all_text)
        if not reference_match:
            reference_match = re.search(
            r"(?im)\b(?:devis|commande|offre)\s*(?:n[°ºo.]|num[eé]ro|r[eé]f[eé]rence)?\s*[:#]?\s*([\w][\w./-]*[\w])", all_text
            )
        reference = reference_match.group(1) if reference_match else ""
        client_match = re.search(r"(?im)^[ \t]*(?:Client[ \t]+)?Nom du client[ \t]*:[ \t]*(?:\n[ \t]*)?([^\n]+)", all_text)
        client = client_match.group(1).strip() if client_match else (_field(all_text, r"client|nom d'affaire|[ée]tablissement") or "")
        client = _document_client(doc) or client
        if not client:
            company = re.search(r"(?im)^[ \t]*(?:Société|Societe)[ \t]+([^\n]+)$", doc[0].get_text())
            client = company.group(0).strip() if company else ""
        if _bank_line(client):
            client = ""
        materials = _material_candidates(all_text)
        # Only the historical PVC/ALU materials are inferred from the whole document.
        default_material = materials[0] if len(materials) == 1 and materials[0] in {"PVC", "ALU"} else None
        positions, crops, warnings = [], [], []
        workshop_due_date = _workshop_due_date(main_pages, warnings)
        seen = {}
        for page_index, (text, offsets) in enumerate(pages):
            if _ignored_page(text):
                continue
            anchors = _anchors(text)
            for index, (start, end, position_ref, quantity) in enumerate(anchors):
                if math.isfinite(quantity) and quantity.is_integer():
                    quantity = int(quantity)
                stop = anchors[index + 1][0] if index + 1 < len(anchors) else len(text)
                section_start = end
                # PVC places dimensions after Quantite on the header line;
                # do not discard the rest of that line.
                section = text[section_start:stop].strip()
                # Commercial prices share the anchor row; remove only that
                # numeric tail before looking for a wrapped Droit/Gauche suffix.
                section = re.sub(r"^[\d .,\-]+\n", "", section, count=1).lstrip()
                # Legal clauses on the same page do not belong to a position.
                legal = re.search(r"(?im)^[ \t]*(?:conditions g[eé]n[eé]rales|CGV|total (?:ht|ttc))\b", text[section_start:stop])
                if legal:
                    stop = section_start + legal.start()
                    section = re.sub(r"^[\d .,\-]+\n", "", text[section_start:stop].strip(), count=1).lstrip()
                suffix = re.match(r"(?i)^(gauche|droit[e]?)[ \t]*(?:\n|$)", section)
                if suffix:
                    position_ref += " " + suffix.group(1)
                    section = section[suffix.end():].strip()
                width, height = _dimensions(section)
                if width is None and height is None and re.match(r"(?i)^(?:livraison|frais (?:de )?livraison|transport)\b", section):
                    warnings.append(f"Ligne commerciale {position_ref} non importée en fabrication : livraison ou transport.")
                    continue
                material = _material(section) or default_material
                position_warnings = []
                accessory = _is_accessory(section or position_ref)
                position_type = "ACCESSORY" if accessory else "FABRICATION"
                if accessory:
                    width, height = None, None
                if accessory:
                    position_warnings.append(_ACCESSORY_WARNING)
                elif width is None or height is None:
                    position_warnings.append("Dimensions absentes : vérifier s'il s'agit d'un accessoire ; ne pas inventer de mesures.")
                if not material:
                    position_warnings.append("Matériau non identifié : à renseigner avant validation.")
                if not quantity or not math.isfinite(quantity) or not isinstance(quantity, int):
                    position_warnings.append("Quantité invalide : à corriger avant validation.")
                color = _field(section, r"couleur(?:\s+ex)?|coloris|finition|profil[eé]s")
                if not color:
                    ral = re.search(r"(?i)\bRAL\s*[-:]?\s*\d{4}(?:[ \t]+[\w-]+)?", section)
                    color = ral.group(0) if ral else None
                system = _field(section, r"syst[eè]me|gamme")
                if material == "PVC" and not accessory:
                    pvc_system = re.search(r"(?im)^Vue int[ée]rieure\s+Syst[èe]me[ \t]+(KOMMERLING 76(?: ADVANCED)?)\s*$", section)
                    pvc_color = re.search(r"(?im)^Couleur Ex[ \t]+([^\n]+\bInt[ée]rieur\b[^\n]*)$", section)
                    system = system or (pvc_system.group(1) if pvc_system else None)
                    color = color or (pvc_color.group(1).strip() if pvc_color else None)
                position = {
                    "reference": position_ref, "description": section[:4000] or position_ref,
                    "position_type": position_type,
                    "quantity": quantity, "width": width, "height": height,
                    "material": material, "color": color,
                    "system_type": system,
                    "visual_url": None, "source_page": page_index + 1, "notes": None,
                    "warnings": position_warnings,
                }
                # Repeated position sheets in plans must not double quantities.
                key = _fold(position_ref)
                if key in seen:
                    old = positions[seen[key]]
                    if any(old[field] != position[field] for field in ("quantity", "width", "height", "material", "position_type")):
                        old["warnings"].append(f"Position répétée avec valeurs différentes page {page_index + 1} : vérifier le PDF.")
                    warnings.append(f"Position {position_ref} répétée page {page_index + 1}, non ajoutée une seconde fois.")
                    continue
                if len(positions) >= MAX_POSITIONS:
                    raise ValueError(f"Maximum {MAX_POSITIONS} positions par import.")
                seen[key] = len(positions)
                positions.append(position)
                top = next((y for offset, y in reversed(offsets) if offset <= start), 0)
                bottom = next((y for offset, y in offsets if offset >= stop), doc[page_index].rect.height)
                crops.append({"page": page_index, "rect": [0, max(0, top - 4), doc[page_index].rect.width, min(doc[page_index].rect.height, bottom - 2)]})
        if not positions:
            positions, crops, croquis_warnings = _croquis_positions(doc, default_material)
            warnings.extend(croquis_warnings)
        annexes = set()
        for page_index, (text, offsets) in enumerate(pages):
            annex_ref = _annex_reference(text)
            if not annex_ref:
                continue
            index = _annex_position_index(annex_ref, positions)
            if index is None:
                warnings.append(f"Plan annexe page {page_index + 1} : repère {annex_ref} sans correspondance exacte ; association manuelle nécessaire.")
                continue
            key = _fold(positions[index]["reference"])
            if key in annexes:
                positions[index]["warnings"].append(f"Annexes différentes pour le même repère page {page_index + 1} : vérifier le plan retenu.")
                crops[index]["ambiguous_annex"] = True
                continue
            annexes.add(key)
            positions[index]["warnings"].append(f"Plan annexe associé au repère exact page {page_index + 1}.")
            annex_count = re.search(r"(?i)\bQuantit[eé]\s*:\s*(" + _NUMBER + r")\b", "\n".join(text.splitlines()[:12]))
            if annex_count and _number(annex_count.group(1)) != positions[index]["quantity"]:
                positions[index]["warnings"].append(f"Quantités différentes entre le dossier et l’annexe page {page_index + 1}.")
            # An exact full technical annex is more useful than the commercial
            # thumbnail. Preserve its header and point of view; never mirror it.
            page = doc[page_index]
            pos_offset = next((offset for offset, _ in offsets if re.match(r"(?i)\s*Pos\s*\.", text[offset:])), 0)
            top = next((y for offset, y in reversed(offsets) if offset <= pos_offset), 0)
            footer = re.search(r"(?im)^[ \t]*(?:conditions g[eé]n[eé]rales|CGV|total (?:ht|ttc))\b", text)
            bottom = next((y for offset, y in offsets if footer and offset >= footer.start()), page.rect.height)
            crops[index] = {"page": page_index, "rect": [0, max(0, top - 4), page.rect.width, bottom - 2]}
        for position, crop in zip(positions, crops):
            if crop.get("technical"):
                continue
            if position["position_type"] != "ACCESSORY" and not crop.get("ambiguous_annex"):
                annex = crop["page"] + 1 != position["source_page"]
                crop["technical"] = _technical_crop(doc[crop["page"]], crop, annex=annex, material=position["material"])
                if annex and crop["technical"]:
                    opening = _explicit_opening(position["description"])
                    if opening:
                        crop["opening"] = f"{opening} · plan annexe en vue extérieure" if "vue exterieure" in _fold(pages[crop["page"]][0]) else opening
        if not positions:
            warnings.append("Aucune position texte reconnue. PDF scanné ou format non reconnu ; aucun dossier ne sera créé automatiquement.")
        if not reference:
            warnings.append("Référence de commande non identifiée : à renseigner.")
        if not client:
            warnings.append(_CLIENT_WARNING)
        return {"reference": reference, "client_name": client, "positions": positions,
                "workshop_due_date": workshop_due_date, "warnings": warnings, "_crops": crops}


def _storage_root() -> Path:
    root = Path(os.environ.get("WORKSHOP_IMPORT_DIR", "workshop_documents")).absolute()
    public = Path("uploads").resolve()
    resolved = root.resolve()
    if resolved == public or public in resolved.parents:
        raise RuntimeError("WORKSHOP_IMPORT_DIR doit être hors du stockage public uploads.")
    if root.is_symlink():
        raise RuntimeError("Le stockage privé ne peut pas être un lien symbolique.")
    root.mkdir(mode=0o700, parents=True, exist_ok=True)
    return root.resolve()


def _canonical(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False).encode("utf-8")


def render_atelier_crop(image_path, margins):
    """Render only the selected pixels into a new PNG, independent of the source PDF."""
    with fitz.open(image_path, filetype="png") as image:
        with fitz.open(stream=image.convert_to_pdf(), filetype="pdf") as document:
            page = document[0]
            width, height = page.rect.width, page.rect.height
            clip = fitz.Rect(width * margins["left"] / 100, height * margins["top"] / 100,
                             width * (100 - margins["right"]) / 100, height * (100 - margins["bottom"]) / 100)
            # Keep only pixels fully inside the approved selection.
            clip = fitz.Rect(math.ceil(clip.x0), math.ceil(clip.y0), math.floor(clip.x1), math.floor(clip.y1))
            if clip.is_empty:
                raise HTTPException(422, "Sélection trop petite. Agrandissez le recadrage.")
            return page.get_pixmap(clip=clip, alpha=False).tobytes("png")


def _signature(value):
    return hmac.new(SECRET_KEY.encode(), b"mmg-workshop-import-v1\0" + _canonical(value), hashlib.sha256).hexdigest()


def _pair_id(plan_hash, ticket_hash):
    return hashlib.sha256(f"workshop-manufacturing-v1:{plan_hash}:{ticket_hash}".encode()).hexdigest()


def manufacturing_sheet_view(sheet, views):
    return {"specs": sheet["specs"], "manufacturing": sheet["manufacturing"], "views": views}


def manufacturing_preview_view(resolved):
    preview = resolved["preview"]
    source_id = resolved["source_id"]
    return {**preview, "manufacturing": True, "operator_previews": [
        manufacturing_sheet_view(sheet, {
            part: f"/v2/workshop-imports/{source_id}/manufacturing/{index}/{part}" for part in sheet["views"]
        }) for index, sheet in enumerate(resolved["manufacturing_sheets"])
    ]}


def create_manufacturing_preview(plan: bytes, ticket: bytes, owner: str, source_format: str = "alu") -> dict:
    if source_format == "pvc-proges":
        from .workshop_proges_import import parse_proges_pair
        parsed = parse_proges_pair(plan, ticket)
    else:
        from .workshop_manufacturing_import import parse_manufacturing_pair
        parsed = parse_manufacturing_pair(plan, ticket)
    if len(parsed["positions"]) > MAX_POSITIONS:
        raise ValueError(f"Maximum {MAX_POSITIONS} positions par import.")
    root = _storage_root()
    descriptor = os.open(root, os.O_RDONLY)
    try:
        fcntl.flock(descriptor, fcntl.LOCK_EX)
        _publish_preview(plan, owner, parsed, root, ticket=ticket)
    finally:
        os.close(descriptor)
    return manufacturing_preview_view(resolve_preview(parsed["source_id"]))


def create_preview(content: bytes, owner: str) -> dict:
    """Persist a new immutable source/manifest; return only the public preview."""
    parsed = parse_workshop_pdf(content)
    root = _storage_root()
    # Directory flock serializes publishers without creating persistent lock files.
    descriptor = os.open(root, os.O_RDONLY)
    try:
        fcntl.flock(descriptor, fcntl.LOCK_EX)
        return _publish_preview(content, owner, parsed, root)
    finally:
        os.close(descriptor)


def _current_preview_content(saved, parsed):
    refreshed = {**saved, "positions": [dict(position) for position in saved["positions"]]}
    if "workshop_due_date" in parsed:
        refreshed["workshop_due_date"] = parsed["workshop_due_date"]
        refreshed["warnings"] = [warning for warning in saved.get("warnings", []) if warning not in _WORKSHOP_DATE_WARNINGS]
        refreshed["warnings"].extend(warning for warning in parsed.get("warnings", []) if warning in _WORKSHOP_DATE_WARNINGS)
    candidates = {(position["reference"], position["source_page"]): position for position in parsed["positions"]
                  if "instructions" in position}
    for position in refreshed["positions"]:
        candidate = candidates.get((position["reference"], position["source_page"]))
        if candidate and all(candidate.get(key) == position.get(key) for key in ("quantity", "width", "height", "material")):
            position.update(description=candidate["description"], instructions=candidate.get("instructions"))
    return refreshed


def _publish_preview(content, owner, parsed, root, *, ticket=None):
    source_id = hashlib.sha256(content).hexdigest()
    sheets = parsed.pop("_manufacturing_sheets", None)
    if ticket is not None:
        source_id = _pair_id(source_id, hashlib.sha256(ticket).hexdigest())
        parsed["source_id"] = source_id
    destination = root / source_id
    refresh_empty = False
    if destination.exists() or destination.is_symlink():
        existing = resolve_preview(source_id)
        # An empty preview cannot bind a confirmed dossier (confirmed_payload).
        # Preserve populated manifests and every original PDF byte indefinitely.
        if existing["preview"]["positions"] or not parsed["positions"]:
            return _current_preview_content(existing["preview"], parsed)
        refresh_empty = True
        owner = existing["owner"]
    # Publish only a complete source and signed manifest. A rendering failure
    # must not leave an incomplete permanent folder blocking the next import.
    with tempfile.TemporaryDirectory(prefix=".pending-", dir=root) as temporary:
        folder = Path(temporary)
        assets = {}

        def write_asset(name, data):
            path = folder / name
            with path.open("xb") as stream:
                os.chmod(path, 0o600)
                stream.write(data)
            assets[name] = hashlib.sha256(data).hexdigest()

        write_asset("source.pdf", content)
        if ticket is not None:
            write_asset("workshop-ticket.pdf", ticket)
        with fitz.open(stream=content, filetype="pdf") as doc:
            for index, crop in enumerate(parsed.pop("_crops")):
                # Prefer the isolated drawing for the import preview as well
                # as the atelier suggestion; the full PDF remains immutable.
                selected = crop.get("technical") or crop
                page = doc[selected["page"]]
                rect = fitz.Rect(selected["rect"]) & page.rect
                if rect.is_empty:
                    continue
                # Bound render memory even for pathological PDF page sizes.
                scale = min(1.4, 1400 / max(rect.width, rect.height))
                image = page.get_pixmap(matrix=fitz.Matrix(scale, scale), clip=rect, alpha=False).tobytes("png")
                write_asset(f"position-{index}.png", image)
                parsed["positions"][index]["visual_url"] = f"/v2/workshop-imports/{source_id}/visual/{index}"
        parsed["source_id"] = source_id
        manifest = {"version": 1, "source_id": source_id, "owner": owner, "preview": parsed, "assets": assets}
        if sheets is not None:
            manifest["manufacturing_sheets"] = sheets
        envelope = {"manifest": manifest, "signature": _signature(manifest)}
        with (folder / "manifest.json").open("xb") as stream:
            os.chmod(folder / "manifest.json", 0o600)
            stream.write(_canonical(envelope))
        if refresh_empty:
            old_manifest = (destination / "manifest.json").read_bytes()
            backup = root / (".empty-preview-" + source_id + "-" + hashlib.sha256(old_manifest).hexdigest() + ".json")
            if not backup.exists():
                with backup.open("xb") as stream:
                    os.chmod(backup, 0o600)
                    stream.write(old_manifest)
            # Publish assets first and the signed manifest last. Existing readers
            # see the complete empty or populated preview, never a partial one.
            for name in assets:
                if name == "source.pdf":
                    continue
                target = destination / name
                if target.is_symlink() or (target.exists() and hashlib.sha256(target.read_bytes()).hexdigest() != assets[name]):
                    raise HTTPException(409, "Visuel d'import existant incompatible.")
                os.replace(folder / name, target)
            os.replace(folder / "manifest.json", destination / "manifest.json")
            return parsed
        try:
            folder.rename(destination)
        except OSError as exc:
            if exc.errno not in (errno.EEXIST, errno.ENOTEMPTY):
                raise
            # A concurrent identical import won. Verify its immutable assets.
            return resolve_preview(source_id)["preview"]
    return parsed


def resolve_preview(source_id: str) -> dict:
    """Resolve a source using only its opaque ID, never a submitted path/URL.

    Returns {source_id, owner, preview, source_path: str, visual_paths: {index: str}}.
    Authorization is the route's responsibility. Sources do not expire after
    confirmation: production dossiers must retain the original PDF and plans.
    """
    if not _SOURCE_ID.fullmatch(source_id):
        raise HTTPException(404, "Source d'import introuvable.")
    root = _storage_root()
    folder = root / source_id
    if folder.is_symlink() or not folder.is_dir():
        raise HTTPException(404, "Source d'import introuvable.")
    try:
        manifest_path = folder / "manifest.json"
        if manifest_path.is_symlink() or manifest_path.stat().st_size > 8 * 1024 * 1024:
            raise ValueError("manifest")
        envelope = json.loads(manifest_path.read_bytes())
        manifest = envelope["manifest"]
        if not hmac.compare_digest(envelope["signature"], _signature(manifest)):
            raise ValueError("signature")
        if manifest["source_id"] != source_id or manifest["version"] != 1:
            raise ValueError("identity")
        assets = manifest["assets"]
        plan_hash = assets.get("source.pdf")
        ticket_hash = assets.get("workshop-ticket.pdf")
        sheets = manifest.get("manufacturing_sheets")
        identity = _pair_id(plan_hash, ticket_hash) if ticket_hash else plan_hash
        if identity != source_id or bool(ticket_hash) != bool(sheets):
            raise ValueError("source hash")
        if sheets and len(sheets) != len(manifest["preview"]["positions"]):
            raise ValueError("paired positions")
        paths = {}
        for name, digest in assets.items():
            if name not in ("source.pdf", "workshop-ticket.pdf") and not re.fullmatch(r"position-\d+\.png", name):
                raise ValueError("asset")
            path = folder / name
            if path.is_symlink() or path.resolve().parent != folder:
                raise ValueError("path")
            if hashlib.sha256(path.read_bytes()).hexdigest() != digest:
                raise ValueError("digest")
            paths[name] = str(path)
        alu_sheets = [sheet for sheet in sheets or () if sheet.get("layout") == "alu-manufacturing"]
        if alu_sheets:
            from .workshop_manufacturing_import import restore_wrapped_cut_labels
            restore_wrapped_cut_labels(alu_sheets, paths["workshop-ticket.pdf"])
        return {"source_id": source_id, "owner": manifest["owner"], "preview": _normalize_saved_preview(manifest["preview"]),
                "source_path": paths["source.pdf"], "workshop_ticket_path": paths.get("workshop-ticket.pdf"),
                "manufacturing_sheets": sheets,
                "visual_paths": {int(name[9:-4]): path for name, path in paths.items() if name.endswith(".png")}}
    except (OSError, ValueError, KeyError, TypeError) as exc:
        raise HTTPException(409, "Source d'import altérée ou incomplète ; réimporter le PDF.") from exc
