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


class NoTextContent(UnreadableContent):
    """The file was opened, but it is a kind that holds no text to read (a program, a video):
    it is skipped, which is not an error."""


# kinds of file that hold no requirement text, by extension
_NO_TEXT = {
    **dict.fromkeys(("o", "obj", "elf", "axf", "out", "a", "lib", "so", "dll", "exe", "sys", "pyc", "class", "jar", "bin"),
                    "a compiled program or library"),
    **dict.fromkeys(("hex", "s19", "s28", "s37", "srec", "mot", "ihex"), "a firmware image"),
    **dict.fromkeys(("mp4", "mov", "avi", "mkv", "wmv", "webm", "mp3", "wav", "m4a", "flac", "ogg"), "a video or sound file"),
    **dict.fromkeys(("ttf", "otf", "woff", "woff2", "ico", "db", "sqlite", "pdb", "ilk", "idb", "pch", "gch", "dep"),
                    "a binary tool file"),
}
_OFFICE_ZIP = ("pptx", "pptm", "potx", "ppsx", "docm", "dotx", "odt", "ods", "odp", "vsdx")
_OLE = ("doc", "dot", "xls", "xlt", "ppt", "pps", "pot", "msg", "vsd", "mpp")


def unwrap(data: bytes, limit: int = 200_000_000) -> bytes:
    """The content of a gzip-compressed file (K-Stack saves .kdbc this way); other data as it is."""
    if data[:2] != b"\x1f\x8b":
        return data
    import gzip
    import io

    try:
        with gzip.GzipFile(fileobj=io.BytesIO(data)) as g:
            out = g.read(limit + 1)
        return out if len(out) <= limit else data
    except (OSError, EOFError):
        return data


def extract(path: Path, filename: str) -> list[RawUnit]:
    ext = Path(filename).suffix.lower().lstrip(".")
    raw = path.read_bytes()[:2]
    if raw == b"\x1f\x8b" and ext not in ("gz", "tgz"):
        # compressed under its own name: read what is inside, by the same name
        inner = unwrap(path.read_bytes())
        if inner[:2] != b"\x1f\x8b":
            unpacked = path.with_name(path.stem + "_unpacked" + path.suffix)
            unpacked.write_bytes(inner)
            path = unpacked
    if ext in ("txt", "md", "markdown"):
        return _extract_text(path)
    if ext == "csv":
        return _extract_csv(path)
    if ext == "json":
        return _extract_json(path)
    if ext in ("yaml", "yml"):
        return _extract_yaml(path)
    if ext in ("xlsx", "xlsm"):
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
    if ext in ("cdd", "kdd", "kdbc", "kldf"):
        return _extract_sniffed(path, ext)
    if ext in ("c", "h", "cpp", "cc", "hpp"):
        return _extract_source(path)
    if ext in ("png", "jpg", "jpeg", "bmp", "tif", "tiff"):
        return _extract_image_ocr(path)
    return _extract_any(path, ext)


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
        raise NoTextContent("The file is empty.")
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
    from docx.table import Table
    from docx.text.paragraph import Paragraph

    document = docx.Document(str(path))
    units: list[RawUnit] = []
    # paragraphs AND tables, in the order of the document: specifications keep their signals,
    # requirements and DTCs in tables, so a reader of paragraphs alone misses most of the content
    i = 0
    for el in document.element.body.iterchildren():
        tag = el.tag.rsplit("}", 1)[-1]
        if tag == "p":
            i += 1
            t = Paragraph(el, document).text.strip()
            if t:
                units.append(RawUnit(t, SourceRef(paragraph=i), "paragraph"))
        elif tag == "tbl":
            for row in Table(el, document).rows:
                cells: list[str] = []
                for c in row.cells:
                    v = " ".join(c.text.split())
                    if v and (not cells or cells[-1] != v):      # a merged cell is returned once per column
                        cells.append(v)
                if cells:
                    i += 1
                    units.append(RawUnit(" | ".join(cells), SourceRef(paragraph=i), "paragraph"))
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


def _extract_sniffed(path: Path, ext: str) -> list[RawUnit]:
    """Diagnostic and network files whose layout depends on the tool that wrote them
    (Vector .cdd is XML; K-Stack's .kdd / .kdbc may be XML, JSON or text):
    read them by what they hold, not by their extension."""
    raw = path.read_bytes()
    head = raw[:4096].lstrip(b"\xef\xbb\xbf \t\r\n")
    if head.startswith(b"<"):
        return _extract_xml_nodes(path)
    if head[:1] in (b"{", b"["):
        try:
            return _extract_json(path)
        except UnreadableContent:
            pass
    if ext in ("kdbc",) and b"BO_ " in raw:
        return _extract_dbc(path)
    if ext in ("kldf",) and b"Signals" in raw:
        return _extract_ldf(path)
    if _looks_like_text(raw):
        return _extract_any(path, "txt")
    raise NoTextContent(
        f"The .{ext} file is in a binary format that holds no readable text. Export it from the tool that made it "
        "as XML, CDD or ODX, or skip it.")


# attributes that only identify an element inside the file
_XML_IDS = {"id", "oid", "uuid", "guid", "ref", "idref", "dest", "xmlns", "lang", "dtdvers", "saveno", "mid"}


def _extract_xml_nodes(path: Path) -> list[RawUnit]:
    """Generic XML/ARXML/ODX/FIBEX/CANdela: the text of each element and the values held in
    its attributes (many tools, K-Stack's .kdd among them, keep their data in attributes)."""
    import xml.etree.ElementTree as ET

    try:
        tree = ET.parse(path)
    except ET.ParseError as e:
        # not well-formed: still read what is between the tags
        return _extract_markup_text(path, f"The XML is not well-formed ({e}).")
    units: list[RawUnit] = []
    for el in tree.iter():
        if len(units) >= 20000:
            break
        tag = str(el.tag).split("}")[-1]
        text = (el.text or "").strip()
        attrs = [f"{k.split('}')[-1]}={v.strip()}" for k, v in el.attrib.items()
                 if v and v.strip() and k.split("}")[-1].lower() not in _XML_IDS and len(v) < 300]
        if text or attrs:
            units.append(RawUnit(f"{tag}: " + " ".join(x for x in (text, " ".join(attrs)) if x), SourceRef(), "text"))
    if not units:
        raise NoTextContent("The XML holds no text and no values.")
    return units


def _extract_markup_text(path: Path, why: str = "") -> list[RawUnit]:
    """HTML, or XML that cannot be parsed: the text between the tags."""
    import html
    import re

    raw = _decode(path.read_bytes())
    raw = re.sub(r"(?is)<(script|style)\b.*?</\1>", " ", raw)
    text = html.unescape(re.sub(r"(?s)<[^>]+>", "\n", raw))
    lines = [" ".join(x.split()) for x in text.splitlines()]
    units = [RawUnit(x, SourceRef(row=i), "text") for i, x in enumerate(lines, 1) if len(x) > 1]
    if not units:
        raise NoTextContent(why or "The page holds no text.")
    return units


def _decode(raw: bytes) -> str:
    if raw.startswith((b"\xff\xfe", b"\xfe\xff")):
        return raw.decode("utf-16", errors="replace")
    try:
        return raw.decode("utf-8-sig")
    except UnicodeDecodeError:
        return raw.decode("cp1252", errors="replace")


def _looks_like_text(raw: bytes) -> bool:
    sample = raw[:8192]
    if not sample:
        return False
    if sample.startswith((b"\xff\xfe", b"\xfe\xff")):
        return True
    if b"\x00" in sample:
        return False
    try:
        sample.decode("utf-8")
        return True
    except UnicodeDecodeError as e:
        if e.start > len(sample) - 4:          # cut in the middle of a character
            return True
    return sum(32 <= c < 127 or c in (9, 10, 13) or c >= 160 for c in sample) / len(sample) > 0.9


def _strings(raw: bytes, min_len: int = 5) -> list[str]:
    """Readable text runs inside a binary file (both 8-bit and UTF-16 text, as old Office files keep it)."""
    import re

    found: list[str] = []
    for m in re.finditer(rb"(?:[\x20-\x7e]\x00){%d,}" % min_len, raw):
        found.append(m.group().decode("utf-16-le", errors="ignore"))
    for m in re.finditer(rb"[\x20-\x7e\t]{%d,}" % (min_len + 1), raw):
        found.append(m.group().decode("latin-1"))
    keep, seen = [], set()
    for s in found:
        s = " ".join(s.split())
        letters = sum(ch.isalpha() for ch in s)
        if len(s) >= min_len and letters >= 3 and letters / len(s) > 0.45 and s not in seen:
            seen.add(s)
            keep.append(s)
    return keep


def _extract_office_zip(path: Path, ext: str) -> list[RawUnit]:
    """PowerPoint, OpenDocument and Visio files are ZIP packages of XML: read the text of their parts."""
    import re
    import zipfile

    try:
        z = zipfile.ZipFile(path)
    except zipfile.BadZipFile as e:
        raise UnreadableContent(f"The .{ext} file is damaged or not an Office file.") from e
    def order(n: str):
        m = re.search(r"(\d+)\.xml$", n)
        return (0 if "slides/slide" in n or n == "content.xml" or "/pages/page" in n else 1, n.rsplit("/", 1)[0], int(m.group(1)) if m else 0)
    names = sorted((n for n in z.namelist() if n.endswith(".xml") and not re.search(r"(rels|theme|_rels|settings|styles|fontTable|webSettings|\[Content_Types\])", n)), key=order)
    units: list[RawUnit] = []
    for n in names[:400]:
        xml = z.read(n).decode("utf-8", errors="replace")
        runs = re.findall(r"<(?:a:t|w:t|text:p|text:span|text:h|t)(?:\s[^>]*)?>([^<]+)<", xml)
        text = " ".join(x.strip() for x in runs if x.strip())
        if text:
            m = re.search(r"slide(\d+)\.xml$", n)
            units.append(RawUnit(text, SourceRef(paragraph=int(m.group(1))) if m else SourceRef(), "paragraph"))
    if not units:
        raise NoTextContent(f"The .{ext} file holds no text (only pictures or shapes).")
    return units


def _extract_rtf(path: Path) -> list[RawUnit]:
    import re

    raw = _decode(path.read_bytes())
    raw = re.sub(r"\\'([0-9a-f]{2})", lambda m: bytes([int(m.group(1), 16)]).decode("cp1252", errors="replace"), raw)
    raw = re.sub(r"\\par[d]?\b", "\n", raw)
    raw = re.sub(r"\{\\\*[^{}]*\}|\\[a-z]+-?\d* ?|[{}]", "", raw)
    units = [RawUnit(x.strip(), SourceRef(row=i), "text") for i, x in enumerate(raw.splitlines(), 1) if len(x.strip()) > 1]
    if not units:
        raise NoTextContent("The RTF file holds no text.")
    return units


def _extract_any(path: Path, ext: str) -> list[RawUnit]:
    """Any other file: read by what it holds. Text of any kind (build files, scripts, logs, A2L, map
    files) is read as text; XML and JSON by their structure; old binary Office files by the text
    runs inside them. Programs, videos and firmware images are skipped: they hold no requirements."""
    if ext in _NO_TEXT:
        raise NoTextContent(f"Skipped: .{ext} is {_NO_TEXT[ext]}, which holds no requirement text.")
    if ext in ("7z", "rar", "cab", "iso"):
        raise UnreadableContent(f"A .{ext} archive cannot be opened here. Unpack it, or save it as a ZIP package.")
    if ext in _OFFICE_ZIP:
        return _extract_office_zip(path, ext)
    if ext in ("htm", "html", "xhtml", "mhtml"):
        return _extract_markup_text(path)
    if ext == "rtf":
        return _extract_rtf(path)
    raw = path.read_bytes()
    if not raw.strip():
        raise NoTextContent("The file is empty.")
    if _looks_like_text(raw):
        head = _decode(raw[:4096]).lstrip()
        if head.startswith("<"):
            return _extract_xml_nodes(path) if not head.lower().startswith(("<!doctype html", "<html")) else _extract_markup_text(path)
        if head[:1] in ("{", "["):
            try:
                return _extract_json(path)
            except UnreadableContent:
                pass
        text = _decode(raw)
        units = [RawUnit(p, SourceRef(paragraph=i), "paragraph") for i, p in enumerate(_split_paragraphs(text), 1)]
        if units:
            return units
        raise NoTextContent("The file holds no text.")
    if raw[:2] == b"PK":                         # an Office-style ZIP package under another name
        try:
            return _extract_office_zip(path, ext or "zip")
        except UnreadableContent:
            pass
    found = _strings(raw)
    words = sum(len(s) for s in found)
    if ext in _OLE or raw[:8] == b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1":
        if words >= 40:
            return [RawUnit(s, SourceRef(paragraph=i), "paragraph") for i, s in enumerate(found, 1)]
        raise NoTextContent(f"The old-format .{ext} file holds no readable text. Save it as the new format (.docx, .xlsx, .pptx).")
    # an unknown binary: use its text only when it clearly holds some
    if words >= 200 and words / len(raw) > 0.08:
        return [RawUnit(s, SourceRef(paragraph=i), "paragraph") for i, s in enumerate(found, 1)]
    raise NoTextContent(f"Skipped: the .{ext or 'unnamed'} file is binary data with no readable text." if ext
                        else "Skipped: binary data with no readable text.")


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
        return _extract_text(path, "text")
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
