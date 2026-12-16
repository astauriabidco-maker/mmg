"""Read the matched Logikal drawing and workshop-ticket exports for ALU positions."""

import re
from collections import defaultdict

import fitz


ORDER = re.compile(r"(?:N[°º]\s*offre|Offre\s+n[°º])\s*:\s*([A-Z]+\d{5,}[A-Z0-9.-]*)", re.I)
PLAN = re.compile(r"(?m)^[ \t]*Pos\.\s*(\d{1,8})\s*,\s*Quantit[ée]\s*:\s*(\d+)\b")
TICKET = re.compile(r"(?mi)^[ \t]*(?:(Suite de la position)\s+|Position\s*:\s*)(\d{1,8})\b")
DIMENSIONS = re.compile(r"(?m)^[ \t]*Taille\s*:\s*(\d[\d \u202f]*)\s*[x×]\s*(\d[\d \u202f]*)\s*mm")
CUT = re.compile(r"^\s*(\d+)\s*\((\d+)\)\s+Pce\s+([\w.-]+)\s{2,}(.+?)\s{2,}(\d[\d \u202f]*,\d+)\s+(\d{1,3})°\s*-\s*(\d{1,3})°", re.I)
GLASS = re.compile(r"^\s*(\d+)\s*\((\d+)\)\s+Pce\s+(\d[\d \u202f]*)\s{2,}(\d[\d \u202f]*)\s{2,}[\d,]+\s+(.+?)(?:\s{2,}|$)", re.I)
CUT_LABELS = {"profilés": "profiles", "parclose": "beads", "parcloses": "beads", "vitrage": "glazing", "ferrure": "", "joints": "", "accessoires": ""}
SPACES = re.compile(r"[ \t\u00a0\u202f]+")


def integer(value):
    return int(re.sub(r"\s+", "", value))


def field(text, label):
    match = re.search(rf"(?mi)^[ \t]*(?:{label})\s*:[ \t]*([^\r\n]+)", text)
    return re.split(r" {3,}", match[1].strip(), maxsplit=1)[0] if match else ""


def _tag(words, name):
    return next((fitz.Rect(word[:4]) for word in words if word[4] == name), None)


def horizontal_with_annotations(page, rect):
    """Isolate B–B and complete the attached Logikal hardware notes."""
    vertical = page.search_for("A-A")
    if len(vertical) == 1 and abs(rect.x1 - vertical[0].x0 - 1) < 0.1:
        labels = page.get_text("dict", flags=fitz.TEXTFLAGS_DICT & ~fitz.TEXT_PRESERVE_IMAGES)
        neighboring_cotes = [
            line["bbox"][0] for block in labels["blocks"] for line in block.get("lines", [])
            if abs(line["dir"][1]) > 0.9
            and vertical[0].x0 - 2 <= line["bbox"][0] < rect.x1 < line["bbox"][2]
            and rect.y0 <= line["bbox"][1] and line["bbox"][3] <= rect.y1
            and re.fullmatch(r"\d+(?:[,.]\d+)?", "".join(span["text"] for span in line["spans"]).strip())
        ]
        if neighboring_cotes:
            rect = fitz.Rect(rect.x0, rect.y0, min(neighboring_cotes), rect.y1)
    footer = page.search_for("Nom d'affaire:")
    if len(footer) != 1:
        return rect
    technical_bottom = footer[0].y0 - 6
    blocks = [block for block in page.get_text("blocks")
              if block[6] == 0 and rect.x0 <= block[0] < block[2] <= rect.x1
              and block[3] < technical_bottom]
    notes = [block for block in blocks
             if block[0] <= rect.x0 + 10 and block[1] < rect.y1 < block[3]
             and re.match(r"\s*\d+\s*x\s+(?=[^\W\d_])", block[4], re.I)]
    if len(notes) != 1:
        return rect
    bottom = notes[0][3]
    for block in blocks:
        if (abs(block[1] - bottom) <= 1
                and re.fullmatch(r"\s*\d+(?:[,.]\d+)?\s*mm\s+[\d,. ]+\s*m²\s+\d+\s*[x×]\s*\d+\s*mm\s*",
                                 block[4], re.I)):
            bottom = max(bottom, block[3])
    next_top = min((block[1] for block in blocks if block[1] >= bottom), default=technical_bottom)
    return fitz.Rect(rect.x0, rect.y0, rect.x1, min(bottom + 2, next_top, technical_bottom))


def _plan_views(page, width, height):
    words = page.get_text("words")
    vertical = _tag(words, "A-A")
    horizontal = _tag(words, "B-B")
    viewpoint = _tag(words, "extérieure")
    footer = page.search_for("Nom d'affaire:")
    if vertical is None or horizontal is None or viewpoint is None or len(footer) != 1:
        raise ValueError("Le plan doit contenir une vue extérieure, les coupes A–A et B–B et un cartouche identifiable.")
    technical = [(fitz.Rect(word[:4]), word[4]) for word in words if word[3] < footer[0].y0 - 4]
    heights = [rect for rect, word in technical if word == str(height)
               and viewpoint.y1 < rect.y0 < horizontal.y0 and rect.x1 < vertical.x0 - 8]
    elevation_widths = [rect for rect, word in technical if word == str(width)
                        and viewpoint.y1 < rect.y0 < horizontal.y0 and rect.x1 < vertical.x0 - 8]
    cut_widths = [rect for rect, word in technical if word == str(width)
                  and horizontal.y0 < rect.y0 and rect.x1 < vertical.x0]
    section_words = [rect for rect, _ in technical if rect.x0 >= vertical.x0 - 3 and rect.y0 >= vertical.y0 - 1]
    if len(heights) != 1 or len(elevation_widths) != 1 or not cut_widths or not section_words:
        raise ValueError("Les cotes hors tout du bon et du plan ne se rapprochent pas de façon unique.")
    front = fitz.Rect(max(page.rect.x0 + 5, horizontal.x0 - 11), viewpoint.y1 + 3,
                     heights[0].x1 + 7, min(horizontal.y0 - 1, elevation_widths[0].y1 + 4))
    a = fitz.Rect(vertical.x0 - 5, vertical.y0 - 4,
                  min(page.rect.x1 - 4, max(rect.x1 for rect in section_words) + 10),
                  min(footer[0].y0 - 6, max(rect.y1 for rect in section_words) + 9))
    b = fitz.Rect(max(page.rect.x0 + 5, horizontal.x0 - 5), horizontal.y0 - 1,
                  vertical.x0 + 1, max(rect.y1 for rect in cut_widths) + 3)
    views = {"front": front, "vertical": a, "horizontal": horizontal_with_annotations(page, b)}
    if any(not page.rect.contains(rect) or min(rect.width, rect.height) < 30 for rect in views.values()):
        raise ValueError("Les recadrages du plan doivent être vérifiés au Bureau.")
    return {name: dict(zip(("x0", "y0", "x1", "y1"), rect)) for name, rect in views.items()}


def _cut_columns(match):
    per, total, reference, label, length, first, second = match.groups()
    return {"reference": reference, "designation": SPACES.sub(" ", label), "length": SPACES.sub("", length),
            "angles": [int(first), int(second)], "quantity": int(per), "total": int(total)}


def _wrapped_groove(label, match, following):
    if (label.endswith(" à double") and following.strip().casefold() == "gorge à tôle"
            and abs(len(following) - len(following.lstrip()) - match.start(4)) <= 1):
        return " " + following.strip()
    return ""


def restore_wrapped_cut_labels(sheets, ticket_path):
    """Refresh old signed views from the original ticket, without rewriting the manifest."""
    pending = defaultdict(list)
    for sheet in sheets:
        for cut in sheet["manufacturing"]["cuts"]:
            if cut["designation"].endswith(" à double"):
                pending[cut["page"]].append(cut)
    if not pending:
        return
    with fitz.open(ticket_path) as ticket:
        for number, candidates in pending.items():
            lines = ticket[number - 1].get_text(sort=True).splitlines()
            for line, following in zip(lines, lines[1:]):
                match = CUT.match(line)
                if match is None:
                    continue
                columns = _cut_columns(match)
                suffix = _wrapped_groove(columns["designation"], match, following)
                if suffix:
                    for cut in candidates:
                        if all(cut[key] == value for key, value in columns.items()):
                            cut["designation"] += suffix


def _ticket_lines(pages, expected):
    cuts, glazing = [], []
    section = ""
    for number, text in pages:
        lines = text.splitlines()
        for line, following in zip(lines, lines[1:] + [""]):
            stripped = line.strip()
            if stripped.casefold() in CUT_LABELS:
                section = CUT_LABELS[stripped.casefold()]
                continue
            if section in ("profiles", "beads"):
                match = CUT.match(line)
                if match:
                    cut = _cut_columns(match)
                    if cut["quantity"] * expected != cut["total"]:
                        raise ValueError("La quantité totale d’une ligne de débit ne correspond pas au nombre d’ouvrages.")
                    cut["designation"] += _wrapped_groove(cut["designation"], match, following)
                    cuts.append({**cut, "family": section, "page": number})
                elif cuts and re.fullmatch(r"[ \t]*(?:française|pré-assemblé|mm|dormant|ouvrant|fenêtre|porte(?:-fenêtre)?)[ \t]*", line, re.I):
                    cuts[-1]["designation"] += " " + stripped
                elif re.match(r"^\s*\d+\s*\(\d+\)\s+Pce ", line, re.I):
                    raise ValueError("Une ligne de débit du bon n’a pas pu être lue.")
            elif section == "glazing" and (match := GLASS.match(line)):
                per, total, width, height, designation = match.groups()
                if integer(per) * expected != integer(total):
                    raise ValueError("La quantité totale de vitrage ne correspond pas au nombre d’ouvrages.")
                glazing.append({"quantity": int(per), "total": int(total), "width": integer(width),
                                "height": integer(height), "designation": designation.strip(), "page": number})
    if not cuts or not glazing:
        raise ValueError("Le débit ou le remplissage de la position ne peut pas être rapproché du bon d’atelier.")
    return cuts, glazing


def _check_pdf(doc, limit):
    if doc.needs_pass or not 1 <= len(doc) <= limit:
        raise ValueError(f"PDF non protégé requis, {limit} pages maximum.")


def parse_manufacturing_pair(plan, ticket):
    """Match immutable source versions and derive a technical sheet per position."""
    try:
        plan_doc = fitz.open(stream=plan, filetype="pdf")
    except (RuntimeError, ValueError) as exc:
        raise ValueError("Plan d’affaire PDF illisible.") from exc
    with plan_doc:
        try:
            ticket_doc = fitz.open(stream=ticket, filetype="pdf")
        except (RuntimeError, ValueError) as exc:
            raise ValueError("Bon d’atelier PDF illisible.") from exc
        with ticket_doc:
            _check_pdf(plan_doc, 100)
            _check_pdf(ticket_doc, 300)
            by_position = defaultdict(list)
            order_numbers = set()
            last = None
            for number, page in enumerate(ticket_doc, 1):
                text = page.get_text(sort=True)
                order_numbers.update(value.upper() for value in ORDER.findall(text))
                match = TICKET.search(text)
                if not match:
                    if re.search(r"Contrôle de production en usine", text, re.I):
                        last = None
                        continue
                    raise ValueError(f"Repère du bon d’atelier non reconnu en page {number}.")
                continuation, ref = match.groups()
                if (continuation and ref != last) or (not continuation and ref in by_position):
                    raise ValueError(f"Pages du bon d’atelier mal associées au repère {ref}.")
                last = ref
                by_position[ref].append((number, text))
            if len(order_numbers) != 1:
                raise ValueError("Le bon d’atelier doit correspondre à une seule affaire et à une seule révision.")
            reference = next(iter(order_numbers))
            client = ""
            positions, crops, sheets = [], [], []
            seen = set()
            for index, page in enumerate(plan_doc):
                text = page.get_text(sort=True)
                anchor = PLAN.search(text)
                if not anchor or {value.upper() for value in ORDER.findall(text)} != {reference}:
                    raise ValueError(f"Affaire, révision ou repère différent dans le plan, page {index + 1}.")
                ref, quantity = anchor[1], int(anchor[2])
                if ref in seen or ref not in by_position or quantity <= 0:
                    raise ValueError(f"Repère {ref} répété ou absent du bon d’atelier.")
                seen.add(ref)
                lines = text[anchor.end():].strip().splitlines()
                kind = lines[0].strip() if lines else ""
                account = field(text, "Commande")
                finish = field(text, r"Trait\.\s*surface")
                system = field(text, "Série")
                if not (kind and account and finish and re.search(r"\bCortizo\b", system, re.I)):
                    raise ValueError(f"Le plan ALU de la position {ref} n’est pas reconnu.")
                if client and client.casefold() != account.casefold():
                    raise ValueError("Les pages ne désignent pas toutes la même affaire.")
                client = account
                group = by_position[ref]
                head_page, head = group[0]
                dimensions = DIMENSIONS.search(head)
                qty_match = re.search(r"(?mi)^[ \t]*Quantit[ée]\s*:\s*(\d+)\s+Pce\b", head)
                ticket_finish = field(head, r"Trait\.\s*surface")
                if not dimensions or not qty_match or int(qty_match[1]) != quantity or not ticket_finish.startswith(finish):
                    raise ValueError(f"Quantité, finition ou cotes à rapprocher au repère {ref}.")
                width, height = (integer(value) for value in dimensions.groups())
                cuts, glazing = _ticket_lines(group, quantity)
                views = _plan_views(page, width, height)
                warnings = []
                for number, body in group:
                    warnings.extend({"message": message.strip(), "page": number}
                                    for message in re.findall(r"(?mi)^[ \t]*ATTENTION\s*!?\s*:[ \t]*\n[ \t]*([^\n]+)", body))
                handle = re.search(r"\bHP\s*:\s*(milieu\s*\(\s*[\d.,]+\s*mm\s*\)|[\d.,]+\s*mm)", text, re.I)
                corner = field(head, r"Dormant-Assemblages angulaires|Assemblages angulaires")
                joint = field(head, r"Type de raccords T")
                drain = field(head, "Drainage")
                safe_texts = [kind, system, finish, corner, joint, drain,
                              *[row["designation"] for row in cuts + glazing], *[warning["message"] for warning in warnings]]
                if any(re.search(r"@|€|\b(?:IBAN|RIB|TTC)\b", value, re.I) or client.casefold() in value.casefold()
                       or reference.casefold() in value.casefold() for value in safe_texts):
                    raise ValueError("Une caractéristique contient des informations à contrôler au Bureau.")
                details = {"plan_page": index + 1, "ticket_start": head_page, "ticket_end": group[-1][0],
                           "kind": kind, "has_threshold": any(cut["designation"].casefold().startswith("seuil ") for cut in cuts),
                           "viewpoint": "Vue extérieure", "passive_right": any(word[4] == "SF" for word in page.get_text("words")),
                           "handle": handle[1] if handle else "", "corner": corner, "joint": joint, "drain": drain,
                           "cuts": cuts, "glazing": glazing, "warnings": warnings}
                sheets.append({"layout": "alu-manufacturing", "page": index + 1, "views": views,
                               "specs": {"variant": system, "finish": finish, "opening": "Vue extérieure"},
                               "manufacturing": details})
                crop = {"page": index, "rect": list(views["front"].values()), "format": "plan-alu-affaire"}
                positions.append({"reference": ref, "quantity": quantity, "width": width, "height": height,
                                  "material": "ALU", "position_type": "FABRICATION", "color": finish, "system_type": system,
                                  "description": kind, "notes": None, "visual_url": None, "source_page": index + 1,
                                  "warnings": [f"{item['message']} · Bon d’atelier p. {item['page']}" for item in warnings]})
                crops.append(crop)
            if set(by_position) != seen:
                raise ValueError("Le plan d’affaire et le bon d’atelier ne contiennent pas les mêmes positions.")
            return {"reference": reference, "client_name": client, "positions": positions, "workshop_due_date": None,
                    "warnings": [], "_crops": crops, "_manufacturing_sheets": sheets}
