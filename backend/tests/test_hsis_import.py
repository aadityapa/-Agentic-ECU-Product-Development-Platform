from __future__ import annotations

import io

import pytest
from fastapi.testclient import TestClient

from app.services import hsis_import as hi

docx = pytest.importorskip("docx")


def _doc(connectors: dict[str, list[tuple[str, str]]], mcu_rows=(), title="‘TRAILER EBS’", heading=None) -> bytes:
    d = docx.Document()
    d.add_paragraph(title)
    d.add_paragraph("Hardware Software Interface Specification")
    hist = d.add_table(rows=2, cols=3)                       # a table that is not a pinout
    for i, t in enumerate(("Version No.", "Release Date", "Description")):
        hist.rows[0].cells[i].text = t
    d.add_paragraph("Connector Details:")
    if heading:
        d.add_paragraph(heading)
    for cid, pins in connectors.items():
        if not heading:
            d.add_paragraph(f"Connector Number: {cid}")
        t = d.add_table(rows=1 + len(pins), cols=2)
        t.rows[0].cells[0].text, t.rows[0].cells[1].text = "Pin No", "Function Description"
        for i, (p, s) in enumerate(pins, start=1):
            t.rows[i].cells[0].text, t.rows[i].cells[1].text = p, s
    if mcu_rows:
        d.add_paragraph("Microcontroller Pin Details")
        t = d.add_table(rows=1 + len(mcu_rows), cols=5)
        for i, h in enumerate(("Pin No", "Signal Name", "Used As", "Function Description", "Direction")):
            t.rows[0].cells[i].text = h
        for i, r in enumerate(mcu_rows, start=1):
            for j, v in enumerate(r):
                t.rows[i].cells[j].text = v
    v = d.add_table(rows=2, cols=2)
    v.rows[0].cells[0].text, v.rows[0].cells[1].text = "+B status", "Terminal voltage(+B)"
    v.rows[1].cells[0].text, v.rows[1].cells[1].text = "Low Voltage", "+B < 9 V"
    v2 = d.add_table(rows=2, cols=2)
    v2.rows[1].cells[1].text = "+B > or = 32 V"
    buf = io.BytesIO()
    d.save(buf)
    return buf.getvalue()


X1 = [("1", "CAN0_H"), ("2", "CAN0_L"), ("3", "CAN1-H"), ("4", "CAN1-L"), ("5", "BAT(+ve)"), ("6", "PGND"),
      ("7", "IGN_Input"), ("8", "LIN0"), ("9", "Not Used"), ("10", "NC")]
X2 = [("A1", "WSS_LF"), ("A2", "WSS_LF Common"), ("A3", "WSS_RF"), ("A4", "WSS_RF Common"),
      ("A5", "Modulator valve IV_L"), ("A6", "Modulator valve OV_L"), ("A7", "Pressure Sensor input"),
      ("A8", "Brake light switch"), ("B1", "M1_OUT1"), ("B2", "M1_OUT2"), ("B3", "LS_OUT_1"), ("B4", "Fan PWM"),
      ("B5", "Sensor supply 5V"), ("B6", "Mystery_Net")]
MCU = [("1", "CAN0_TX", "CAN0_TX", "Transmit", "Out"), ("2", "EEPROM_SCK", "SPI0_SCK", "Clock", "Out"),
       ("3", "WSS_LF_Freq", "FTM0_CH3", "Speed", "In"), ("4", "P_SENS", "ADC0_SE4", "Pressure", "In")]


@pytest.fixture
def store(tmp_path, monkeypatch):
    monkeypatch.setattr(hi.settings, "data_dir", tmp_path / "data")
    (tmp_path / "data").mkdir()
    from app.services import app_knowledge
    monkeypatch.setattr(app_knowledge, "index_app", lambda: 0)
    return tmp_path / "data"


def test_hsis_document_becomes_a_board():
    b = hi.parse("Trailer_EBS_HSIS_V1.docx", _doc({"X1": X1, "X2": X2}, MCU))
    assert b["id"] == "hsis_trailer_ebs_ecu" and b["name"] == "TRAILER EBS ECU" and b["custom"]
    assert {k: v for k, v in b["resources"].items() if v} == {
        "di": 1, "ai": 1, "wss": 2, "hsOut": 2, "lsOut": 1, "hbridge": 1, "pwmOut": 1, "can": 2, "lin": 1}
    assert b["supply"] == "9–32 V" and b["mcuAssumed"] and "4 pins" in b["mcu"]
    assert [c["id"] for c in b["connectors"]] == ["X1", "X2"]
    x2 = b["connectors"][1]
    assert [(bl["prefix"], len(bl["pins"])) for bl in x2["blocks"]] == [("A", 8), ("B", 6)]
    by = {p["pin"]: p for bl in x2["blocks"] for p in bl["pins"]}
    assert by["A1"]["group"] == by["A2"]["group"] == "WSS_LF" and by["A1"]["order"] == by["A2"]["order"]
    assert by["B1"]["group"] == by["B2"]["group"] == "M1" and by["B1"]["kind"] == "hbridge"
    assert by["B5"]["kind"] == "supply" and by["B6"]["kind"] == "other" and b["unknown"] == ["Mystery_Net"]
    x1 = {p["pin"]: p for bl in b["connectors"][0]["blocks"] for p in bl["pins"]}
    assert (x1["1"]["kind"], x1["1"]["order"], x1["3"]["order"]) == ("can", 0, 1)
    assert x1["9"]["kind"] == x1["10"]["kind"] == "nc" and x1["9"]["signal"] == ""
    assert x1["5"]["kind"] == "power" and x1["6"]["kind"] == "gnd" and x1["7"]["kind"] == "ign"
    assert [p["id"] for p in b["peripherals"]] == ["spi", "timer", "adc", "eeprom"]
    assert b["mcuPins"][2] == ["3", "WSS_LF_Freq", "FTM0_CH3", "Speed", "In"]
    assert b["pwmDedicated"] is True


def test_name_and_mcu_can_be_given_and_one_heading_can_name_two_connectors():
    b = hi.parse("x.docx", _doc({"A": X1, "B": X2}, heading="Connector Number: J7    Connector J9"), name="My board", mcu="S32K146")
    assert b["name"] == "My board" and b["id"] == "hsis_my_board"
    assert b["mcu"] == "S32K146" and b["mcuVendor"] == "NXP" and not b["mcuAssumed"]
    assert [c["id"] for c in b["connectors"]] == ["J7", "J9"]


def test_documents_that_are_not_an_hsis_say_why():
    plain = docx.Document()
    plain.add_paragraph("Just some text")
    buf = io.BytesIO()
    plain.save(buf)
    with pytest.raises(hi.HsisError, match="No connector table"):
        hi.parse("notes.docx", buf.getvalue())
    with pytest.raises(hi.HsisError, match="Word .* or Excel"):
        hi.parse("spec.pdf", b"%PDF")
    with pytest.raises(hi.HsisError, match="not a readable Word"):
        hi.parse("broken.docx", b"nope")
    with pytest.raises(hi.HsisError, match="No input, output or network"):
        hi.parse("gnd.docx", _doc({"X1": [("1", "GND"), ("2", "GND"), ("3", "BAT(+ve)"), ("4", "NC")]}))


def test_an_added_board_is_stored_matched_and_planned_like_the_built_in_ones(store):
    from app.data.karnex_variants import all_variants, connectors_for, variant_by_id
    from app.data.mcu_pins import mcu_pins_for
    from app.data.peripherals import peripherals_for
    from app.models.ecu_select import IoRequirement
    from app.services.ecu_select_service import EcuSelectService

    before = len(all_variants())
    data = _doc({"X1": X1, "X2": X2}, MCU)
    b = hi.save({**hi.parse("Trailer_EBS_HSIS_V1.docx", data), "addedAt": "2026-11-28T10:00:00"}, "Trailer_EBS_HSIS_V1.docx", data)
    assert (store / "_boards" / f"{b['id']}.json").is_file() and (store / "_boards" / f"{b['id']}.docx").is_file()
    assert len(all_variants()) == before + 1 and variant_by_id(b["id"])["name"] == "TRAILER EBS ECU"
    assert connectors_for(b["id"])[0]["id"] == "X1" and len(mcu_pins_for(b["id"])) == 4
    assert peripherals_for(b["id"])[0]["id"] == "spi"
    svc = EcuSelectService()
    v = next(x for x in svc.variants() if x.id == b["id"])
    assert v.custom and v.resources["wss"] == 2 and v.connectors[1]["blocks"][0]["prefix"] == "A"
    abs_no = next(e.no for e in svc.catalog() if "ABS ECU" in e.name)
    r = svc.match(abs_no, IoRequirement(wss=2, hsOut=2, can=2, lin=1, ai=1))
    m = next(x for x in r.matches if x.variantId == b["id"])
    assert m.status == "full" and m.variantName == "TRAILER EBS ECU"
    assert next(x for x in svc.match(abs_no, IoRequirement(wss=4)).matches if x.variantId == b["id"]).status == "partial"
    # the pin-mapping plan works from the HSIS MCU table
    from app.generate.kstack_port import plan_port
    plan = plan_port(b["id"], None, IoRequirement(wss=2, can=1))
    assert any(p.signal == "WSS_LF_Freq" for p in plan)
    # a built-in board cannot be overwritten, an added one can be removed again
    with pytest.raises(hi.HsisError):
        hi.save({**b, "id": "abs"})
    assert hi.delete(b["id"]) and variant_by_id(b["id"]) is None and not hi.delete(b["id"])
    assert (store / "_boards" / "_removed" / f"{b['id']}.json").is_file()
    assert not hi.delete("../x")


def test_import_endpoint_previews_then_saves(store):
    from app.main import app
    c = TestClient(app)
    data = _doc({"X1": X1, "X2": X2}, MCU)
    f = {"file": ("Trailer_EBS_HSIS_V1.docx", data, "application/octet-stream")}
    pre = c.post("/api/karnex-variants/import-hsis", files=f).json()
    assert not pre["saved"] and not pre["replaces"] and pre["pins"] == 24 and pre["mcuPins"] == 4
    assert pre["variant"]["custom"] and pre["unknown"] == ["Mystery_Net"]
    assert not any(v["id"] == pre["variant"]["id"] for v in c.get("/api/karnex-variants").json())
    done = c.post("/api/karnex-variants/import-hsis", files=f, data={"save": "true", "mcu": "S32K144"}).json()
    assert done["saved"] and done["variant"]["mcu"] == "S32K144"
    assert any(v["id"] == done["variant"]["id"] and v["custom"] for v in c.get("/api/karnex-variants").json())
    assert c.post("/api/karnex-variants/import-hsis", files=f).json()["replaces"]
    bad = c.post("/api/karnex-variants/import-hsis", files={"file": ("x.pdf", b"%PDF", "application/pdf")})
    assert bad.status_code == 422 and "Word" in bad.json()["detail"]
    assert c.delete(f"/api/karnex-variants/{done['variant']['id']}").status_code == 204
    assert c.delete("/api/karnex-variants/abs").status_code == 404


def test_a_new_board_keeps_its_schematic(store):
    """KARNEX, 2026-12-08: a new board is added with its HSIS and its schematic; the schematic is kept, not read."""
    from app.main import app
    c = TestClient(app)
    data = _doc({"X1": X1, "X2": X2}, MCU)
    f = {"file": ("Trailer_EBS_HSIS_V1.docx", data, "application/octet-stream"),
         "schematic": ("Trailer_EBS_Schematic.pdf", b"%PDF-1.7 schematic", "application/pdf")}
    done = c.post("/api/karnex-variants/import-hsis", files=f, data={"save": "true"}).json()
    vid = done["variant"]["id"]
    assert done["variant"]["schematic"] == "Trailer_EBS_Schematic.pdf"
    assert next(v for v in c.get("/api/karnex-variants").json() if v["id"] == vid)["schematic"] == "Trailer_EBS_Schematic.pdf"
    got = c.get(f"/api/karnex-variants/{vid}/schematic")
    assert got.status_code == 200 and got.content == b"%PDF-1.7 schematic"
    # the HSIS added again without a schematic keeps the one it has
    again = c.post("/api/karnex-variants/import-hsis", files={"file": f["file"]}, data={"save": "true"}).json()
    assert again["variant"]["schematic"] == "Trailer_EBS_Schematic.pdf"
    # only schematic and netlist files are taken
    bad = c.post("/api/karnex-variants/import-hsis", data={"save": "true"},
                 files={"file": f["file"], "schematic": ("notes.txt", b"x", "text/plain")})
    assert bad.status_code == 422 and "schematic" in bad.json()["detail"]
    assert c.get("/api/karnex-variants/abs/schematic").status_code == 404
    # removing the board takes its schematic aside too
    assert c.delete(f"/api/karnex-variants/{vid}").status_code == 204
    assert (store / "_boards" / "_removed" / f"{vid}.schematic.pdf").is_file()


def test_the_crystal_the_hsis_states_is_read():
    got = hi.crystal_of(["X1 | Crystal oscillator | 20 MHz | ±30 ppm", "RTC crystal 32.768 kHz"])
    assert got["hz"] == 20e6 and "20 MHz" in got["quote"]
    assert hi.crystal_of(["XTAL1 | Input | Crystal input pin"]) is None          # pins only, no frequency
    assert hi.crystal_of(["RTC crystal 32.768 kHz"]) is None                    # not the main clock
