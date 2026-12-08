"""Check this PC: K-Stack, IDEs and compilers are found wherever they are installed."""
import json
import subprocess
from pathlib import Path

import pytest

from app.services import tool_scan

ROOT = Path(__file__).resolve().parents[2]

FOUND = {"computer": "PC-7", "at": "2026-12-07T10:00:00", "complete": True, "tools": [
    {"kind": "kstack", "id": "kstack", "label": "K-Stack", "path": "C:\\Program Files\\KSTACK Configurator\\KStackConfigurator.exe", "version": "2.0.41"},
    {"kind": "platform", "id": "s32ds", "label": "NXP S32 Design Studio", "path": "C:\\NXP\\S32DS.3.5\\eclipse\\s32ds.exe", "version": "3.5"},
    {"kind": "compiler", "id": "TASKING", "label": "TASKING", "path": "C:\\Tasking\\ctc\\bin\\cctc.exe", "version": None},
    {"kind": "virus", "path": "C:\\x.exe"},
]}


def _touch(p):
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_bytes(b"")


class _Done:
    def __init__(self, stdout="", returncode=0):
        self.stdout, self.returncode = stdout, returncode


def test_walk_finds_kstack_ides_and_compilers(tmp_path):
    _touch(tmp_path / "Program Files" / "KSTACK Configurator" / "kstackconfigurator.exe")
    _touch(tmp_path / "Program Files" / "KSTACK Configurator" / "unins000.exe")
    _touch(tmp_path / "Infineon" / "AURIX-Studio-1.10.6" / "AURIX-Studio.exe")
    _touch(tmp_path / "Infineon" / "AURIX-Studio-1.10.6" / "tools" / "Compilers" / "tricore-gcc11" / "bin" / "tricore-elf-gcc.exe")
    _touch(tmp_path / "NXP" / "S32DS.3.5" / "eclipse" / "s32ds.exe")
    _touch(tmp_path / "Windows" / "System32" / "s32ds.exe")                 # system folders are not searched
    _touch(tmp_path / "a" / "b" / "c" / "d" / "e" / "f" / "g" / "h" / "s32ds.exe")   # too deep to be an installation
    out = tool_scan.scan([str(tmp_path)])
    got = {(t["kind"], t["id"]): t for t in out["tools"]}
    assert len(out["tools"]) == 4 and out["complete"]
    assert got[("kstack", "kstack")]["path"].endswith("kstackconfigurator.exe")
    assert got[("platform", "aurix")]["version"] == "1.10.6"
    assert got[("platform", "s32ds")]["version"] == "3.5"
    assert got[("compiler", "GCC (TriCore)")]["label"] == "GCC (TriCore)"
    assert tool_scan.load(tmp_path) is None
    tool_scan.save(tmp_path, out)
    assert tool_scan.load(tmp_path)["tools"] == out["tools"]


def test_powershell_scan_reads_registry_install_folders_and_path():
    ps = tool_scan.ps_script()
    assert "\n" not in ps.replace("\r\n", "")                                  # CRLF: a Windows script
    for key in ("HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*",
                "HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*",
                "HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*"):
        assert key in ps
    assert "InstallLocation" in ps and "DisplayIcon" in ps and "DisplayVersion" in ps
    for folder in ("'Infineon'", "'HighTec'", "'Tasking'", "'NXP'", "'Renesas'", "'ST'", "'Program Files'", "'Program Files (x86)'"):
        assert folder in ps
    assert "DriveType -ne 'Fixed'" in ps and "& where.exe $exe" in ps
    assert "'s32ds.exe' = 'platform|s32ds|" in ps and "'cctc.exe' = 'compiler|TASKING|TASKING'" in ps
    assert "'tricore-gcc.exe' = 'compiler|GCC (TriCore)|" in ps and "'ccrh.exe' = 'compiler|CC-RH|CC-RH'" in ps
    assert "ConvertTo-Json" in ps and "__" not in ps.replace("__pycache__", "")
    low = ps.lower()
    assert "http" not in low and "invoke-webrequest" not in low and "remove-item" not in low and "set-item" not in low


def test_the_script_installed_beside_the_agent_is_the_generated_one():
    """tools/Scan-ECU-Tools.ps1 (copied beside the K-Stack agent by setup-kstack-agent.bat) never drifts."""
    on_disk = (ROOT / "tools" / "Scan-ECU-Tools.ps1").read_bytes().decode("utf-8-sig")
    # line endings depend on the checkout (git stores the file with LF; PowerShell runs either), the content must match
    same = on_disk.replace("\r\n", "\n") == tool_scan.ps_script().replace("\r\n", "\n")
    assert same, "regenerate tools/Scan-ECU-Tools.ps1 from tool_scan.ps_script()"
    assert "Scan-ECU-Tools.ps1" in (ROOT / "tools" / "setup-kstack-agent.bat").read_text(encoding="utf-8")


def test_run_script_runs_powershell_and_reads_its_list():
    seen = {}

    def run(cmd, **kw):
        seen["cmd"], seen["kw"] = cmd, kw
        seen["script"] = Path(cmd[-1]).read_bytes().decode("utf-8-sig")
        return _Done("\ufeff" + json.dumps(FOUND))

    out = tool_scan.run_script(30, run=run)
    assert seen["cmd"][:2] == ["powershell", "-NoProfile"] and "-File" in seen["cmd"]
    assert seen["script"] == tool_scan.ps_script() and seen["kw"]["timeout"] == 30
    assert not Path(seen["cmd"][-1]).exists()                              # the temporary script is removed
    assert [t["kind"] for t in out["tools"]] == ["kstack", "platform", "compiler"]   # unknown kinds dropped
    assert out["tools"][2]["version"] == "" and out["computer"] == "PC-7" and out["complete"]


def _raise(e):
    raise e


@pytest.mark.parametrize("run", [
    lambda cmd, **kw: _Done("", 1),
    lambda cmd, **kw: _Done("not json"),
    lambda cmd, **kw: _Done(json.dumps({"no": "tools"})),
    lambda cmd, **kw: _raise(FileNotFoundError("powershell")),
    lambda cmd, **kw: _raise(subprocess.TimeoutExpired(cmd, 1)),
])
def test_run_script_gives_none_when_the_scan_fails(run):
    assert tool_scan.run_script(1, run=run) is None


def test_scan_on_windows_uses_the_powershell_scan_and_falls_back_to_walking(monkeypatch):
    monkeypatch.setattr(tool_scan.platform, "system", lambda: "Windows")
    monkeypatch.setattr(tool_scan, "run_script", lambda budget: tool_scan.parse(json.dumps(FOUND)))
    monkeypatch.setattr(tool_scan, "walk", lambda roots=None, budget_s=0: pytest.fail("no walk when the script worked"))
    assert len(tool_scan.scan()["tools"]) == 3
    monkeypatch.setattr(tool_scan, "run_script", lambda budget: None)
    monkeypatch.setattr(tool_scan, "walk", lambda roots=None, budget_s=0: {"computer": "", "at": "", "complete": True, "tools": []})
    assert tool_scan.scan()["tools"] == []


def test_scan_endpoint_runs_the_scan_and_serves_the_script(tmp_path, monkeypatch):
    from fastapi.testclient import TestClient

    from app.api import workspace as ws_api
    from app.main import app
    from app.services import ide_knowledge
    from app.services.project_service import ProjectService
    from app.services.workspace_service import WorkspaceService
    from app.store.file_store import FileStore

    monkeypatch.setattr(ide_knowledge, "_dir", lambda: tmp_path / "no_ide_scan")
    monkeypatch.delenv("ECU_HOSTED", raising=False)
    monkeypatch.setattr(tool_scan.platform, "system", lambda: "Windows")       # the Windows calls are mocked
    calls = []

    def run(cmd, **kw):
        calls.append(cmd)
        return _Done(json.dumps(FOUND))

    monkeypatch.setattr(tool_scan.subprocess, "run", run)
    projects = ProjectService(store=FileStore(data_dir=tmp_path / "data"))
    app.dependency_overrides[ws_api.get_service] = lambda: WorkspaceService(project_service=projects)
    try:
        c = TestClient(app)
        r = c.post("/api/workspace/scan-tools")
        assert r.status_code == 200, r.text
        assert len(calls) == 1 and calls[0][0] == "powershell"
        scanned = r.json()["scanned"]
        assert scanned["computer"] == "PC-7" and len(scanned["tools"]) == 3
        assert json.loads((tmp_path / "data" / "_tools" / "found.json").read_text(encoding="utf-8"))["tools"] == scanned["tools"]
        s = c.get("/api/workspace/scan-tools.ps1")
        assert s.status_code == 200 and s.text == tool_scan.ps_script()
        assert "Scan-ECU-Tools.ps1" in s.headers["content-disposition"]
        # the checker download and the folder-search list are gone
        assert c.get("/api/workspace/find-tools.bat").status_code in (404, 405)
        assert c.get("/api/workspace/tool-names").status_code in (404, 405)
        # an agent without the scan: Check-this-PC.bat writes the scan to Downloads\ECU-Tools.json for the page
        b = c.get("/api/workspace/check-this-pc.bat")
        assert b.status_code == 200 and "Check-this-PC.bat" in b.headers["content-disposition"]
        head = b.text[: len(b.text) - len(tool_scan.ps_script())]
        assert b.text.endswith(tool_scan.ps_script()) and "\r\n" in head and "\n" not in head.replace("\r\n", "")
        assert "Downloads\\ECU-Tools.json" in head and '-ExecutionPolicy Bypass -File "%PS1%" > "%OUT%"' in head
        # the hosted site cannot see the PC: the agent on the PC scans it
        monkeypatch.setenv("ECU_HOSTED", "1")
        r = c.post("/api/workspace/scan-tools")
        assert r.status_code == 400 and "KStack Local Agent" in r.text
    finally:
        app.dependency_overrides.clear()
