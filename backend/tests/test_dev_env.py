"""Development Environment Setup (Software Design): one place for the project directory, K-Stack and its
version, the IDE workspace and the compiler and its version; every change is recorded."""
from __future__ import annotations

import pytest

from app.services import ide_detect, ide_state

NO_BASES = {"pf": [], "drive": [], "home": []}


@pytest.fixture()
def env(tmp_path, monkeypatch):
    from app.models.ecu_select import CanChannel, HardwareSetup
    from app.models.workspace import CreateWorkspaceRequest
    from app.services import ide_knowledge
    from app.services.dev_env import DevEnvService
    from app.services.ecu_select_service import EcuSelectService
    from app.services.project_service import ProjectService
    from app.services.workspace_service import WorkspaceService
    from app.store.file_store import FileStore

    monkeypatch.setattr(ide_knowledge, "_dir", lambda: tmp_path / "no_ide_scan")
    monkeypatch.setattr(ide_detect, "registry_entries", lambda: [])
    monkeypatch.setattr(ide_detect, "_bases", lambda: NO_BASES)
    monkeypatch.delenv("KSTACK_ROOT", raising=False)
    monkeypatch.delenv("ECU_HOSTED", raising=False)
    monkeypatch.setattr(ide_detect, "kstack_root", lambda data_dir: str(tmp_path / "KStack"))
    projects = ProjectService(store=FileStore(data_dir=tmp_path / "data"))
    sel, ws = EcuSelectService(project_service=projects), WorkspaceService(project_service=projects)
    p = projects.create("Truck ABS")
    no = next(e.no for e in sel.catalog() if "ABS ECU" in e.name)
    sel.confirm(p.id, no, None, None, HardwareSetup(canChannels=[CanChannel(name="Vehicle", bitrate="500 kbit/s")]))
    ws.create(p.id, CreateWorkspaceRequest(location=str(tmp_path / "store"), platformId="s32ds",
                                           workspaceVersion="3.5", compiler="ARM GCC", compilerVersion="10.2"))
    return p, ws, projects, DevEnvService(ws)


def _installed(tmp_path, monkeypatch, version="3.5", tc_version="10.2.0"):
    inst = ide_detect.installations(tmp_path / "data")
    for i in inst["ides"]:
        if i["id"] == "s32ds":
            i.update(found=True, status="ok", version=version, path="C:/NXP/S32DS.3.5/eclipse/s32ds.exe")
            for t in i["toolchains"]:
                t.update(found=True, status="ok", version=tc_version, path="C:/NXP/gcc/bin/arm-none-eabi-gcc.exe")
    monkeypatch.setattr(ide_detect, "installations", lambda data_dir: inst)


def test_view_shows_the_folders_the_tools_and_what_is_missing(env, monkeypatch):
    p, ws, _projects, svc = env
    v = svc.view(p.id)
    assert v["created"] and v["projectName"] == "Truck ABS"
    assert [f["name"] for f in v["project"]["folders"]] == ["01_User_Data", "02_KStack", "03_Workspace", "04_AI_Data"]
    assert all(f["exists"] for f in v["project"]["folders"]) and v["project"]["root"]
    s = v["settings"]
    assert (s["ide"], s["toolchain"], s["configuration"], s["ideVersion"], s["compilerVersion"]) == ("s32ds", "arm-gcc", "Debug", "3.5", "10.2")
    assert {i["id"] for i in v["ides"]} == {"aurix", "s32ds", "e2studio", "mplab", "cmake"}
    s32 = next(i for i in v["ides"] if i["id"] == "s32ds")
    assert s32["rangeText"] == "3.5 or later" and s32["toolchains"][0]["label"] == "ARM GCC"
    texts = [c["text"] for c in v["checks"]]
    assert any(c["level"] == "error" and "S32 Design Studio is not installed" in c["text"] for c in v["checks"])
    assert any("four folders are in place" in t for t in texts)
    assert any("No K-Stack program chosen" in t for t in texts)
    assert any("Apply to project" in t for t in texts)              # the IDE project was not made from here yet
    assert v["record"]["id"] == "" and v["record"]["history"] == []
    # the hosted site runs K-Stack through the agent on the engineer's PC: no program path needed (KARNEX, 2026-12-09)
    monkeypatch.setenv("ECU_HOSTED", "1")
    texts = [c["text"] for c in svc.view(p.id)["checks"]]
    assert not any("No K-Stack program chosen" in t for t in texts)
    assert any("start the agent so its version is recorded" in t for t in texts)
    svc.save(p.id, {"kstackVersion": "2.0.50.0"})
    checks = {c["text"]: c["level"] for c in svc.view(p.id)["checks"]}
    assert checks["K-Stack 2.0.50.0 runs through the KStack Local Agent on your PC: no program path is needed on this site."] == "ok"


def test_save_keeps_the_values_where_the_studio_reads_them_and_records_each_change(env, tmp_path, monkeypatch):
    p, ws, _projects, svc = env
    _installed(tmp_path, monkeypatch, version="3.5")
    kexe = tmp_path / "KSTACK" / "KstackConfigurator.exe"
    kexe.parent.mkdir()
    kexe.write_bytes(b"MZ")
    v = svc.save(p.id, {"kstackExe": f'"{kexe}"', "kstackVersion": "2.0.50", "ideVersion": "3.6",
                        "configuration": "Release", "sipPath": "C:/NXP/SDK", "ide": None}, by="Asha")
    w = ws.get(p.id)
    assert w.kstackExe == str(kexe) and w.toolchain["kstackVersion"] == "2.0.50" and w.toolchain["workspaceVersion"] == "3.6"
    assert w.toolchain["sipPath"] == "C:/NXP/SDK" and w.toolchain["compiler"] == "ARM GCC"
    assert ide_state.load(tmp_path / "data", p.id)["configuration"] == "Release"
    rec = v["record"]
    assert rec["id"] == "ENV-01" and len(rec["short"]) == 8 and "K-Stack 2.0.50" in rec["text"] and "S32 Design Studio 3.6" in rec["text"]
    h = rec["history"][0]
    assert h["id"] == "ENV-01" and h["by"] == "Asha"
    assert {c["field"]: (c["old"], c["new"]) for c in h["changes"]} == {
        "kstackExe": ("", str(kexe)), "kstackVersion": ("", "2.0.50"), "ideVersion": ("3.5", "3.6"),
        "configuration": ("Debug", "Release"), "sipPath": ("", "C:/NXP/SDK")}
    checks = v["checks"]
    assert any(c["level"] == "ok" and c["text"].startswith("K-Stack 2.0.50") for c in checks)
    assert any(c["level"] == "ok" and "S32 Design Studio 3.5 is installed and supported" in c["text"] for c in checks)
    assert any(c["level"] == "warn" and "You chose S32 Design Studio 3.6, but 3.5 is installed" in c["text"] for c in checks)
    assert not any("You chose ARM GCC" in c["text"] for c in checks)           # 10.2 is 10.2.0
    # nothing changed: no new entry
    assert len(svc.save(p.id, {"configuration": "Release"})["record"]["history"]) == 1


def test_changing_the_ide_changes_the_build_and_the_ide_project_platform(env, tmp_path):
    from app.services.dev_env import DevEnvError

    p, ws, _projects, svc = env
    v = svc.save(p.id, {"ide": "aurix"})
    assert v["settings"]["ide"] == "aurix" and v["settings"]["toolchain"] == "tasking"     # its first compiler
    assert ws.get(p.id).platformId == "aurix" and ws.get(p.id).toolchain["compiler"] == "TASKING VX"
    v = svc.save(p.id, {"toolchain": "aurix-gcc", "compilerVersion": "11.3"})
    assert v["settings"]["toolchain"] == "aurix-gcc" and v["record"]["id"] == "ENV-02"
    v = svc.save(p.id, {"ide": "cmake", "toolchain": "arm-gcc"})
    assert ws.get(p.id).platformId == "" and v["settings"]["toolchain"] == "arm-gcc"
    with pytest.raises(DevEnvError):
        svc.save(p.id, {"ide": "s32ds", "toolchain": "tasking"})
    with pytest.raises(DevEnvError):
        svc.save(p.id, {"configuration": "Fast"})
    with pytest.raises(DevEnvError):
        svc.save(p.id, {"ide": "vscode"})
    # a change made elsewhere (the IDE page) shows as not saved here: ENV-03+
    from app.services.ide_workspace_service import IdeWorkspaceService
    IdeWorkspaceService(ws).set_settings(p.id, {"configuration": "Release"})
    assert svc.mark(p.id)["id"] == "ENV-03+"


def test_target_device_becomes_the_project_mcu(env):
    p, ws, _projects, svc = env
    v = svc.save(p.id, {"targetDevice": "S32K146"})
    assert ws.get(p.id).toolchain["targetDevice"] == "S32K146"
    assert ws.selections.get(p.id).mcu == "S32K146" and v["mcu"] == "S32K146"
    assert any(c["level"] == "ok" and "Target device S32K146" in c["text"] for c in v["checks"])


def test_project_without_a_folder(env, tmp_path):
    from app.services.dev_env import DevEnvError

    _p, ws, projects, svc = env
    q = projects.create("Door ECU")
    v = svc.view(q.id)
    assert not v["created"] and v["project"]["root"] == ""
    assert any(c["level"] == "error" and "Create project folder" in c["text"] for c in v["checks"])
    with pytest.raises(DevEnvError):
        svc.save(q.id, {"kstackVersion": "2.0.50"})
    with pytest.raises(DevEnvError):
        svc.apply(q.id)
    with pytest.raises(DevEnvError):
        svc.create_folder(q.id, "")
    v = svc.create_folder(q.id, str(tmp_path / "store2"))
    assert v["created"] and all(f["exists"] for f in v["project"]["folders"])


def test_api_and_apply(env, tmp_path):
    from fastapi.testclient import TestClient

    from app.api import dev_env as api
    from app.main import app
    from app.services.dev_env import DevEnvService

    p, ws, _projects, _svc = env
    app.dependency_overrides[api.get_service] = lambda: DevEnvService(ws)
    try:
        c = TestClient(app)
        r = c.get(f"/api/projects/{p.id}/dev-env")
        assert r.status_code == 200 and r.json()["settings"]["ide"] == "s32ds"
        r = c.put(f"/api/projects/{p.id}/dev-env", json={"compilerVersion": "13.3.1", "kstackVersion": "2.0.50"})
        assert r.status_code == 200 and r.json()["record"]["history"][0]["changes"][0]["field"] == "kstackVersion"
        assert c.put(f"/api/projects/{p.id}/dev-env", json={"toolchain": "tasking"}).status_code == 409
        r = c.post(f"/api/projects/{p.id}/dev-env/apply")
        assert r.status_code == 200, r.text
        body = r.json()
        assert body["steps"][0].startswith("K-Stack project") and body["workspaceAt"]
        assert any("IDE project last updated" in x["text"] for x in body["checks"])
        assert c.get("/api/projects/missing/dev-env").status_code == 404
    finally:
        app.dependency_overrides.clear()


def test_release_notes_name_the_environment():
    from app.services.release_service import _env_text

    assert _env_text(None).startswith("not recorded")
    assert _env_text({"id": "ENV-02", "text": "K-Stack 2.0.50 · ARM GCC 10.2", "short": "7f3a12c2"}) == \
        "ENV-02 · K-Stack 2.0.50 · ARM GCC 10.2 · fingerprint 7f3a12c2"


def test_set_once_then_changed_later(env, tmp_path):
    """Set up once per project (KARNEX 2026-12-08): configured from the first save, Apply or Confirm, or when the
    project folder was made with its tools stated; IDE & Workspace and Build wait for it."""
    from app.models.workspace import CreateWorkspaceRequest
    from app.services.dev_env import DevEnvError

    p, ws, projects, svc = env
    # the fixture's project folder was made with the tool versions stated: configured with the project
    st = svc.status(p.id)
    assert st["configured"] and st["how"] == "project"
    # a project whose folder was made without any tool: not configured until confirmed or saved
    q = projects.create("Seat ECU")
    assert not svc.status(q.id)["configured"]
    with pytest.raises(DevEnvError):
        svc.confirm(q.id)
    ws.create(q.id, CreateWorkspaceRequest(location=str(tmp_path / "store3")))
    v = svc.view(q.id)
    assert v["created"] and not v["configured"]["configured"]
    v = svc.confirm(q.id, by="Asha")
    assert v["configured"]["configured"] and v["configured"]["how"] == "here" and v["configured"]["by"] == "Asha"
    at = v["configured"]["at"]
    # changed later: still configured from the first time, the change recorded
    v = svc.save(q.id, {"configuration": "Release"}, by="Ravi")
    assert v["configured"]["at"] == at and v["record"]["history"][0]["by"] == "Ravi"
    # a first save configures it too
    r = projects.create("Mirror ECU")
    ws.create(r.id, CreateWorkspaceRequest(location=str(tmp_path / "store4")))
    assert svc.save(r.id, {"kstackVersion": "2.0.50"})["configured"]["configured"]


def test_status_api(env, tmp_path):
    from fastapi.testclient import TestClient

    from app.api import dev_env as api
    from app.main import app
    from app.models.workspace import CreateWorkspaceRequest
    from app.services.dev_env import DevEnvService

    _p, ws, projects, _svc = env
    q = projects.create("Seat ECU")
    app.dependency_overrides[api.get_service] = lambda: DevEnvService(ws)
    try:
        c = TestClient(app)
        assert c.get(f"/api/projects/{q.id}/dev-env/status").json()["configured"] is False
        assert c.post(f"/api/projects/{q.id}/dev-env/confirm").status_code == 409
        ws.create(q.id, CreateWorkspaceRequest(location=str(tmp_path / "store5")))
        assert c.post(f"/api/projects/{q.id}/dev-env/confirm").json()["configured"]["configured"] is True
        assert c.get(f"/api/projects/{q.id}/dev-env/status").json()["configured"] is True
        assert c.get("/api/projects/missing/dev-env/status").status_code == 404
    finally:
        app.dependency_overrides.clear()


def test_hosted_site_shows_the_workspace_folder_under_the_project_folder_on_the_pc(monkeypatch, tmp_path):
    """KARNEX 2026-12-09 screenshot: the IDE workspace folder read /data/projects/<id>/files/BYD_VCU/03_Workspace."""
    from types import SimpleNamespace

    from app.services.dev_env import DevEnvService
    root = tmp_path / "files" / "BYD_VCU"
    ws = SimpleNamespace(root=str(root), workspace=str(root / "03_Workspace"), clientRoot="D:\\KARNEX AI\\VCU\\BYD_VCU")
    monkeypatch.setenv("ECU_HOSTED", "1")
    assert DevEnvService._workspace_shown(ws) == "D:\\KARNEX AI\\VCU\\BYD_VCU\\03_Workspace"
    monkeypatch.delenv("ECU_HOSTED")
    assert DevEnvService._workspace_shown(ws) == str(root / "03_Workspace")
