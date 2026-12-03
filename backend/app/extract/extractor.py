"""Text/table extraction dispatch.

Each extractor returns a list of (content, SourceRef, kind). Heavy parsers
(openpyxl, pypdf, python-docx) are imported lazily so the app runs and tests
pass even when they are not installed — an unreadable file is reported, never
silently discarded (Phase 3 rule).
"""
from __future__ import annotations

import csv
import io
import json
from dataclasses import dataclass
from pathlib import Path

from app.models.document import SourceRef


@dataclass
class RawUnit:
    content: str
    sourceRef: SourceRef
    kind: str


class UnreadableContent(Exception):
    """Raised when a file cannot be parsed with available tools."""


def extract(path: Path, filename: str) -> list[RawUnit]:
    ext = Path(filename).suffix.lower().lstrip(".")
    if ext in ("txt", "md", "markdown"):
        return _extract_text(path)
    if ext == "csv":
        return _extract_csv(path)
    if ext == "json":
        return _extract_json(path)
    if ext in ("yaml", "yml"):
        return _extract_yaml(path)
    if ext in ("xlsx", "xlsm", "xls"):
        return _extract_xlsx(path)
    if ext == "pdf":
        return _extract_pdf(path)
    if ext == "docx":
        return _extract_docx(path)
    if ext == "dbc":
        return _extract_dbc(path)
    if ext == "ldf":
        return _extract_ldf(path)
    if ext in ("xml", "arxml", "odx", "pdx", "fibex", "odx-d", "odx-c"):
        return _extract_xml_nodes(path)
    if ext in ("c", "h", "cpp", "cc", "hpp"):
        return _extract_source(path)
    if ext in ("png", "jpg", "jpeg", "bmp", "tif", "tiff"):
        return _extract_image_ocr(path)
    raise UnreadableContent(f"Unsupported file type: .{ext}")


def extract_manual(text: str) -> list[RawUnit]:
    """Manual entry: split into paragraphs, keep paragraph refs."""
    units: list[RawUnit] = []
    for i, para in enumerate(_split_paragraphs(text), start=1):
        units.append(RawUnit(para, SourceRef(paragraph=i), "paragraph"))
    return units or [RawUnit(text.strip(), SourceRef(paragraph=1), "paragraph")]


# ---------- concrete extractors ----------

def _split_paragraphs(text: str) -> list[str]:
    return [p.strip() for p in text.replace("\r\n", "\n").split("\n\n") if p.strip()]


def _extract_text(path: Path, kind: str = "paragraph") -> list[RawUnit]:
    text = path.read_text(encoding="utf-8", errors="replace")
    units: list[RawUnit] = []
    for i, para in enumerate(_split_paragraphs(text), start=1):
        units.append(RawUnit(para, SourceRef(paragraph=i), kind))
    if not units:
        raise UnreadableContent("File contained no readable text.")
    return units


def _extract_csv(path: Path) -> list[RawUnit]:
    units: list[RawUnit] = []
    with path.open("r", encoding="utf-8", errors="replace", newline="") as f:
        for r, row in enumerate(csv.reader(f), start=1):
            cell_text = " | ".join(c.strip() for c in row if c.strip())
            if cell_text:
                units.append(RawUnit(cell_text, SourceRef(row=r), "row"))
    if not units:
        raise UnreadableContent("CSV contained no rows.")
    return units


def _extract_json(path: Path) -> list[RawUnit]:
    try:
        data = json.loads(path.read_text(encoding="utf-8", errors="replace"))
    except json.JSONDecodeError as e:
        raise UnreadableContent(f"Invalid JSON: {e}") from e
    return [RawUnit(json.dumps(data, indent=2), SourceRef(), "text")]


def _extract_xlsx(path: Path) -> list[RawUnit]:
    try:
        import openpyxl  # type: ignore
    except ImportError as e:  # pragma: no cover - env dependent
        raise UnreadableContent(
            "openpyxl not installed; cannot read Excel."
        ) from e
    wb = openpyxl.load_workbook(path, data_only=True, read_only=True)
    units: list[RawUnit] = []
    try:
        for ws in wb.worksheets:
            for r, row in enumerate(ws.iter_rows(values_only=True), start=1):
                cells = [str(c).strip() for c in row if c is not None and str(c).strip()]
                if cells:
                    units.append(
                        RawUnit(" | ".join(cells), SourceRef(sheet=ws.title, row=r), "row")
                    )
    finally:
        # a read-only workbook keeps the file open; on Windows an open file
        # cannot be deleted or replaced, so let go of it here
        wb.close()
    if not units:
        raise UnreadableContent("Workbook contained no data.")
    return units


def _extract_pdf(path: Path) -> list[RawUnit]:
    try:
        from pypdf import PdfReader  # type: ignore
    except ImportError as e:  # pragma: no cover - env dependent
        raise UnreadableContent("pypdf not installed; cannot read PDF.") from e
    reader = PdfReader(str(path))
    units: list[RawUnit] = []
    for p, page in enumerate(reader.pages, start=1):
        text = (page.extract_text() or "").strip()
        for para in _split_paragraphs(text):
            units.append(RawUnit(para, SourceRef(page=p), "paragraph"))
    if not units:
        raise UnreadableContent(
            "No extractable text (scanned PDF may need OCR)."
        )
    return units


def _extract_docx(path: Path) -> list[RawUnit]:
    try:
        import docx  # type: ignore  (python-docx)
    except ImportError as e:  # pragma: no cover - env dependent
        raise UnreadableContent(
            "python-docx not installed; cannot read DOCX."
        ) from e
    document = docx.Document(str(path))
    units: list[RawUnit] = []
    for i, para in enumerate(document.paragraphs, start=1):
        t = para.text.strip()
        if t:
            units.append(RawUnit(t, SourceRef(paragraph=i), "paragraph"))
    if not units:
        raise UnreadableContent("DOCX contained no readable paragraphs.")
    return units


def _read_bytes(data: bytes) -> str:
    return io.BytesIO(data).read().decode("utf-8", errors="replace")


def _extract_yaml(path: Path) -> list[RawUnit]:
    text = path.read_text(encoding="utf-8", errors="replace")
    try:
        import yaml  # optional

        data = yaml.safe_load(text)
        return [RawUnit(str(data), SourceRef(), "text")]
    except ImportError:
        # fall back to line-based extraction
        return _extract_text(path)
    except Exception as e:
        raise UnreadableContent(f"Invalid YAML: {e}") from e


def _extract_dbc(path: Path) -> list[RawUnit]:
    """CAN database: pull message (BO_) and signal (SG_) definitions."""
    units: list[RawUnit] = []
    for i, line in enumerate(path.read_text(encoding="utf-8", errors="replace").splitlines(), 1):
        s = line.strip()
        if s.startswith("BO_ "):
            units.append(RawUnit(f"CAN message: {s[4:]}", SourceRef(row=i), "row"))
        elif s.startswith("SG_ "):
            units.append(RawUnit(f"CAN signal: {s[4:]}", SourceRef(row=i), "row"))
    if not units:
        raise UnreadableContent("No CAN messages/signals found in DBC.")
    return units


def _extract_ldf(path: Path) -> list[RawUnit]:
    """LIN description: pull Signals / Frames / Schedule entries heuristically."""
    text = path.read_text(encoding="utf-8", errors="replace")
    units: list[RawUnit] = []
    section = None
    for i, line in enumerate(text.splitlines(), 1):
        s = line.strip()
        low = s.lower()
        if low.startswith("signals"):
            section = "signal"
        elif low.startswith("frames"):
            section = "frame"
        elif low.startswith("schedule_tables"):
            section = "schedule"
        elif s and section and (":" in s or "{" in s) and not s.startswith("}"):
            name = s.split(":")[0].split("{")[0].strip()
            if name:
                units.append(RawUnit(f"LIN {section}: {name}", SourceRef(row=i), "row"))
    if not units:
        return _extract_text(path)
    return units


def _extract_xml_nodes(path: Path) -> list[RawUnit]:
    """Generic XML/ARXML/ODX/FIBEX: emit non-empty text nodes with a tag hint."""
    import xml.etree.ElementTree as ET

    try:
        tree = ET.parse(path)
    except ET.ParseError as e:
        raise UnreadableContent(f"Malformed XML: {e}") from e
    units: list[RawUnit] = []
    for el in tree.iter():
        text = (el.text or "").strip()
        if text:
            tag = el.tag.split("}")[-1]
            units.append(RawUnit(f"{tag}: {text}", SourceRef(), "text"))
    if not units:
        raise UnreadableContent("XML contained no text nodes.")
    return units


def _extract_source(path: Path) -> list[RawUnit]:
    """Existing source code: capture comments and function-like signatures."""
    import re

    text = path.read_text(encoding="utf-8", errors="replace")
    units: list[RawUnit] = []
    for m in re.finditer(r"/\*(.*?)\*/", text, re.DOTALL):
        c = " ".join(m.group(1).split())
        if len(c) > 3:
            units.append(RawUnit(f"comment: {c}", SourceRef(), "text"))
    for i, line in enumerate(text.splitlines(), 1):
        s = line.strip()
        if s.startswith("//") and len(s) > 3:
            units.append(RawUnit(f"comment: {s[2:].strip()}", SourceRef(row=i), "text"))
        elif re.match(r"^[A-Za-z_][\w\s\*]+\s+[A-Za-z_]\w*\s*\([^;]*\)\s*\{?$", s):
            units.append(RawUnit(f"function: {s.rstrip('{').strip()}", SourceRef(row=i), "text"))
    if not units:
        raise UnreadableContent("No comments or functions found in source.")
    return units


def _extract_image_ocr(path: Path) -> list[RawUnit]:
    """OCR on images. Requires pytesseract + Pillow + a tesseract binary."""
    try:
        import pytesseract  # optional
        from PIL import Image  # optional
    except ImportError as e:
        raise UnreadableContent(
            "OCR unavailable (install pytesseract + Pillow + tesseract)."
        ) from e
    try:
        text = pytesseract.image_to_string(Image.open(path))
    except Exception as e:  # pragma: no cover - env dependent
        raise UnreadableContent(f"OCR failed: {e}") from e
    paras = _split_paragraphs(text)
    if not paras:
        raise UnreadableContent("OCR produced no text.")
    return [RawUnit(p, SourceRef(), "paragraph") for p in paras]
