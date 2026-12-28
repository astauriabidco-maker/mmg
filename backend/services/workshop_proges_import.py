"""Read the matched PROGES PVC shop drawing and fabrication report."""

from collections import defaultdict
import re

import fitz


DRAWING_ORDER = re.compile(r"(?im)^[ \t]*[ÉE]dition du croquis des ch[âa]ssis\s*:\s*(PVC\d{6,})[ \t]+(.+?)\s*$")
REPORT_ORDER = re.compile(r"(?im)^[ \t]*Affaire\s*:\s*(PVC\d{6,})[ \t]+(.+?)\s*$")
DRAWING_POSITION = re.compile(
    r"(?i)Repère\s*:\s*(\d{1,16})[ \t]*\n([^\n]+)\n"
    r"Quantité\s*:\s*(\d+)\s+L\s*:\s*(\d+(?:[,.]\d+)?)\s+H\s*:\s*(\d+(?:[,.]\d+)?)"
)
REPORT_POSITION = re.compile(r"(?im)^[ \t]*LOT\s*:[ \t]*.*?REP[ÈE]RE\s*:\s*(\d{1,16})[ \t]*$")
REPORT_DIMENSIONS = re.compile(r"(?i)Qté\s*=\s*(\d+)\s+Largeur\s*=\s*([\d,]+)(?:[ \t]+Ep\.\s*Vitre\s*=\s*[\d,]+\s*mm)?\s+Hauteur\s*=\s*([\d,]+)")
CODES = re.compile(r"^[A-Z\d -]{1,6}$")
PRIVATE = re.compile(r"@|€|\b(?:IBAN|RIB|TTC)\b", re.I)
COORDINATES = ("x0", "y0", "x1", "y1")


def require(condition, message):
    if not condition:
        raise ValueError(message)


def pdf_document(content, label):
    try:
        return fitz.open(stream=content, filetype="pdf")
    except (RuntimeError, ValueError) as error:
        raise ValueError(f"{label} PDF illisible.") from error


def check_page_count(document, limit, label):
    require(not document.needs_pass and 0 < len(document) <= limit,
            f"{label} : PDF non protégé requis, {limit} pages maximum.")


def dimensions(quantity, width, height):
    values = (int(quantity), float(width.replace(",", ".")), float(height.replace(",", ".")))
    require(all(0 < value <= 1_000_000 for value in values), "Quantité ou dimensions PROGES invalides.")
    return values


def normalized(text):
    return " ".join(text.split()).casefold()


def drawing_positions(document):
    positions = {}
    identity = None
    for page_number, page in enumerate(document, 1):
        order = DRAWING_ORDER.search(page.get_text())
        require(order is not None, f"Cartouche du croquis PROGES absent en page {page_number}.")
        current_identity = (order[1].upper(), " ".join(order[2].split()))
        require(identity is None or identity == current_identity, "Le croquis contient plusieurs affaires.")
        identity = current_identity
        blocks = page.get_text("blocks")
        pictures = [fitz.Rect(image["bbox"]) for image in page.get_image_info()]
        for x, _, _, bottom, text, *_ in blocks:
            marker = DRAWING_POSITION.search(text)
            if marker is None:
                continue
            reference, kind, quantity, width, height = marker.groups()
            require(reference not in positions, f"Repère {reference} répété dans les croquis.")
            candidates = [image for image in pictures
                          if x <= image.x0 < x + 120 and 0 <= image.y0 - bottom < 38
                          and image.width > 40 and image.height > 40 and page.rect.contains(image)]
            require(len(candidates) == 1, f"Impossible d’isoler le croquis du repère {reference}.")
            image = candidates[0]
            system_labels = [value.splitlines()[0].strip() for left, top, _, _, value, _, block_type in blocks
                             if block_type == 0 and x - 12 <= left < image.x0 + 12 and 0 <= top - image.y1 < 24
                             and re.match(r"[ \t]*(?:K[OÖ]MMERLING|PROFINE)\b", value, re.I)]
            require(len(system_labels) <= 1, f"Gamme PVC non reconnue pour le repère {reference}.")
            require(not page.get_text(clip=image).strip(), f"Le croquis du repère {reference} contient du texte extérieur au dessin.")
            positions[reference] = {"kind": " ".join(kind.split()), "dimensions": dimensions(quantity, width, height),
                                    "system": next(iter(system_labels), None), "page": page_number, "region": dict(zip(COORDINATES, image))}
    require(positions, "Aucun repère PVC trouvé dans le croquis PROGES.")
    return identity, positions


def report_tables(page, page_number, previous_glass=None):
    require(590 < page.rect.width < 600, f"Largeur de tableau PROGES non reconnue en page {page_number}.")
    rows = defaultdict(list)
    for x, y, _, _, value, *_ in page.get_text("words"):
        rows[round(y, 1)].append((x, value))
    marked_y = [span["bbox"][1] for block in page.get_text("dict", flags=fitz.TEXTFLAGS_TEXT)["blocks"]
                for line in block["lines"] for span in line["spans"]
                if span["text"].strip() and span["color"] == 0xFF0033]
    tables = {"cuts": [], "accessories": [], "glass": []}
    columns = None
    for y, row in sorted(rows.items()):
        row.sort()
        labels = {value for _, value in row}
        if {"Référence", "Désignation", "Qté"} <= labels:
            if {"Larg.", "Haut."} <= labels:
                columns = "glass"
            elif {"Coloris", "Débit", "Coupe"} <= labels:
                columns = "items"
            else:
                raise ValueError(f"Colonnes PROGES non reconnues en page {page_number}.")
            continue
        if columns is None:
            continue

        def cell(left, right):
            return " ".join(value for x, value in row if left <= x < right)

        code = cell(0, 100)
        if len(row) == 1 and CODES.fullmatch(code):
            continue  # PROGES catalogue group such as K6, RX or SG.
        if columns == "glass" and not code:
            note = cell(125, 440)
            target = tables["glass"][-1] if tables["glass"] else previous_glass
            require(target and not cell(0, 125) and not cell(440, 600),
                    f"Annotation de vitrage orpheline en page {page_number}.")
            if note == "DEPOLI" and target["code"].endswith("OPAQ") and "DEPOLI" not in target["name"]:
                target["name"] += " DEPOLI"
                continue
            require(not target.get("bars") and re.fullmatch(r"Avec petits-bois\s*:\s*(?:dans le vitrage|collés) \d+(?: x \d+)?\s*mm", note, re.I),
                    f"Annotation de vitrage à vérifier en page {page_number}.")
            target.update(bars=note, bars_page=page_number)
            continue
        require(code and len(code) <= 48, f"Référence de composant PROGES illisible en page {page_number}.")
        if columns == "glass":
            thickness, name = cell(100, 125), cell(125, 440)
            values = [cell(440, 482), cell(482, 528), cell(528, 600), thickness]
            require(name and all(value.isdecimal() and int(value) > 0 for value in values),
                    f"Cotes de vitrage PROGES illisibles en page {page_number}.")
            quantity, width, height, thickness = map(int, values)
            tables["glass"].append({"code": code, "name": name, "quantity": quantity, "width": width,
                                    "height": height, "thickness": thickness, "page": page_number})
            continue
        name, color = cell(100, 300), cell(300, 372)
        quantity, length = cell(372, 410), cell(410, 465)
        require(quantity.isdecimal() and int(quantity) > 0 and color,
                f"Quantité ou coloris PROGES illisible en page {page_number}.")
        item = {"code": code, "name": name, "color": color, "quantity": int(quantity),
                "marked": any(abs(top - y) < 0.3 for top in marked_y), "page": page_number}
        if length in {"pièce", "paire", "unité"}:
            if length != "pièce":
                item["unit"] = length
            tables["accessories"].append(item)
        else:
            angles = cell(465, 540).split("/")
            require(re.fullmatch(r"\d+(?:[,.]\d+)?", length) and float(length.replace(",", ".")) > 0 and
                    len(angles) == 2 and all(re.fullmatch(r"\s*\d+(?:[,.]\d+)?\s*", angle) for angle in angles),
                    f"Longueur ou angles de débit PROGES illisibles en page {page_number}.")
            tables["cuts"].append({**item, "length": length, "angles": [angle.strip() for angle in angles],
                                   "codes": " · ".join(value for value in (cell(540, 562), cell(562, 600)) if value)})
    require(columns is not None and (any(tables.values()) or (previous_glass and previous_glass.get("bars_page") == page_number)), f"Tableau de fabrication PROGES absent en page {page_number}.")
    return tables


def opening_data(text, height):
    """Only labelled header values, never hardware references or inferred handing."""
    header = re.split(r"(?im)^[ \t]*(?:Conception\s*:|Référence\s+Désignation)", text, maxsplit=1)[0]
    sides = re.findall(r"(?im)^[ \t]*Ouvrant[ \t]+[àa][ \t]+(droite|gauche)[ \t]*$", header)
    handles = re.findall(r"(?im)^[ \t]*H[ \t]+Poign[ée]e[ \t]*=[ \t]*(\d+(?:[.,]\d+)?)[ \t]*(?:mm)?[ \t]*$", header)
    value = float(handles[0].replace(",", ".")) if len(handles) == 1 else None
    return {"opening_side": "Ouvrant à " + sides[0].lower() if len(sides) == 1 else "",
            "handle_height_mm": value if value and value < height else None}


def refresh_openings(resolved):
    """Enrich legacy drafts in memory, using the verified ticket and original page mapping."""
    pairs = [(position, sheet) for position, sheet in zip(resolved["preview"]["positions"], resolved["manufacturing_sheets"])
             if sheet.get("layout") == "pvc-proges" and "opening_side" not in sheet["manufacturing"]]
    if not pairs:
        return
    with fitz.open(resolved["workshop_ticket_path"]) as doc:
        for position, sheet in pairs:
            report = sheet["manufacturing"]
            text = doc[report["pages"][0] - 1].get_text(sort=True)
            marker = REPORT_POSITION.search(text)
            if marker and marker[1] == position["reference"]:
                report.update(opening_data(text, position["height"]))
            sheet["specs"]["opening"] = report.get("opening_side", "")


def fabrication_positions(document, identity, drawings):
    reports = {}
    active = None
    report_label = None
    for page_number, page in enumerate(document, 1):
        text = page.get_text(sort=True)
        order = REPORT_ORDER.search(text)
        require(order and order[1].upper() == identity[0] and normalized(order[2]) in {
                    normalized(identity[1]), normalized(identity[0])}
                and re.search(r"(?im)^[ \t]*FICHE DE FABRICATION[ \t]*$", text),
                f"La fiche de fabrication p. {page_number} ne correspond pas à l’affaire du croquis.")
        require(report_label in (None, normalized(order[2])), "Libellés d’affaire différents entre les pages.")
        report_label = normalized(order[2])
        marker = REPORT_POSITION.search(text)
        if marker:
            active = marker[1]
            require(active in drawings and active not in reports,
                    f"Repère {active} absent du croquis ou répété dans la fiche de fabrication.")
            drawing = drawings[active]
            size = REPORT_DIMENSIONS.search(text)
            finish = re.search(r"(?im)^[ \t]*COLORIS\s*:[ \t]*\S+[ \t]+([^\n]+)", text)
            require(size and dimensions(*size.groups()) == drawing["dimensions"],
                    f"Quantité ou dimensions différentes entre croquis et fabrication au repère {active}.")
            require(finish and any(normalized(re.sub(r"(?i)^\s*CHASSIS\s*:", "", line)) == normalized(drawing["kind"]) for line in text.splitlines()),
                    f"Configuration ou finition à vérifier au repère {active}.")
            if not drawing["system"]:
                codes = re.findall(r"(?im)^\s*Conception\s*:\s*(K6[ \t]+[A-Z0-9-]{3,18})[ \t]+DORM\b", text)
                require(len(codes) == 1, f"Gamme et référence de conception à vérifier au repère {active}.")
                drawing["system"] = "Conception " + " ".join(codes[0].split())
            reports[active] = {**opening_data(text, drawing["dimensions"][2]), "finish": " ".join(finish[1].split()), "pages": [], "cuts": [], "accessories": [], "glass": []}
        require(active is not None, f"Repère manquant avant la page {page_number} de fabrication.")
        report = reports[active]
        report["pages"].append(page_number)
        prior = report["glass"][-1] if report["glass"] else None
        for key, items in report_tables(page, page_number, prior).items():
            report[key].extend(items)
    require(set(reports) == set(drawings), "Le croquis et la fiche de fabrication ne contiennent pas les mêmes positions.")
    return reports, report_label


def parse_proges_pair(croquis, fabrication):
    with pdf_document(croquis, "Croquis PVC PROGES") as drawing_doc, pdf_document(fabrication, "Fiche de fabrication PROGES") as report_doc:
        check_page_count(drawing_doc, 100, "Croquis PVC PROGES")
        check_page_count(report_doc, 300, "Fiche de fabrication PROGES")
        (order, client), drawings = drawing_positions(drawing_doc)
        reports, report_label = fabrication_positions(report_doc, (order, client), drawings)

        notes = any(re.search(r"(?i)PETIT BOIS|grille de ventilation", page.get_text()) for page in drawing_doc)
    warnings = []
    if notes:
        warnings.append("Consignes sur le croquis : vérifier les petits-bois et la ventilation avant transmission.")
    if report_label != normalized(client):
        warnings.append("La fiche répète le numéro d’affaire. Vérifier le client indiqué sur le croquis.")
    if any(row["system"].startswith("Conception ") for row in drawings.values()):
        warnings.append("Gamme commerciale absente du croquis. Référence de conception affichée, gamme à confirmer.")
    positions, crops, sheets = [], [], []
    for reference, drawing in drawings.items():
        report = reports[reference]
        kind, system = drawing["kind"], drawing["system"]
        quantity, width, height = drawing["dimensions"]
        parts = report["cuts"] + report["accessories"] + report["glass"]
        require(report["cuts"] and report["glass"], f"Débit ou vitrage manquant au repère {reference}.")
        safe_fields = [kind, system, report["finish"], *(row[key] for row in parts for key in ("code", "name"))]
        require(all(not PRIVATE.search(text) and normalized(client) not in normalized(text)
                    and order.casefold() not in text.casefold() for text in safe_fields),
                f"Vérifiez les libellés techniques du repère {reference}.")
        positions.append({"reference": reference, "quantity": quantity, "width": width, "height": height,
                          "material": "PVC", "position_type": "FABRICATION", "color": report["finish"], "system_type": system,
                          "description": kind, "notes": None, "visual_url": None, "source_page": drawing["page"], "warnings": []})
        crops.append({"page": drawing["page"] - 1, "rect": list(drawing["region"].values()), "format": "croquis-proges"})
        sheets.append({"layout": "pvc-proges", "page": drawing["page"], "views": {"front": drawing["region"]},
                       "specs": {"variant": system, "finish": report["finish"], "opening": report["opening_side"]},
                       "manufacturing": {**report, "format": "pvc-proges", "kind": kind, "plan_page": drawing["page"], "warnings": []}})
    return {"reference": order, "client_name": client, "positions": positions, "workshop_due_date": None,
            "warnings": warnings, "_crops": crops, "_manufacturing_sheets": sheets}

