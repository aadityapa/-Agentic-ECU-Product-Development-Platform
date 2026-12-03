"""Release-1 gap-closure — additional import format extractors."""
from __future__ import annotations

import pytest

from app.extract import extractor
from app.extract.extractor import UnreadableContent


def _write(tmp_path, name, content):
    p = tmp_path / name
    p.write_text(content, encoding="utf-8")
    return p


def test_dbc_extracts_messages_and_signals(tmp_path):
    dbc = _write(tmp_path, "net.dbc",
                 'BO_ 100 EngineData: 8 ECU\n SG_ Speed : 0|16@1+ (0.1,0) [0|400] "km/h" IPC\n')
    units = extractor.extract(dbc, "net.dbc")
    joined = " ".join(u.content for u in units)
    assert "CAN message" in joined
    assert "CAN signal" in joined


def test_ldf_extracts_entries(tmp_path):
    ldf = _write(tmp_path, "net.ldf",
                 "Signals {\n  MotorSpeed: 8, 0, Master, Slave1;\n}\nFrames {\n  Frame1: 0x10, Master, 8;\n}\n")
    units = extractor.extract(ldf, "net.ldf")
    assert any("LIN" in u.content for u in units)


def test_xml_nodes_extracted(tmp_path):
    xml = _write(tmp_path, "d.odx",
                 "<ODX><DIAG><SHORT-NAME>ReadDTC</SHORT-NAME></DIAG></ODX>")
    units = extractor.extract(xml, "d.odx")
    assert any("ReadDTC" in u.content for u in units)


def test_source_code_comments_and_functions(tmp_path):
    src = _write(tmp_path, "a.c",
                 "/* Speed handler requirement */\nint compute_speed(int raw)\n{\n  return raw;\n}\n")
    units = extractor.extract(src, "a.c")
    joined = " ".join(u.content for u in units)
    assert "comment" in joined
    assert "function" in joined


def test_malformed_xml_reported(tmp_path):
    bad = _write(tmp_path, "b.arxml", "<AUTOSAR><UNCLOSED>")
    with pytest.raises(UnreadableContent):
        extractor.extract(bad, "b.arxml")


def test_image_ocr_graceful_without_tesseract(tmp_path):
    img = tmp_path / "scan.png"
    img.write_bytes(b"\x89PNG\r\n\x1a\n")  # not a real image
    # Either OCR libs are absent (UnreadableContent) or it fails to parse — both raise.
    with pytest.raises(UnreadableContent):
        extractor.extract(img, "scan.png")
