"""Feature specifications, the per-sheet overview of a workbook and the deep analysis."""
import io
import json
import time

import docx
import openpyxl

from app.services import deep_analysis, feature_spec, requirement_scan


def _spec(title: str, code: str) -> bytes:
    d = docx.Document()
    d.add_paragraph("Vehicle Control Unit")
    d.add_paragraph("Feature Specification")
    d.add_paragraph(title)
    d.add_heading("1 Introduction", 1)
    d.add_heading("1.1 Purpose", 2)
    d.add_paragraph(f"Defines how the VCU handles {title.lower()} in every vehicle state and what it reports.")

    def table(rows):
        t = d.add_table(rows=len(rows), cols=len(rows[0]))
        for r, row in enumerate(rows):
            for c, v in enumerate(row):
                t.cell(r, c).text = v

    d.add_heading("4 Inputs", 1)
    d.add_heading("4.1 CAN Inputs", 2)
    table([["Signal", "Source (node / bus / frame)", "Data type"], ["MCU_ActTrq", "MCU / PT-CAN / 0x200", "int16"],
           ["BMS_SOC", "BMS / PT-CAN / 0x300", "uint8"]])
    d.add_heading("4.2 LIN Inputs", 2)
    table([["Signal", "Source (node / bus / frame)", "Data type"], ["RSW_StartSw", "RSW / LIN1 / 0x11", "uint1"]])
    d.add_heading("4.3 Hardwired Inputs", 2)
    table([["Signal", "Source (node / bus / frame)", "Data type"], [f"HW_{code}_In", "Hardwired pin X1.02 (input)", "Digital, active high"]])
    d.add_heading("4.4 Internal Inputs (from other VCU features)", 2)
    table([["Signal", "Source (node / bus / frame)", "Data type"], ["PWR_VehState", "VCU internal - from VCU_PWR", "enum"]])
    d.add_heading("5 Outputs", 1)
    d.add_heading("5.1 CAN Outputs", 2)
    table([["Signal", "Destination (bus / frame)", "Data type"], [f"VCU_{code}_Req", "PT-CAN / 0x0D0 ->", "uint8"]])
    d.add_heading("5.4 Internal Outputs (to other VCU features)", 2)
    table([["Signal", "Destination (bus / frame)", "Data type"], [f"{code}_State" if code != "PWR" else "PWR_VehState", "VCU internal -> others", "enum"]])
    d.add_heading("8 Requirements", 1)
    table([["Req. ID", "Requirement", "ASIL", "Verification"], [f"VCU_{code}_REQ_001", "The VCU shall ...", "QM", "Test"],
           [f"VCU_{code}_REQ_002", "The VCU shall ...", "ASIL B", "Test"], [f"VCU_{code}_REQ_003", "The VCU shall ...", "ASIL A", "Review"]])
    d.add_heading("10 Related DTCs", 1)
    table([["DTC", "UDS (3-byte)", "Description"], ["P056216", "0x056216", "KL30 low"]])
    buf = io.BytesIO()
    d.save(buf)
    return buf.getvalue()


def _workbook() -> bytes:
    wb = openpyxl.Workbook()
    wb.remove(wb.active)

    def sheet(title, rows):
        ws = wb.create_sheet(title)
        for r in rows:
            ws.append(r)

    sheet("ReadMe", [["Signal matrix"], ["Generated"]])
    sheet("CAN_Signals", [["Bus", "Message", "Signal", "Start bit", "Length", "Factor", "Transmitter", "Receivers"],
                          ["EV_Powertrain_CAN", "VCU_VehSts", "VCU_VehState", 0, 4, 1, "VCU", "MCU, BMS"],
                          ["EV_Powertrain_CAN", "MCU_Sts", "MCU_ActTrq", 0, 16, 0.1, "MCU", "VCU"],
                          ["Body_CAN", "SKM_Sts", "SKM_KnobPos", 0, 2, 1, "SKM", "VCU"]])
    sheet("TxRx_Matrix", [["Bus", "Message", "Signal", "VCU", "MCU", "SKM"], ["EV_Powertrain_CAN", "VCU_VehSts", "VCU_VehState", "S", "R", ""],
                          ["EV_Powertrain_CAN", "MCU_Sts", "MCU_ActTrq", "R", "S", ""], ["Body_CAN", "SKM_Sts", "SKM_KnobPos", "R", "", "S"]])
    sheet("LIN_Frames_Signals", [["Frame", "ID", "Signal", "Publisher", "Subscriber", "Length"], ["RSW_Frm", "0x11", "RSW_StartSw", "RSW", "VCU", 1],
                                 ["VCU_Cmd", "0x20", "VCU_SeatUnlock", "VCU", "SLM", 1]])
    sheet("Hardwired_IO", [["Signal", "Dir", "Connector pin", "Electrical type", "Range"], ["HW_KL30_Volt", "IN", "X1.01", "Analog (divider 1:8)", "0..32"],
                           ["HW_KL15_In", "IN", "X1.02", "Digital, active high", "0..1"], ["HW_MainRelay", "OUT", "X2.01", "Low-side driver 1 A", "0..1"]])
    sheet("Internal_Signals", [["Signal", "Producer feature", "Data type", "Description", "Consumer features"],
                               ["PWR_VehState", "PWR", "enum", "Vehicle power state", "CHG, TRQ"], ["PWR_HvReady", "PWR", "boolean", "HV ready", "TRQ"]])
    sheet("Feature_Traceability", [["Signal", "Feature", "Direction", "Requirement"], ["VCU_VehState", "PWR", "Out", "VCU_PWR_REQ_001"]])
    sheet("DTC_List", [["DTC", "UDS (3-byte)", "Description", "Severity", "MIL"], ["P056216", "0x056216", "KL30 low", "Warning", "No"],
                       ["P056300", "0x056300", "KL30 high", "Warning", "No"]])
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


FILES = [("VCU2W_FS_01_PWR.docx", _spec("Power Mode, Wake-up and Shutdown Management", "PWR")),
         ("VCU2W_FS_04_TRQ.docx", _spec("Throttle Acquisition and Torque Request Handling", "TRQ")),
         ("VCU_2W_Signal_Matrix.xlsx", _workbook())]


def test_a_feature_specification_is_read_by_its_own_chapters():
    a = feature_spec.read(*FILES[1])
    assert a.name == "Throttle Acquisition and Torque Request Handling"
    assert [(s.name, s.via) for s in a.inputs] == [("MCU_ActTrq", "can"), ("BMS_SOC", "can"), ("RSW_StartSw", "lin"),
                                                    ("HW_TRQ_In", "hw"), ("PWR_VehState", "internal")]
    assert [(s.name, s.via) for s in a.outputs] == [("VCU_TRQ_Req", "can"), ("TRQ_State", "internal")]
    assert (a.requirements, a.asil, a.dtcs) == (3, "ASIL B", 1)
    assert a.purpose.startswith("Defines how the VCU handles")
    assert feature_spec.read("notes.docx", _spec("x", "X")[:0] or b"not a docx") is None


def test_the_package_is_counted_per_source_and_views_are_not_wired_signals():
    out = requirement_scan.scan(FILES, "VCU", fast=True)
    # the features are the specifications, with their requirements; no second looser list
    assert [(a.name[:5], a.requirements, a.inputVia) for a in out.applications] == [
        ("Power", 3, ["can", "can", "lin", "hw", "internal"]), ("Throt", 3, ["can", "can", "lin", "hw", "internal"])]
    assert out.functions == []
    ov = {(i.label, i.source.split(", ")[-1]): i for i in out.overview}
    assert ov[("Feature specifications", "2 documents")].value == 2
    assert next(i.value for i in out.overview if i.label == "Numbered requirements") == 6
    assert ov[("CAN signal rows", "CAN_Signals")].value == 3
    assert ov[("CAN signal rows on Body_CAN", "CAN_Signals")].value == 1
    assert ov[("Tx/Rx matrix rows", "TxRx_Matrix")].note.startswith("a view")
    assert ov[("LIN signal rows", "LIN_Frames_Signals")].value == 2
    assert ov[("Hardwired inputs", "Hardwired_IO")].value == 2 and ov[("Hardwired outputs", "Hardwired_IO")].value == 1
    assert ov[("of the inputs: analog", "Hardwired_IO")].value == 1 and ov[("of the inputs: digital", "Hardwired_IO")].value == 1
    assert ov[("Internal signals", "Internal_Signals")].value == 2
    assert ov[("DTC definitions", "DTC_List")].value == 2
    # only hardwired rows are wired signals: no CAN, LIN or internal row is counted as an input or output
    assert sorted((s.name, s.kind) for s in out.signals) == [
        ("HW_KL15_In", "di"), ("HW_KL30_Volt", "ai"), ("HW_MainRelay", "lsOut"), ("HW_PWR_In", "di"), ("HW_TRQ_In", "di")]
    assert {"PWR_VehState", "PWR_HvReady", "TRQ_State"} <= set(out.internals)
    # the node question is asked for the network sheets only; two CAN buses are stated
    assert [(d.where, d.bus, d.suggested) for d in out.networks] == [("CAN_Signals", "CAN", "VCU"), ("TxRx_Matrix", "CAN", "VCU"),
                                                                     ("LIN_Frames_Signals", "LIN", "VCU")]
    assert out.requirement["can"] == 2 and out.requirement["di"] == 3 and out.requirement["ai"] == 1


class _FakeAI:
    name = "openai"

    def __init__(self):
        self.calls = []

    def _chat(self, messages, effort=None, timeout=None, knowledge=True):
        self.calls.append((effort, messages[1]["content"]))
        if "NOTES PER DOCUMENT" in messages[1]["content"]:
            return json.dumps({"report": "# Understanding\nTwo features."})
        return json.dumps({"kind": "feature specification", "summary": "ok"})


def test_deep_analysis_studies_each_document_in_full_and_gives_the_facts_to_the_model(monkeypatch):
    ai = _FakeAI()
    monkeypatch.setattr(deep_analysis, "provider", lambda: ai)
    job = deep_analysis.start(FILES + [("copy.zip \u203a VCU2W_FS_01_PWR.docx", FILES[0][1])], "VCU")
    for _ in range(200):
        state = deep_analysis.get(job)
        if state["state"] != "running":
            break
        time.sleep(0.05)
    assert state["state"] == "done", state
    assert state["report"].startswith("# Understanding") and state["done"] == state["total"] == 3
    docs = [c for c in ai.calls if "NOTES PER DOCUMENT" not in c[1]]
    final = next(c for c in ai.calls if "NOTES PER DOCUMENT" in c[1])
    # the two specifications once each (not the workbook, not the copy), in full, with high effort
    assert len(docs) == 2 and all(e == "high" for e, _ in ai.calls)
    assert any("VCU_TRQ_REQ_003" in text for _, text in docs)
    assert "Numbered requirements: 6" in final[1] and "CAN signal rows: 3" in final[1] and "not added to any total" in final[1]
    assert deep_analysis.get("nope") is None


def _sheet(rows, title="Sheet1") -> bytes:
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = title
    for r in rows:
        ws.append(r)
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def test_hsis_tables_supply_return_and_board_lines_are_not_inputs_or_outputs():
    from app.services import signal_extract

    connector = [["Pin No", "Function Description"], ["1", "WSS_RF"], ["2", "WSS_RF Common"], ["3", "GND_2"], ["4", "BAT_IN"], ["5", "IGN_IN"],
                 ["6", "Pressure sensor input"], ["7", "Modulator valve IV_RF"], ["8", "TX_CAN0"], ["9", "EEPROM_SCL"], ["10", "Brake switch"]]
    got = {s.name: s.kind for s in signal_extract.from_tables("hsis.xlsx", _sheet(connector))}
    assert got == {"WSS_RF": "wss", "Pressure sensor input": "ai", "Modulator valve IV_RF": "hsOut", "Brake switch": "di"}


def test_the_mcu_pin_table_does_not_count_the_connector_signals_a_second_time():
    from app.services import signal_extract

    wb = openpyxl.Workbook()
    a = wb.active
    a.title = "Connector"
    for r in [["Pin No", "Function Description"], ["1", "Brake switch"], ["2", "Door switch"], ["3", "Pressure sensor"], ["4", "Level sensor"],
              ["5", "Head lamp"], ["6", "Horn relay"]]:
        a.append(r)
    b = wb.create_sheet("MCU")
    b.append(["Pin No", "Signal Name", "Used As", "Function Description", "Direction"])
    for i, (n, port, d) in enumerate([("BRK_SW_uC", "PTE8", "Digital Input"), ("DOOR_SW_uC", "PTE9", "Digital Input"), ("PRS_uC", "ADC0_SE7", "Analog Input"),
                                      ("LVL_uC", "ADC0_SE6", "Analog Input"), ("LAMP_uC", "PTB4", "Output"), ("HORN_uC", "PTB5", "Output"),
                                      ("GND1", "VSS", "Power Input"), ("X1", "PTA1", "Digital Input"), ("X2", "PTA2", "Digital Input")], start=1):
        b.append([str(i), n, port, "x", d])
    buf = io.BytesIO()
    wb.save(buf)
    got = signal_extract.from_tables("hsis.xlsx", buf.getvalue())
    assert sorted(s.name for s in got) == ["Brake switch", "Door switch", "Head lamp", "Horn relay", "Level sensor", "Pressure sensor"]


def test_a_list_that_is_not_a_signal_table_and_code_files_add_nothing():
    rows = [["No.", "Category", "ECU / Module", "Primary Function"]] + [[str(i), "Body", f"Module {i}", "Controls something"] for i in range(1, 30)]
    out = requirement_scan.scan([("ECU_List.xlsx", _sheet(rows)), ("EcuC.xml", b"<cfg><m>FlexRay</m><m>Ethernet switch</m><m>LIN master</m></cfg>"),
                                 ("main.c", b"/* 4 CAN channels are used */ int main(void) { return 0; }")], fast=True)
    assert out.signals == [] and out.requirement == {} and out.applications == []


def test_two_lines_of_one_motor_are_one_h_bridge_and_long_lists_are_not_cut():
    rows = [["Signal name", "Type"]] + [[f"ACT_{m}_{d}_CTRL", "H-bridge"] for m in ("RO", "DM", "CDAD") for d in ("CW", "CCW")] \
        + [[f"Switch {i}", "Digital input"] for i in range(1, 301)]
    out = requirement_scan.scan([("io.xlsx", _sheet(rows))], fast=True)
    assert out.requirement["hbridge"] == 3 and out.requirement["di"] == 300 and len(out.signals) == 306


def test_diagnostic_descriptions_are_counted():
    kdd = (b'<?xml version="1.0"?><CANDELA><KNXMODEL name="Read VIN" isDid="1" identifier="0xF190"><KNXSESSION name="Default"/><KNXSESSION name="Extended"/></KNXMODEL>'
           b'<KNXMODEL name="Reset" isDid="0"><KNXSESSION name="Default"/></KNXMODEL><KNXDTC code="1"/><KNXDTC code="2"/><KNXDTC code="2"/></CANDELA>')
    d = docx.Document()
    d.add_paragraph("UDS specification")
    for head, ids in (("DID", ["0xF190", "0xF18C"]), ("RID", ["0xFF00"]), ("SID", ["0x10", "0x22", "0x2E"]), ("DID", ["0xF190"])):
        t = d.add_table(rows=len(ids) + 1, cols=2)
        t.cell(0, 0).text, t.cell(0, 1).text = head, "Name"
        for i, v in enumerate(ids, start=1):
            t.cell(i, 0).text, t.cell(i, 1).text = v, "x"
    buf = io.BytesIO()
    d.save(buf)
    out = requirement_scan.scan([("VCU_2W_UDS.kdd", kdd), ("UDS_Spec.docx", buf.getvalue())], fast=True)
    got = {(i.label, i.source): i.value for i in out.overview}
    assert got[("DTC definitions", "VCU_2W_UDS.kdd")] == 2 and got[("Diagnostic sessions", "VCU_2W_UDS.kdd")] == 2
    assert got[("Data identifiers (DIDs)", "VCU_2W_UDS.kdd")] == 1 and got[("Diagnostic services and instances", "VCU_2W_UDS.kdd")] == 2
    assert got[("Data identifiers (DIDs)", "UDS_Spec.docx")] == 2 and got[("Routines (RIDs)", "UDS_Spec.docx")] == 1 and got[("UDS services", "UDS_Spec.docx")] == 3


def test_word_tables_reach_the_text_the_ai_reads():
    _, texts = requirement_scan.read_documents([FILES[1]])
    assert "VCU_TRQ_REQ_003" in texts[0][1] and "HW_TRQ_In | Hardwired pin X1.02 (input)" in texts[0][1]
