"""A small report document model, written as Word (.docx, python-docx) or PDF (a plain PDF writer, no extra library).

Blocks: ("title", text), ("h", text), ("p", text), ("note", text), ("kv", [(key, value), …]),
("table", [headers], [[cells], …]). Used for the System Engineering baseline report and the milestones report.
The PDF uses the standard Helvetica fonts (WinAnsi), A4, with wrapped text, tables, page numbers and a footer line.
"""
from __future__ import annotations

import io
import zlib
from datetime import datetime, timezone

Block = tuple

# ----------------------------------------------------------------------------- Word
def to_docx(blocks: list[Block], footer: str = "") -> bytes:
    from docx import Document
    from docx.shared import Pt, RGBColor

    doc = Document()
    st = doc.styles["Normal"]
    st.font.name = "Calibri"
    st.font.size = Pt(10)
    for b in blocks:
        kind = b[0]
        if kind == "title":
            doc.add_heading(b[1], level=0)
        elif kind == "h":
            doc.add_heading(b[1], level=1)
        elif kind == "p":
            doc.add_paragraph(b[1])
        elif kind == "note":
            run = doc.add_paragraph().add_run(b[1])
            run.italic = True
            run.font.color.rgb = RGBColor(0x55, 0x5F, 0x6D)
        elif kind == "kv":
            t = doc.add_table(rows=0, cols=2)
            t.style = "Table Grid"
            for k, v in b[1]:
                row = t.add_row().cells
                row[0].text, row[1].text = str(k), str(v)
                for r in row[0].paragraphs[0].runs:
                    r.bold = True
            doc.add_paragraph()
        elif kind == "table":
            headers, rows = b[1], b[2]
            t = doc.add_table(rows=1, cols=len(headers))
            t.style = "Table Grid"
            for i, h in enumerate(headers):
                t.rows[0].cells[i].text = str(h)
                for r in t.rows[0].cells[i].paragraphs[0].runs:
                    r.bold = True
            for row in rows:
                cells = t.add_row().cells
                for i, v in enumerate(row):
                    cells[i].text = str(v)
            doc.add_paragraph()
    if footer:
        doc.sections[0].footer.paragraphs[0].text = footer
    out = io.BytesIO()
    doc.save(out)
    return out.getvalue()


# ----------------------------------------------------------------------------- PDF
_PAGE_W, _PAGE_H, _MARGIN = 595.28, 841.89, 50.0
# Helvetica advance widths (per 1000 units) for the printable ASCII range; others count as 556
_W = [278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556,
      556, 556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833,
      722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556,
      556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334,
      260, 334, 584]
_REPLACE = {"→": "->", "←": "<-", "↔": "<->", "–": "-", "—": "-", "‘": "'", "’": "'", "“": '"', "”": '"', "…": "...",
            "✓": "OK", "✗": "x", "≤": "<=", "≥": ">=", "µ": "u", "Ω": "Ohm", "•": "-", "·": "\xb7"}


def _latin(text: str) -> str:
    s = "".join(_REPLACE.get(c, c) for c in str(text))
    return s.encode("cp1252", "replace").decode("cp1252")


def _width(text: str, size: float, bold: bool = False) -> float:
    w = sum(_W[ord(c) - 32] if 32 <= ord(c) < 127 else 556 for c in text)
    return w * size / 1000 * (1.05 if bold else 1.0)


def _wrap(text: str, size: float, width: float, bold: bool = False) -> list[str]:
    lines: list[str] = []
    for para in _latin(text).split("\n"):
        line = ""
        for word in para.split(" "):
            cand = f"{line} {word}" if line else word
            if _width(cand, size, bold) <= width:
                line = cand
                continue
            if line:
                lines.append(line)
            while _width(word, size, bold) > width and len(word) > 1:   # a word longer than the line: break it
                cut = len(word)
                while cut > 1 and _width(word[:cut], size, bold) > width:
                    cut -= 1
                lines.append(word[:cut])
                word = word[cut:]
            line = word
        lines.append(line)
    return lines


def _esc(s: str) -> str:
    return s.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")


class _Pdf:
    def __init__(self, footer: str):
        self.pages: list[list[str]] = []
        self.footer = footer
        self._new()

    def _new(self) -> None:
        self.ops: list[str] = []
        self.pages.append(self.ops)
        self.y = _PAGE_H - _MARGIN

    def need(self, h: float) -> None:
        if self.y - h < _MARGIN + 20:
            self._new()

    def text(self, x: float, y: float, s: str, size: float, bold: bool = False, grey: bool = False) -> None:
        col = "0.33 0.37 0.43 rg " if grey else "0 0 0 rg "
        self.ops.append(f"BT {col}/{'F2' if bold else 'F1'} {size:.1f} Tf {x:.2f} {y:.2f} Td ({_esc(s)}) Tj ET")

    def line(self, x1: float, y1: float, x2: float, y2: float) -> None:
        self.ops.append(f"0.75 0.78 0.82 RG 0.5 w {x1:.2f} {y1:.2f} m {x2:.2f} {y2:.2f} l S")

    def para(self, s: str, size: float = 10, bold: bool = False, grey: bool = False, gap: float = 4) -> None:
        width = _PAGE_W - 2 * _MARGIN
        for ln in _wrap(s, size, width, bold):
            self.need(size * 1.35)
            self.y -= size * 1.35
            self.text(_MARGIN, self.y, ln, size, bold, grey)
        self.y -= gap

    def table(self, headers: list[str], rows: list[list], widths: list[float] | None = None) -> None:
        total = _PAGE_W - 2 * _MARGIN
        n = len(headers)
        if not widths:
            # share the width by the longest text of each column (bounded)
            # every column gets at least its longest word (no word broken unless it is longer than 140 pt, e.g. a hash),
            # the rest of the width goes by the longest text of each column
            def words(i):
                cells = [str(headers[i])] + [str(r[i]) if i < len(r) else "" for r in rows]
                return [w for c in cells for w in _latin(c).split()] or [""]
            floor = [min(max(_width(w, 8.5, True) for w in words(i)) + 8, 140) for i in range(n)]
            longest = [max([_width(_latin(str(h)), 8.5, True)] + [_width(_latin(str(r[i])), 8.5) for r in rows]) + 8 for i, h in enumerate(headers)]
            longest = [min(max(x, f), 260) for x, f in zip(longest, floor)]
            if sum(floor) >= total:
                widths = [total * f / sum(floor) for f in floor]
            else:
                extra = [x - f for x, f in zip(longest, floor)]
                spare = total - sum(floor)
                widths = [f + (spare * e / sum(extra) if sum(extra) else spare / n) for f, e in zip(floor, extra)]
        size, pad = 8.5, 3

        def draw(cells: list, bold: bool) -> None:
            wrapped = [_wrap(str(c), size, widths[i] - 2 * pad, bold) for i, c in enumerate(cells)]
            h = max(len(w) for w in wrapped) * size * 1.3 + 2 * pad
            if self.y - h < _MARGIN + 20:
                self._new()
                if not bold:
                    draw(headers, True)
            top = self.y
            x = _MARGIN
            for i, lines in enumerate(wrapped):
                yy = top - pad
                for ln in lines:
                    yy -= size * 1.3
                    self.text(x + pad, yy + 2, ln, size, bold)
                x += widths[i]
            self.y = top - h
            self.line(_MARGIN, self.y, _MARGIN + total, self.y)

        self.line(_MARGIN, self.y, _MARGIN + total, self.y)
        draw(headers, True)
        for r in rows:
            draw([r[i] if i < len(r) else "" for i in range(n)], False)
        self.y -= 8

    def build(self) -> bytes:
        objs: list[bytes] = []

        def add(b: bytes) -> int:
            objs.append(b)
            return len(objs)

        f1 = add(b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>")
        f2 = add(b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>")
        pages_id = len(objs) + 1 + 2 * len(self.pages)    # placeholder number, fixed below
        page_ids = []
        total = len(self.pages)
        for i, ops in enumerate(self.pages, 1):
            foot = []
            if self.footer:
                foot.append(f"BT 0.33 0.37 0.43 rg /F1 7.5 Tf {_MARGIN:.2f} 28 Td ({_esc(_latin(self.footer))}) Tj ET")
            foot.append(f"BT 0.33 0.37 0.43 rg /F1 7.5 Tf {_PAGE_W - _MARGIN - 50:.2f} 28 Td (Page {i} of {total}) Tj ET")
            stream = zlib.compress("\n".join(ops + foot).encode("cp1252", "replace"))
            content = add(b"<< /Length %d /Filter /FlateDecode >>\nstream\n" % len(stream) + stream + b"\nendstream")
            page_ids.append(add(b"<< /Type /Page /Parent %d 0 R /MediaBox [0 0 595.28 841.89] /Contents %d 0 R "
                                b"/Resources << /Font << /F1 %d 0 R /F2 %d 0 R >> >> >>" % (pages_id, content, f1, f2)))
        kids = " ".join(f"{p} 0 R" for p in page_ids).encode()
        real_pages = add(b"<< /Type /Pages /Kids [" + kids + b"] /Count %d >>" % len(page_ids))
        assert real_pages == pages_id
        info = add(b"<< /Producer (KARNEX AI Studio) /CreationDate (D:" + datetime.now(timezone.utc).strftime("%Y%m%d%H%M%SZ").encode() + b") >>")
        catalog = add(b"<< /Type /Catalog /Pages %d 0 R >>" % real_pages)
        out = io.BytesIO()
        out.write(b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n")
        offsets = []
        for i, body in enumerate(objs, 1):
            offsets.append(out.tell())
            out.write(b"%d 0 obj\n" % i + body + b"\nendobj\n")
        xref = out.tell()
        out.write(b"xref\n0 %d\n0000000000 65535 f \n" % (len(objs) + 1))
        for o in offsets:
            out.write(b"%010d 00000 n \n" % o)
        out.write(b"trailer\n<< /Size %d /Root %d 0 R /Info %d 0 R >>\nstartxref\n%d\n%%%%EOF\n" % (len(objs) + 1, catalog, info, xref))
        return out.getvalue()


def to_pdf(blocks: list[Block], footer: str = "") -> bytes:
    pdf = _Pdf(footer)
    for b in blocks:
        kind = b[0]
        if kind == "title":
            pdf.para(b[1], 17, bold=True, gap=8)
        elif kind == "h":
            pdf.y -= 6
            pdf.para(b[1], 12.5, bold=True, gap=4)
        elif kind == "p":
            pdf.para(b[1], 10)
        elif kind == "note":
            pdf.para(b[1], 9, grey=True)
        elif kind == "kv":
            pdf.table(["Item", "Value"], [[k, v] for k, v in b[1]], widths=[150, _PAGE_W - 2 * _MARGIN - 150])
        elif kind == "table":
            pdf.table(list(b[1]), [list(r) for r in b[2]])
    return pdf.build()


def render(blocks: list[Block], fmt: str, footer: str = "") -> tuple[bytes, str]:
    """(file bytes, media type) for fmt 'pdf' or 'docx'."""
    if fmt == "docx":
        return to_docx(blocks, footer), "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    if fmt == "pdf":
        return to_pdf(blocks, footer), "application/pdf"
    raise ValueError("The format is pdf or docx.")
