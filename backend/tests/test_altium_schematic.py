"""Generate schematic in Altium: the plan and the DelphiScript from the approved design, the gate, never replacing sheets
without the engineer's choice, and reading the script's results back against the studio's net list."""
from __future__ import annotations

import io
import json
import re
import zipfile
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.services import altium_schematic as alt
from app.services import hw_env, ide_detect
from tests.test_hw_design import _sel

NO_BASES = {"pf": [], "drive": [], "home": []}


@pytest.fixture()
def setup(tmp_path, monkeypatch):
    from app.models.workspace import CreateWorkspaceRequest
    from app.services.hw_design import HwDesignService
    from app.services.project_service import ProjectService
    from app.services.workspace_service import WorkspaceService
    from app.store.file_store import FileStore

    monkeypatch.setattr(ide_detect, "registry_entries", lambda: [])
    monkeypatch.setattr(ide_detect, "_bases", lambda: NO_BASES)
    monkeypatch.delenv("ECU_HOSTED", raising=False)
    data = tmp_path / "data"
    projects = ProjectService(store=FileStore(data_dir=data))
    ws = WorkspaceService(project_service=projects)
    p = projects.create("Truck VCU")
    ws.create(p.id, CreateWorkspaceRequest(location=str(tmp_path / "store"), platformId="s32ds"))
    designs = HwDesignService(data)
    designs.generate(p.id, _sel())
    env = hw_env.HwEnvService(data, ws)
    x2 = tmp_path / "PF" / "Altium" / "AD24" / "X2.EXE"
    x2.parent.mkdir(parents=True)
    x2.write_bytes(b"MZ")

    def fake_scan():
        return {"at": "2026-12-08T20:00:00", "hosted": False, "python": {},
                "tools": [{"id": "altium", "kind": "eda", "label": "Altium Designer", "status": "found", "version": "24.1.2",
                           "path": str(x2), "source": "registry",
                           "license": {"state": "licensed", "type": "standalone", "expiry": "", "files": [], "text": "Licensed"}}]}
    monkeypatch.setattr(hw_env, "scan_pc", fake_scan)
    return p, designs, env, alt.AltiumService(data, env, designs), x2


def _balanced(pas: str) -> bool:
    """begin / try / case each closed by one end (strings and comments left out)."""
    code = re.sub(r"'(?:[^']|'')*'", "''", re.sub(r"\{[^}]*\}", "", pas))
    depth = 0
    for w in re.findall(r"\b(begin|try|case|end)\b", code, re.I):
        depth += -1 if w.lower() == "end" else 1
        if depth < 0:
            return False
    return depth == 0


def _ready(p, designs, env):
    designs.approve(p.id, "arch", "Asha")
    designs.approve(p.id, "circuit", "Asha")
    env.save(p.id, {"edaTool": "altium"})
    env.check_pc(p.id)


def test_the_gate_names_what_is_missing_with_the_area_to_open(setup):
    p, designs, env, svc, _x2 = setup
    g = svc.view(p.id)["gate"]
    assert not g["ok"]
    areas = {r["area"] for r in g["reasons"]}
    assert {"hwarch", "circuit", "hwenv"} <= areas
    assert any("not Altium Designer" in r["text"] for r in g["reasons"])
    with pytest.raises(alt.AltiumError) as e:
        svc.generate(p.id)
    assert e.value.code == "blocked"
    _ready(p, designs, env)
    assert svc.view(p.id)["gate"]["ok"]


def test_plan_places_the_parts_of_every_circuit_and_connects_each_signal(setup):
    p, designs, env, svc, _x2 = setup
    d = designs.get(p.id)
    plan = alt.build_plan(d, "Truck VCU")
    comps = {c["designator"]: c for c in plan["components"]}
    assert sum(1 for c in comps.values() if c["function"] == "Resistor") == 19
    assert sum(1 for c in comps.values() if c["function"] == "Capacitor") == 7
    r1 = comps["R1"]
    assert (r1["libRef"], r1["library"], r1["value"], r1["footprint"]) == ("Res2", alt.MISC_DEVICES, "10k", "0603")
    assert comps["J1"]["libRef"] == "Header 12" and comps["J1"]["library"] == alt.MISC_CONNECTORS
    mcu = next(c for c in comps.values() if c["function"] == "MCU")
    assert mcu["libRef"] == "" and mcu["designator"] in plan["placeholders"] and mcu["part"] == "Infineon AURIX TC4D7XP"
    net = next(n for n in plan["nets"] if n["name"] == "N_HW_KL15_In")
    assert {f"{x['designator']}-{x['pin']}" for x in net["pins"]} == {"J1-1", "R1-1"} and net["style"] == "port"
    can = next(n for n in plan["nets"] if n["name"] == "N_Body_CAN")
    assert [x["designator"] for x in can["pins"]] == ["J1"]                       # no resistor in a CAN block: connector only
    assert any("MCU side" in m for m in plan["manual"]) and any("no symbol" in m for m in plan["manual"])
    assert [s["file"] for s in plan["sheets"]][0] == "Sheets/01_Power_supply.SchDoc"


def test_values_are_read_from_the_circuit_text():
    assert alt._values("Pull-down 10 kΩ, series 47 kΩ, divider to MCU, 100 nF") == (["10k", "47k"], ["100n"])
    assert alt._values("70 kΩ / 10 kΩ, 10 nF, 4,7 µF") == (["70k", "10k"], ["10n", "4.7u"])
    assert alt.kind_of("CAN ESD diode")[0] == "D" and alt.kind_of("Common-mode choke")[0] == "L"
    assert alt.kind_of("Smart high-side switch 7 A") == ("U", "", "")


def test_generate_writes_project_script_and_plan(setup):
    p, designs, env, svc, _x2 = setup
    _ready(p, designs, env)
    v = svc.generate(p.id, by="Asha")
    folder = Path(v["folder"])
    assert folder.name == "Altium" and folder.parent.name == "06_Hardware"
    prj = (folder / "Truck_VCU.PrjPcb").read_text(encoding="utf-8")
    assert "DocumentPath=Sheets\\01_Power_supply.SchDoc" in prj and prj.count("[Document") == 6
    pas = (folder / alt.SCRIPT).read_text(encoding="utf-8")
    assert "procedure RunKarnex;" in pas
    assert "PlaceComp('R1', 'Resistor', '', 'Res2', 'Miscellaneous Devices.IntLib', '10k', '0603'," in pas
    assert "NetAtPin('J1', '1', 'N_HW_KL15_In', 'port');" in pas
    assert "LoadComponentFromLibrary" in pas and "DM_Compile" in pas and "karnex_netlist.txt" in pas
    assert _balanced(pas) and pas.isascii()
    assert f"DocumentPath={alt.SCRIPT}" in (folder / alt.SCRIPT_PROJECT).read_text(encoding="utf-8")
    assert json.loads((folder / alt.PLAN).read_text(encoding="utf-8"))["docId"] == designs.get(p.id).docId
    assert v["generated"]["scriptHash"] and v["generated"]["by"] == "Asha" and v["plan"]["components"] > 30


def test_existing_sheets_are_kept_or_backed_up_never_replaced_silently(setup):
    p, designs, env, svc, _x2 = setup
    _ready(p, designs, env)
    folder = Path(svc.generate(p.id)["folder"])
    sheet = folder / "Sheets" / "03_Inputs.SchDoc"
    sheet.write_bytes(b"engineer's sheet")
    with pytest.raises(alt.AltiumError) as e:
        svc.generate(p.id)
    assert e.value.code == "sheets_exist" and e.value.reasons[0]["text"] == "Sheets/03_Inputs.SchDoc"
    svc.generate(p.id, "keep")
    assert sheet.read_bytes() == b"engineer's sheet"
    prj = folder / "Truck_VCU.PrjPcb"
    prj.write_text(prj.read_text(encoding="utf-8") + "[Altium]\r\nSaved=1\r\n", encoding="utf-8")
    out = svc.generate(p.id, "keep")
    assert "Saved=1" in prj.read_text(encoding="utf-8") and any("Kept Truck_VCU.PrjPcb" in s for s in out["done"])
    out = svc.generate(p.id, "restart")
    assert not sheet.exists() and any("Moved 1 sheet" in s for s in out["done"])
    backups = list((folder / "_backup").rglob("03_Inputs.SchDoc"))
    assert backups and backups[0].read_bytes() == b"engineer's sheet"


def test_read_back_compares_with_the_planned_net_list_and_records_the_run(setup):
    p, designs, env, svc, _x2 = setup
    _ready(p, designs, env)
    folder = Path(svc.generate(p.id)["folder"])
    plan = json.loads((folder / alt.PLAN).read_text(encoding="utf-8"))
    exp = alt.expected_netlist(plan)
    lines = []
    for name, pins in exp.items():
        if name == "N_HW_Horn":
            continue                                                   # missing in Altium
        if name == "N_HW_KL15_In":
            pins = {"J1-1", "R1-1", "R2-2"}                            # one pin too many
        lines.append("NET\t" + name + "\t" + " ".join(sorted(pins)) + " ")
    lines.append("NET\tNetR5_2\tR5-2 C2-1 ")                           # Altium's own name: not an extra net
    lines.append("NET\tGND_X\tJ1-12 ")
    (folder / "karnex_netlist.txt").write_text("\n".join(lines), encoding="utf-8")
    placed = [c["designator"] for c in plan["components"] if c["libRef"]]
    (folder / "karnex_components.txt").write_text("\n".join(f"COMP\t{d}\tRes2\t10k\t0603" for d in placed), encoding="utf-8")
    (folder / "karnex_erc.txt").write_text("ERC\t2\tFloating input pins\tPin U1-3 floating\nERC\t1\tNets with only one pin\tN_Body_CAN\n"
                                           "ERC\t0\tInfo\tnothing", encoding="utf-8")
    (folder / "karnex_run.log").write_text("PLACEHOLDER U1 MCU\nNOPIN J1-13 N_X\n", encoding="utf-8")
    (folder / "karnex_done.txt").write_text("done=08.12.2026 20:10", encoding="utf-8")
    assert svc.view(p.id)["resultsReady"]
    r = svc.readback(p.id, by="Asha")["readback"]
    res = r["result"]
    assert r["id"] == "ALT-01" and r["altiumVersion"] == "24.1.2" and len(r["scriptHash"]) == 64
    assert res["planned"] == len(exp) and res["matched"] == len(exp) - 2
    by = {n["net"]: n for n in res["nets"]}
    assert by["N_HW_Horn"]["state"] == "missing"
    assert by["N_HW_KL15_In"]["state"] == "different" and by["N_HW_KL15_In"]["extraPins"] == ["R2-2"]
    assert res["extraNets"] == ["GND_X"]
    assert (res["errors"], res["warnings"]) == (1, 1)
    assert res["components"]["placed"] == len(placed) and res["components"]["missing"] == plan["placeholders"]
    assert res["placeholders"] == ["U1"] and res["noPin"] == ["J1-13 N_X"]
    assert svc.readback(p.id)["runs"][0]["id"] == "ALT-02"


def test_run_and_open_start_x2_with_the_script(setup, monkeypatch):
    p, designs, env, svc, x2 = setup
    _ready(p, designs, env)
    with pytest.raises(alt.AltiumError, match="Generate the files first"):
        svc.run(p.id)
    folder = Path(svc.generate(p.id)["folder"])
    started = []
    monkeypatch.setattr(alt.subprocess, "Popen", lambda args, **kw: started.append(args))
    svc.run(p.id)
    assert started[0][0] == str(x2)
    assert started[0][1] == (f'-RScriptingSystem:RunScript(ProjectName="{folder / alt.SCRIPT_PROJECT}"'
                             f'|ProcName="{folder / alt.SCRIPT}>RunKarnex")')
    svc.open(p.id)
    assert started[1] == [str(x2), str(folder / "Truck_VCU.PrjPcb")]
    monkeypatch.setenv("ECU_HOSTED", "1")
    with pytest.raises(alt.AltiumError, match="runs on a server"):
        svc.run(p.id)


def test_api_download_and_upload_read_back(setup):
    p, designs, env, svc, _x2 = setup
    from app.api import altium as api
    from app.main import app

    app.dependency_overrides[api.get_service] = lambda: svc
    try:
        c = TestClient(app)
        r = c.post(f"/api/projects/{p.id}/altium/generate", json={})
        assert r.status_code == 409 and r.json()["detail"]["code"] == "blocked"
        _ready(p, designs, env)
        assert c.post(f"/api/projects/{p.id}/altium/generate", json={}).status_code == 200
        z = zipfile.ZipFile(io.BytesIO(c.get(f"/api/projects/{p.id}/altium/download").content))
        assert {alt.SCRIPT, alt.SCRIPT_PROJECT, alt.PLAN, "Truck_VCU.PrjPcb", "HOW_TO_RUN.txt"} <= set(z.namelist())
        assert c.post(f"/api/projects/{p.id}/altium/readback").status_code == 409            # nothing from Altium yet
        r = c.post(f"/api/projects/{p.id}/altium/readback",
                   files=[("files", ("karnex_netlist.txt", b"NET\tN_HW_KL15_In\tJ1-1 R1-1 ", "text/plain"))])
        assert r.status_code == 200 and r.json()["readback"]["source"] == "upload"
        assert r.json()["readback"]["result"]["matched"] == 1
    finally:
        app.dependency_overrides.clear()
