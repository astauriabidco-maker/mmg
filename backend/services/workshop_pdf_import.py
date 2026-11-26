"""Native workshop PDF extraction and private, tamper-evident import sources.

No stock movements, OCR subprocesses, network calls or customer fixtures here.
Page numbers in the public contract are one-based. Crop indexes are zero-based.
"""
from __future__ import annotations

import errno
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


def _fold(value: str) -> str:
    return "".join(c for c in unicodedata.normalize("NFKD", value) if not unicodedata.combining(c)).lower()


def _number(value):
    return float(value.replace(" ", "").replace(",", ".")) if value else None


def _overlap_area(rectangle, clip):
    intersection = fitz.Rect(rectangle) & clip
    return max(0, intersection.width) * max(0, intersection.height)


def _field(text, label):
    match = re.search(r"(?im)^[ \t]*(?:" + label + r")[ \t]*[:=][ \t]*([^\n]+)", text)
    return match.group(1).strip() if match else None


def _page_text(page):
    # Reassemble spans on the same baseline: APR/ARS often put the quantity
    # in a separate text block horizontally aligned with the position label.
    rows = []
    for block in page.get_text("dict")["blocks"]:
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


def _material(text):
    folded = _fold(text)
    if re.search(r"\b(pvc|kommerling|komerling|veka|salamander)\b", folded):
        return "PVC"
    if re.search(r"\b(alu|aluminium|aluminum|cortizo|sepalumic)\b", folded):
        return "ALU"
    return None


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
            reference = match.group(1)
            if index + 1 < len(lines) and re.fullmatch(r"(?i)\s*(gauche|droit[e]?)\s*", lines[index + 1]):
                reference += " " + lines[index + 1].strip()
            return re.sub(r"\s+", " ", reference).strip()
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
        all_text = "\n".join(text for text, _ in pages if not _ignored_page(text))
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
        default_material = _material(all_text)
        positions, crops, warnings = [], [], []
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
                # Legal clauses on the same page do not belong to a position.
                legal = re.search(r"(?im)^[ \t]*(?:conditions g[eé]n[eé]rales|CGV|total (?:ht|ttc))\b", text[section_start:stop])
                if legal:
                    stop = section_start + legal.start()
                    section = text[section_start:stop].strip()
                suffix = re.match(r"(?i)^(gauche|droit[e]?)[ \t]*(?:\n|$)", section)
                if suffix:
                    position_ref += " " + suffix.group(1)
                    section = section[suffix.end():].strip()
                width, height = _dimensions(section)
                material = _material(section) or default_material
                position_warnings = []
                article = _field(section, r"article|d[eé]signation")
                title = article or (section.splitlines()[0] if section else position_ref)
                accessory = bool(re.search(r"\b(corniere|accessoires?)\b", _fold(title)))
                position_type = "ACCESSORY" if accessory else "FABRICATION"
                if width is None or height is None:
                    position_warnings.append("Dimensions absentes : vérifier s'il s'agit d'un accessoire ; ne pas inventer de mesures.")
                if accessory:
                    position_warnings.append("Accessoire : longueur à préciser par le bureau avant préparation au débit.")
                if not material:
                    position_warnings.append("Matériau non identifié : à renseigner avant validation.")
                if not quantity or not math.isfinite(quantity) or not isinstance(quantity, int):
                    position_warnings.append("Quantité invalide : à corriger avant validation.")
                color = _field(section, r"couleur(?:\s+ex)?|coloris|finition|profil[eé]s")
                if not color:
                    ral = re.search(r"(?i)\bRAL\s*[-:]?\s*\d{4}(?:[ \t]+[\w-]+)?", section)
                    color = ral.group(0) if ral else None
                position = {
                    "reference": position_ref, "description": section[:4000] or position_ref,
                    "position_type": position_type,
                    "quantity": quantity, "width": width, "height": height,
                    "material": material, "color": color,
                    "system_type": _field(section, r"syst[eè]me|gamme"),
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
        for page_index, (text, offsets) in enumerate(pages):
            annex_ref = _annex_reference(text)
            if not annex_ref:
                continue
            key = _fold(annex_ref)
            if key not in seen:
                warnings.append(f"Plan annexe page {page_index + 1} : repère {annex_ref} sans correspondance exacte ; association manuelle nécessaire.")
                continue
            index = seen[key]
            positions[index]["warnings"].append(f"Plan annexe associé au repère exact page {page_index + 1}.")
            # Keep the crop from the actual position page when it already has
            # a diagram. Otherwise use this exact (including handedness) plan,
            # clipped below its repère, never the last page of the document.
            source_page = doc[crops[index]["page"]]
            source_rect = fitz.Rect(crops[index]["rect"])
            drawings = source_page.get_drawings()
            has_drawing = any(_overlap_area(item["rect"], source_rect) > 100 for item in drawings)
            has_image = any(_overlap_area(item["bbox"], source_rect) > 100 for item in source_page.get_image_info())
            if not has_drawing and not has_image:
                page = doc[page_index]
                pos_offset = next((offset for offset, _ in offsets if re.match(r"(?i)\s*Pos\s*\.", text[offset:])), 0)
                top = next((y for offset, y in reversed(offsets) if offset <= pos_offset), 0)
                # Trim commercial/legal footers on the plan as well.
                footer = re.search(r"(?im)^[ \t]*(?:conditions g[eé]n[eé]rales|CGV|total (?:ht|ttc))\b", text)
                bottom = next((y for offset, y in offsets if footer and offset >= footer.start()), page.rect.height)
                crops[index] = {"page": page_index, "rect": [0, max(0, top - 4), page.rect.width, bottom - 2]}
        if not positions:
            warnings.append("Aucune position texte reconnue. PDF scanné ou format non reconnu ; aucun dossier ne sera créé automatiquement.")
        if not reference:
            warnings.append("Référence de commande non identifiée : à renseigner.")
        if not client:
            warnings.append("Client non identifié : à renseigner.")
        return {"reference": reference, "client_name": client, "positions": positions, "warnings": warnings, "_crops": crops}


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


def _signature(value):
    return hmac.new(SECRET_KEY.encode(), b"mmg-workshop-import-v1\0" + _canonical(value), hashlib.sha256).hexdigest()


def create_preview(content: bytes, owner: str) -> dict:
    """Persist a new immutable source/manifest; return only the public preview."""
    parsed = parse_workshop_pdf(content)
    source_id = hashlib.sha256(content).hexdigest()
    root = _storage_root()
    destination = root / source_id
    if destination.exists() or destination.is_symlink():
        return resolve_preview(source_id)["preview"]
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
        with fitz.open(stream=content, filetype="pdf") as doc:
            for index, crop in enumerate(parsed.pop("_crops")):
                page = doc[crop["page"]]
                rect = fitz.Rect(crop["rect"]) & page.rect
                if rect.is_empty:
                    continue
                # Bound render memory even for pathological PDF page sizes.
                scale = min(1.4, 1400 / max(rect.width, rect.height))
                image = page.get_pixmap(matrix=fitz.Matrix(scale, scale), clip=rect, alpha=False).tobytes("png")
                write_asset(f"position-{index}.png", image)
                parsed["positions"][index]["visual_url"] = f"/v2/workshop-imports/{source_id}/visual/{index}"
        parsed["source_id"] = source_id
        manifest = {"version": 1, "source_id": source_id, "owner": owner, "preview": parsed, "assets": assets}
        envelope = {"manifest": manifest, "signature": _signature(manifest)}
        with (folder / "manifest.json").open("xb") as stream:
            os.chmod(folder / "manifest.json", 0o600)
            stream.write(_canonical(envelope))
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
        if manifest["assets"].get("source.pdf") != source_id:
            raise ValueError("source hash")
        paths = {}
        for name, digest in manifest["assets"].items():
            if name != "source.pdf" and not re.fullmatch(r"position-\d+\.png", name):
                raise ValueError("asset")
            path = folder / name
            if path.is_symlink() or path.resolve().parent != folder:
                raise ValueError("path")
            if hashlib.sha256(path.read_bytes()).hexdigest() != digest:
                raise ValueError("digest")
            paths[name] = str(path)
        return {"source_id": source_id, "owner": manifest["owner"], "preview": manifest["preview"],
                "source_path": paths["source.pdf"],
                "visual_paths": {int(name[9:-4]): path for name, path in paths.items() if name.endswith(".png")}}
    except (OSError, ValueError, KeyError, TypeError) as exc:
        raise HTTPException(409, "Source d'import altérée ou incomplète ; réimporter le PDF.") from exc
