"""Tool and Environment Setup (Hardware Design): the EDA tool, libraries, form factor, rules and export pack, and the
bench; every change recorded as HWENV-nn; Generate workspace makes 06_Hardware and never overwrites your edits."""
from __future__ import annotations

import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.services import hw_env, ide_detect

NO_BASES = {"pf": [], "drive": [], "home": []}


@pytest.fixture()
def env(tmp_path, monkeypatch):
    from app.models.ecu_select import CanChannel, HardwareSetup, LinChannel
    from app.models.workspace import CreateWorkspaceRequest
    from app.services.ecu_select_service import EcuSelectService
    from app.services.project_service import ProjectService
    from app.services.workspace_service import WorkspaceService
    from app.store.file_store import FileStore

    monkeypatch.setattr(ide_detect, "registry_entries", lambda: [])
    monkeypatch.setattr(ide_detect, "_bases", lambda: NO_BASES)
    monkeypatch.delenv("ECU_HOSTED", raising=False)
    projects = ProjectService(store=FileStore(data_dir=tmp_path / "data"))
    sel, ws = EcuSelectService(project_service=projects), WorkspaceService(project_service=projects)
    p = projects.create("Truck ABS")
    no = next(e.no for e in sel.catalog() if "ABS ECU" in e.name)
    sel.confirm(p.id, no, None, None, HardwareSetup(canChannels=[CanChannel(name="Vehicle", bitrate="500 kbit/s")],
                                                     linChannels=[LinChannel(name="Body")], crystalHz=20e6))
    ws.create(p.id, CreateWorkspaceRequest(location=str(tmp_path / "store"), platformId="s32ds"))
    return p, ws, projects, hw_env.HwEnvService(tmp_path / "data", ws)


def test_view_has_defaults_seeds_and_what_is_missing(env):
    p, ws, _projects, svc = env
    v = svc.view(p.id)
    s = v["settings"]
    assert v["created"] and not v["configured"]["configured"]
    assert s["edaTool"] == "kicad" and s["ipcClass"] == "3" and s["layers"] == "4" and s["automotiveOnly"] is True
    assert s["hwFolder"].endswith("06_Hardware") and Path(s["hwFolder"]).parent == Path(ws.get(p.id).root)
    assert s["exportFolder"].endswith(str(Path("06_Hardware") / "Outputs"))
    assert set(s["exports"]) == set(hw_env.EXPORTS)
    assert [i["role"] for i in s["instruments"]] == hw_env.INSTRUMENT_ROLES
    assert [r["name"] for r in s["software"]] == [n for _i, n in hw_env.SOFTWARE]
    checks = [b["check"] for b in s["bringup"]]
    assert any("20 MHz" in c for c in checks)                      # crystal from the board set-up
    assert any("CAN loopback on Vehicle" in c for c in checks) and any("LIN loopback on Body" in c for c in checks)
    texts = [c["text"] for c in v["checks"]]
    assert any("06_Hardware has not been made yet" in t for t in texts)
    assert any("not checked yet" in t for t in texts)
    assert v["hil"]["answered"] is False and v["record"]["id"] == "" and v["record"]["history"] == []


def test_save_records_each_change_and_refuses_wrong_values(env):
    p, _ws, _projects, svc = env
    v = svc.save(p.id, {"edaTool": "altium", "edaVersion": "24.1", "width": "120", "height": "80,5", "automotiveOnly": False,
                        "exports": ["bom", "gerber"], "unknown": "x"}, by="Asha")
    s = v["settings"]
    assert (s["edaTool"], s["width"], s["height"], s["automotiveOnly"]) == ("altium", "120", "80.5", False)
    assert s["exports"] == ["gerber", "bom"]                      # kept in the catalogue's order
    assert v["configured"]["configured"] and v["configured"]["by"] == "Asha"
    rec = v["record"]
    assert rec["id"] == "HWENV-01" and len(rec["fingerprint"]) == 64
    ch = {c["field"]: c for c in rec["history"][0]["changes"]}
    assert ch["edaTool"]["old"] == "KiCad" and ch["edaTool"]["new"] == "Altium Designer"
    assert ch["automotiveOnly"]["new"] == "no" and "unknown" not in ch
    assert svc.save(p.id, {"edaVersion": "24.1"})["record"]["history"][0]["id"] == "HWENV-01"   # nothing changed: no entry
    v2 = svc.save(p.id, {"layers": "6"}, by="Ravi")
    assert v2["record"]["id"] == "HWENV-02" and v2["configured"]["by"] == "Asha"               # configured once
    for bad in ({"edaTool": "eagle9"}, {"layers": "0"}, {"ipcClass": "4"}, {"width": "-3"}, {"exports": ["zip"]},
                {"edaLicense": "maybe"}, {"outline": "svg"}, {"connectors": "X1"}):
        with pytest.raises(hw_env.HwEnvError):
            svc.save(p.id, bad)
    assert json.loads((svc.data_dir / p.id / "hw_env.json").read_text(encoding="utf-8"))["history"][-1]["id"] == "HWENV-02"


def test_generate_makes_the_hardware_folder_and_keeps_your_edits(env):
    p, _ws, _projects, svc = env
    svc.save(p.id, {"width": "100", "height": "60"})
    v = svc.generate(p.id, by="Asha")
    hw = Path(v["settings"]["hwFolder"])
    assert all((hw / s).is_dir() for s in hw_env.SUBFOLDERS) and v["hwFolderExists"]
    doc = json.loads((hw / "hw_environment.json").read_text(encoding="utf-8"))
    assert doc["eda"]["tool"] == "KiCad" and doc["formFactor"]["widthMm"] == "100" and "Gerber X2 + drill" in doc["exports"]["set"]
    pcb = next(hw.glob("*.kicad_pcb")).read_text(encoding="utf-8")
    assert "Edge.Cuts" in pcb and "(end 100 60)" in pcb
    assert v["settings"]["edaProject"].endswith(".kicad_pro") and v["record"]["history"][0]["changes"][0]["field"] == "edaProject"
    (hw / "README.md").write_text("my notes", encoding="utf-8")
    v2 = svc.generate(p.id)
    assert (hw / "README.md").read_text(encoding="utf-8") == "my notes"
    assert any("Kept (changed by you): README.md" in st for st in v2["steps"])
    assert any("in place" in c["text"] for c in v2["checks"])


def test_generate_needs_the_project_folder(tmp_path, monkeypatch):
    from app.services.project_service import ProjectService
    from app.services.workspace_service import WorkspaceService
    from app.store.file_store import FileStore

    projects = ProjectService(store=FileStore(data_dir=tmp_path / "data"))
    p = projects.create("No folder")
    svc = hw_env.HwEnvService(tmp_path / "data", WorkspaceService(project_service=projects))
    assert svc.view(p.id)["settings"]["hwFolder"] == ""
    with pytest.raises(hw_env.HwEnvError, match="project folder"):
        svc.generate(p.id)


def test_check_pc_finds_tools_lists_visa_and_never_fails(env, tmp_path, monkeypatch):
    p, _ws, _projects, svc = env
    kicad = tmp_path / "PF" / "KiCad" / "8.0" / "bin"
    kicad.mkdir(parents=True)
    (kicad / "kicad.exe").write_bytes(b"MZ")
    monkeypatch.setattr(ide_detect, "_bases", lambda: {"pf": [str(tmp_path / "PF")], "drive": [], "home": []})
    monkeypatch.setattr(ide_detect, "registry_entries",
                        lambda: [{"name": "PCAN-Basic API", "version": "4.8.0.830", "location": "", "icon": ""}])
    monkeypatch.setattr(hw_env, "_python_facts", lambda: {"python": "3.11.9", "pyvisa": "1.14.1",
                                                           "resources": ["USB0::0x2A8D::0x1102::MY1::INSTR"], "visaError": ""})
    v = svc.check_pc(p.id)
    tools = {t["id"]: t for t in v["scan"]["tools"]}
    assert tools["kicad"]["status"] == "found" and tools["kicad"]["version"] == "8.0"
    assert tools["pcan"]["status"] == "found" and tools["pcan"]["version"].startswith("4.8")
    assert tools["altium"]["status"] == "missing"
    assert v["scan"]["python"]["resources"] == ["USB0::0x2A8D::0x1102::MY1::INSTR"]
    sw = {r["id"]: r["version"] for r in v["settings"]["software"]}
    assert sw["candriver"].startswith("PCAN-Basic 4.8") and sw["python"] == "Python 3.11.9 · PyVISA 1.14.1"
    assert any("KiCad 8.0 is installed" in c["text"] for c in v["checks"])
    # PyVISA missing or without a VISA library: still a result
    facts = hw_env._python_facts()
    assert facts["python"] and isinstance(facts["resources"], list)


def test_hosted_site_reports_not_checked(env, monkeypatch):
    p, _ws, _projects, svc = env
    monkeypatch.setenv("ECU_HOSTED", "1")
    v = svc.check_pc(p.id)
    assert v["scan"]["hosted"] and all(t["status"] == "not checked" for t in v["scan"]["tools"])


def test_bench_saves_the_tables_and_shows_vv_hil(env):
    p, _ws, _projects, svc = env
    from app.services import test_env_state
    test_env_state.save(svc.data_dir, p.id, {**test_env_state.DEFAULTS, "hil": True, "hilSystem": "vt",
                                              "hilMap": {"HW_BrakeLamp": "VT2516-1", "HW_KL15": ""}})
    v = svc.save(p.id, {"instruments": [{"role": "Power supply", "model": "Keysight E36313A", "connection": "USB",
                                          "address": "USB0::INSTR", "status": "found"}],
                        "bringup": [{"check": "5 V rail", "limit": "5.0 V ± 2 %", "instruments": "DMM"}]}, by="Asha", bench=True)
    assert v["benchAt"] and v["settings"]["instruments"][0]["model"] == "Keysight E36313A"
    assert [r["check"] for r in v["settings"]["bringup"]] == ["5 V rail"]
    assert v["hil"] == {"answered": True, "hil": True, "system": "Vector VT System", "mapped": 1, "unmapped": 1, "tool": "VEH-SIM"}
    labels = {c["label"] for c in v["record"]["history"][0]["changes"]}
    assert labels == {"Bench instruments", "Bring-up checks"}


def test_api_round_trip(env, monkeypatch):
    p, ws, projects, svc = env
    from app.api import hw_env as api
    from app.main import app

    app.dependency_overrides[api.get_service] = lambda: svc
    try:
        c = TestClient(app)
        assert c.get(f"/api/projects/{p.id}/hw-env").json()["settings"]["edaTool"] == "kicad"
        r = c.put(f"/api/projects/{p.id}/hw-env", json={"edaTool": "orcad"})
        assert r.status_code == 200 and r.json()["record"]["id"] == "HWENV-01"
        assert c.put(f"/api/projects/{p.id}/hw-env", json={"layers": "x"}).status_code == 409
        assert c.put(f"/api/projects/{p.id}/hw-env/bench", json={"software": [], "edaTool": "kicad"}).json()["settings"]["edaTool"] == "orcad"
        assert c.post(f"/api/projects/{p.id}/hw-env/generate").json()["hwFolderExists"]
        assert c.get("/api/projects/nope/hw-env").status_code == 404
    finally:
        app.dependency_overrides.clear()


def test_altium_licence_from_its_alf_files(tmp_path):
    lic = tmp_path / "Licenses"
    lic.mkdir()
    assert hw_env.altium_license([lic], "2026-12-08")["state"] == "managed by Altium"       # no file: Altium manages it
    (lic / "old.alf").write_text("<License><Type>Standalone</Type><ExpirationDate>15.06.2025</ExpirationDate></License>", encoding="utf-8")
    got = hw_env.altium_license([lic], "2026-12-08")
    assert (got["state"], got["expiry"]) == ("expired", "2025-06-15") and "Expired on 2025-06-15" in got["text"]
    (lic / "new.alf").write_text("Product=Altium Designer\nSubscription End Date: 31-Mar-2027\n", encoding="utf-8")
    got = hw_env.altium_license([lic], "2026-12-08")
    assert (got["state"], got["type"], got["expiry"]) == ("licensed", "standalone", "2027-03-31") and len(got["files"]) == 2
    (lic / "od.alf").write_text("On-Demand licence, perpetual", encoding="utf-8")
    assert hw_env.altium_license([lic], "2026-12-08")["expiry"] == ""                     # a perpetual one: no end date
    assert hw_env.altium_license([tmp_path / "nope"], "2026-12-08")["state"] == "managed by Altium"


def test_check_pc_reads_altium_version_from_its_folder_and_its_licence(env, tmp_path, monkeypatch):
    p, _ws, _projects, svc = env
    ad = tmp_path / "PF" / "Altium" / "AD24"
    ad.mkdir(parents=True)
    (ad / "X2.EXE").write_bytes(b"MZ")
    monkeypatch.setattr(ide_detect, "_bases", lambda: {"pf": [str(tmp_path / "PF")], "drive": [], "home": []})
    monkeypatch.setattr(ide_detect, "_file_version", lambda exe: "")                    # no version stamped in the test file
    monkeypatch.setattr(hw_env, "_python_facts", lambda: {"python": "3.11.9", "pyvisa": "", "resources": [], "visaError": ""})
    lic = tmp_path / "ProgramData" / "Altium" / "Licenses"
    lic.mkdir(parents=True)
    (lic / "site.alf").write_text("Expiry Date: 2099-01-31", encoding="utf-8")
    monkeypatch.setenv("PROGRAMDATA", str(tmp_path / "ProgramData"))
    svc.save(p.id, {"edaTool": "altium"})
    v = svc.check_pc(p.id)
    alt = next(t for t in v["scan"]["tools"] if t["id"] == "altium")
    assert alt["status"] == "found" and alt["version"] == "24" and alt["versionFrom"] == "folder"
    assert alt["license"]["state"] == "licensed" and alt["license"]["expiry"] == "2099-01-31"
    assert any(c["level"] == "ok" and "Altium Designer licence: Licensed" in c["text"] for c in v["checks"])
    # the version stamped in X2.EXE wins over the folder name
    monkeypatch.setattr(ide_detect, "_file_version", lambda exe: "24.1.2")
    assert next(t for t in svc.check_pc(p.id)["scan"]["tools"] if t["id"] == "altium")["version"] == "24.1.2"
    # a licence that cannot be read never fails the check
    monkeypatch.setattr(hw_env, "altium_license", lambda: 1 / 0)
    assert next(t for t in svc.check_pc(p.id)["scan"]["tools"] if t["id"] == "altium")["license"]["state"] == "unknown"
