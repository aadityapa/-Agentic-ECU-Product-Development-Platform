import io

import openpyxl

from app.models.ecu_select import FunctionIo, FunctionSignal, KnownSignal
from app.services import feature_spec, function_additions as fa


def _book() -> bytes:
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "CAN_Signals"
    ws.append(["Signal", "Message", "Start bit", "Length", "Factor", "Description"])
    ws.append(["BMS_State", "BMS_Sts", 0, 4, 1, "Battery state"])
    hw = wb.create_sheet("Hardwired_IO")
    hw.append(["Signal", "Pin", "Direction", "Electrical", "Description"])
    hw.append(["HW_KL15_In", "X1.02", "Input", "12 V", "Ignition"])
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


ADD = FunctionIo(function="Interpret driver torque requests", inputs=[
    FunctionSignal(name="BMS_State", via="can", info="Battery state", source="document"),
    FunctionSignal(name="DRV_AccelPedalPos", via="hw", info="Accelerator pedal position", source="ai")],
    outputs=[FunctionSignal(name="INT_TrqReq", via="internal", info="Torque request", source="ai"),
             FunctionSignal(name="VCU_TrqCmd", via="can", info="Torque command", source="ai")])


def test_built_in_takes_only_signals_of_the_documents():
    known = [KnownSignal(name="DRV_TorqueReq", via="can", info="Driver torque request", dir="in"),
             KnownSignal(name="VCU_TorqueCmd", via="can", info="Torque command to the inverter", dir="out"),
             KnownSignal(name="HVAC_FanSpeed", via="lin", info="Blower", dir="out")]
    io_ = fa.suggest_io(None, "Interpret driver torque requests", known)
    assert [s.name for s in io_.inputs] == ["DRV_TorqueReq"] and [s.name for s in io_.outputs] == ["VCU_TorqueCmd"]
    assert all(s.source == "document" and s.info for s in [*io_.inputs, *io_.outputs])
    assert io_.provider == "built-in"


def test_updated_documents_keep_the_original_and_add_copies():
    original = _book()
    docs = fa.updated_documents("VCU", [("Matrix.xlsx", original)], [ADD])
    names = [d[0] for d in docs]
    assert names == ["VCU_FS_ADD_01_Interpret_driver_torque_requests.docx", "Matrix_updated.xlsx", "VCU_Added_Signals.xlsx"]
    # the new specification is read back as a feature, with the buses it was given
    app = feature_spec.read(names[0], docs[0][3])
    assert app.name == "Interpret driver torque requests"
    assert {(s.name, s.via) for s in app.inputs} == {("BMS_State", "can"), ("DRV_AccelPedalPos", "hw")}
    assert {(s.name, s.via) for s in app.outputs} == {("INT_TrqReq", "internal"), ("VCU_TrqCmd", "can")}
    # the copy: old rows as they were, new rows appended to the sheet of their kind, existing signals not repeated
    wb = openpyxl.load_workbook(io.BytesIO(docs[1][3]))
    can = [[c for c in r] for r in wb["CAN_Signals"].iter_rows(values_only=True)]
    assert can[1][:6] == ["BMS_State", "BMS_Sts", 0, 4, 1, "Battery state"]
    assert [r[0] for r in can] == ["Signal", "BMS_State", "VCU_TrqCmd"] and can[0][6] == "Change note"
    assert "new output of Interpret driver torque requests" in can[2][6]
    hw = [r for r in wb["Hardwired_IO"].iter_rows(values_only=True)]
    assert hw[2][0] == "DRV_AccelPedalPos" and hw[2][2] == "Input"
    # no internal sheet in the original: those signals get a workbook of their own
    assert docs[1][1] == "Matrix.xlsx"
    assert [r[0] for r in openpyxl.load_workbook(io.BytesIO(docs[2][3])).active.iter_rows(values_only=True)] == ["Signal", "INT_TrqReq"]
    assert openpyxl.load_workbook(io.BytesIO(original))["CAN_Signals"].max_row == 2


def test_signals_without_a_sheet_get_their_own_workbook():
    docs = fa.updated_documents("VCU", [], [ADD])
    assert [d[0] for d in docs] == ["VCU_FS_ADD_01_Interpret_driver_torque_requests.docx", "VCU_Added_Signals.xlsx"]
    rows = list(openpyxl.load_workbook(io.BytesIO(docs[1][3])).active.iter_rows(values_only=True))
    assert [r[0] for r in rows[1:]] == ["DRV_AccelPedalPos", "INT_TrqReq", "VCU_TrqCmd"]


def test_endpoints(monkeypatch):
    import base64
    import json

    from fastapi.testclient import TestClient

    from app.main import app

    monkeypatch.setattr(fa, "_from_ai", lambda ecu, fn, known: None)
    c = TestClient(app)
    r = c.post("/api/ecu-catalog/1/function-io", json={"function": "Battery state supervision",
               "known": [{"name": "BMS_State", "via": "can", "info": "Battery state", "dir": "in"}]})
    assert r.status_code == 200 and [s["name"] for s in r.json()["inputs"]] == ["BMS_State"]
    r = c.post("/api/ecu-catalog/updated-documents", data={"ecuName": "VCU", "additions": json.dumps([ADD.model_dump()])},
               files=[("files", ("Matrix.xlsx", _book(), "application/octet-stream"))])
    assert r.status_code == 200
    docs = r.json()
    assert [d["name"] for d in docs] == ["VCU_FS_ADD_01_Interpret_driver_torque_requests.docx", "Matrix_updated.xlsx", "VCU_Added_Signals.xlsx"]
    assert base64.b64decode(docs[1]["content"])[:2] == b"PK"


def test_a_function_corrected_by_the_reviewer_gets_a_revised_specification_that_replaces_the_original():
    import docx

    orig = docx.Document()
    orig.add_paragraph("Feature Specification")
    orig.add_paragraph("Power Mode")
    orig.add_heading("1 Purpose", level=1)
    orig.add_paragraph("Power modes.")
    orig.add_heading("2 Inputs", level=1)
    orig.add_heading("2.1 Hardwired Inputs", level=2)
    t = orig.add_table(rows=2, cols=2)
    t.rows[0].cells[0].text, t.rows[0].cells[1].text = "Signal", "Description"
    t.rows[1].cells[0].text, t.rows[1].cells[1].text = "HW_KL15_In", "Ignition"
    buf = io.BytesIO()
    orig.save(buf)
    edited = FunctionIo(function="Power Mode", edited=True, document="FS_01.docx",
                        inputs=[FunctionSignal(name="HW_Ignition_In", via="hw", info="Ignition", source="changed"),
                                FunctionSignal(name="BMS_State", via="can", info="Battery state", source="reviewer")],
                        outputs=[], removed=[], log=["Input HW_KL15_In renamed to HW_Ignition_In.", "Input BMS_State added (CAN)."],
                        states=[{"name": "SLEEP", "description": "Low power"}, {"name": "RUN", "description": "Running"}],
                        transitions=[{"id": "T01", "source": "SLEEP", "target": "RUN", "condition": "KL15 on", "action": "Wake"}])
    docs = fa.updated_documents("VCU", [("FS_01.docx", buf.getvalue())], [edited])
    name, based, note, data = docs[0]
    assert name == "VCU_FS_REV_01_Power_Mode.docx" and based == "FS_01.docx" and "2 change(s)" in note
    assert [d[0] for d in docs[1:]] == ["VCU_Added_Signals.xlsx"]          # only the added signal, not the renamed one
    apps = feature_spec.read_all([("FS_01.docx", buf.getvalue()), (name, data)])
    assert len(apps) == 1                                                  # the review replaces the original's interface
    assert {(s.name, s.via) for s in apps[0].inputs} == {("HW_Ignition_In", "hw"), ("BMS_State", "can")}
    assert [s.name for s in apps[0].states] == ["SLEEP", "RUN"] and apps[0].transitions[0].condition == "KL15 on"


def test_network_files_are_found_also_inside_an_archive():
    import base64
    import zipfile

    from fastapi.testclient import TestClient

    from app.main import app

    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr("02_Com/VCU_Body_CAN.dbc", 'VERSION ""\nBA_ "Baudrate" 500000;\nBO_ 256 M: 8 VCU\n')
        z.writestr("02_Com/VCU_LIN1.ldf", "LIN_description_file;")
        z.writestr("03_Diag/VCU.kdd", "<kdd/>")
        z.writestr("01/FS.docx", "x")
    r = TestClient(app).post("/api/ecu-catalog/network-files", files=[("files", ("pkg.zip", buf.getvalue(), "application/zip")),
                                                                         ("files", ("Diag_CAN.dbc", b'VERSION ""\n', "text/plain"))])
    assert r.status_code == 200
    got = {(d["name"], d["kind"], d["kbit"]) for d in r.json()}
    assert got == {("VCU_Body_CAN.dbc", "dbc", "500"), ("VCU_LIN1.ldf", "ldf", ""), ("VCU.kdd", "cdd", ""), ("Diag_CAN.dbc", "dbc", "")}
    assert base64.b64decode(next(d for d in r.json() if d["name"] == "VCU.kdd")["content"]) == b"<kdd/>"


def test_added_requirements_are_written_for_a_function_and_for_the_whole_ecu():
    import docx

    fn = FunctionIo(function="Power Mode", edited=True, document="FS_01.docx", inputs=[FunctionSignal(name="HW_KL15_In", via="hw", source="document")],
                    outputs=[], log=["Requirement added: Only with ignition on"], requirements=["Only with ignition on"])
    docs = fa.updated_documents("VCU", [], [fn], ["Supply 9 to 16 V"])
    assert [d[0] for d in docs] == ["VCU_Additional_Requirements.docx", "VCU_FS_REV_01_Power_Mode.docx"]
    text = lambda data: "\n".join(p.text for p in docx.Document(io.BytesIO(data)).paragraphs)  # noqa: E731
    assert "ECU-ADD-01: Supply 9 to 16 V" in text(docs[0][3])
    assert "ADD-01: Only with ignition on" in text(docs[1][3]) and "Additional requirements and preconditions" in text(docs[1][3])
    assert feature_spec.read(docs[1][0], docs[1][3]).name == "Power Mode"       # still read as the feature
