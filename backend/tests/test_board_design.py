from fastapi.testclient import TestClient

from app.models.ecu_select import IoRequirement
from app.services import board_design, hsis_import

REQ = IoRequirement(di=6, ai=6, wss=2, hsOut=5, lsOut=1, hbridge=2, pwmOut=5, can=3, lin=1, kline=1)


def test_the_board_is_read_back_from_its_own_hsis_and_covers_the_requirement():
    board, filename, data = board_design.design("VCU 2W", "VCU", REQ, "S32K148", {"di": ["HW_KL15_In"], "hsOut": ["HW_MainRelay"]},
                                                "Karnex Open ECU — High variant", ["Analog (PWM) outputs: needs 5, board has 4"])
    assert filename == "VCU_2W_board_HSIS.docx" and board["name"] == "VCU 2W board"
    for k in ("di", "ai", "wss", "hsOut", "lsOut", "hbridge", "pwmOut", "can", "lin", "kline"):
        assert board["resources"][k] == getattr(REQ, k), k
    assert board["mcu"] == "S32K148" and board["supply"] == "9–16 V" and not board["unknown"]
    assert [c["id"] for c in board["connectors"]] == ["X1", "X2"]
    # every connector has spare pins, and the document reads the same again
    for c in board["connectors"]:
        assert sum(1 for b in c["blocks"] for p in b["pins"] if p["kind"] == "nc") >= 2
    assert hsis_import.parse(filename, data)["resources"] == board["resources"]


def test_design_endpoint_adds_the_board(tmp_path, monkeypatch):
    from app.main import app

    monkeypatch.setattr(hsis_import.settings, "data_dir", str(tmp_path))
    c = TestClient(app)
    r = c.post("/api/karnex-variants/design", json={"name": "My VCU", "ecuName": "VCU", "requirement": REQ.model_dump(), "mcu": "S32K148"})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["variant"]["custom"] and body["variant"]["resources"]["pwmOut"] == 5 and body["fileName"] == "My_VCU_board_HSIS.docx"
    assert (tmp_path / "_boards" / "hsis_my_vcu_board.docx").exists() and hsis_import.custom_board("hsis_my_vcu_board")
    assert c.post("/api/karnex-variants/design", json={"requirement": {}}).status_code == 422


def test_proposed_board_takes_the_mcu_pins_of_its_base_board(tmp_path, monkeypatch):
    from collections import Counter

    from app.data.peripherals import peripherals_for
    from app.generate import kstack_port
    from app.generate.kstack_hw_project import module_set
    from app.models.ecu_select import EcuSelection  # noqa: F401

    monkeypatch.setattr(hsis_import.settings, "data_dir", str(tmp_path))
    req = IoRequirement(di=6, ai=6, hsOut=5, lsOut=1, pwmOut=5, can=3, lin=1)
    board, filename, data = board_design.design("VCU Project", "VCU", req, "Infineon AURIX TC4D7XP", {},
                                                "Karnex Open ECU — High variant", [], "high")
    hsis_import.save(board, filename, data)
    assert len(board["mcuPins"]) > 200
    # what the base board has no MCU pin for is said, not invented: it drives four PWM pins
    assert any("PWM / analog outputs: 1 of 5 have no MCU pin" in n for n in board["notes"])
    plan = kstack_port.plan_port(board["id"], None, req)
    used = Counter(r.kind for r in plan if r.used)
    assert used["di"] == 6 and used["pwmOut"] == 4 and used["lsOut"] == 1 and used["lin"] == 2 and used["hsOut"] >= 5
    assert {r.muxSignal for r in plan if r.used and r.kind == "pwmOut"} == {"EGTM_TOM1_13_TOUT146", "EGTM_TOM1_14_TOUT147", "EGTM_TOM1_15_TOUT148", "EGTM_TOM1_10_TOUT149"}
    assert any(r.muxSignal.startswith("AN") for r in plan if r.used and r.kind == "ai")
    # the same MCU offers the same peripherals
    assert [p["id"] for p in peripherals_for(board["id"])] == [p["id"] for p in peripherals_for("high")]


def test_a_board_from_an_hsis_gets_the_peripherals_of_its_mcu_family(tmp_path, monkeypatch):
    from app.data.peripherals import peripherals_for

    monkeypatch.setattr(hsis_import.settings, "data_dir", str(tmp_path))
    board, filename, data = board_design.design("Plain", "VCU", IoRequirement(di=2, can=1), "S32K148")   # no base board: no MCU pins
    hsis_import.save(board, filename, data)
    per = peripherals_for(board["id"])
    assert {"spi", "adc", "timer"} <= {p["id"] for p in per} and all(p["max"] is None for p in per)
    assert "typical for this MCU family" in per[0]["instances"]


def test_files_go_to_the_channel_their_name_says():
    from types import SimpleNamespace as NS

    from app.services.workspace_service import WorkspaceService

    sel = NS(hardware=NS(canChannels=[NS(name="Vehicle CAN", protocol="Application"), NS(name="Powertrain CAN", protocol="Application"),
                                      NS(name="Diagnostic CAN", protocol="Diagnostics (UDS)")], linChannels=[]))
    f = WorkspaceService._channel_by_name
    assert f("VCU_Diagnostic_CAN.dbc", "dbc", sel, set()) == "CAN2"
    assert f("VCU_2W_UDS.kdd", "cdd", sel, set()) == "CAN2"
    assert f("VCU_EV_Powertrain_CAN.dbc", "dbc", sel, set()) == "CAN1"
    assert f("VCU_Body_CAN.dbc", "dbc", sel, set()) == ""          # unclear: the next free channel is taken
    assert f("VCU_Diagnostic_CAN.dbc", "dbc", sel, {"CAN2"}) == ""
