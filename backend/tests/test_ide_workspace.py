"""IDE Workspace & Build tab: detection, BSW modules and licences, required modules, project files,
include paths and the build."""
from __future__ import annotations

import datetime as dt
import json
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest

from app.services import bsw_licenses, bsw_modules, ide_build, ide_detect, ide_files, ide_state

NO_BASES = {"pf": [], "drive": [], "home": []}


def _exe(path: Path) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(b"MZ")
    return path


# ------------------------------------------------------------------ phase 1: detection
def test_versions_and_ranges():
    assert ide_detect.parse_version("6.3r1") == (6, 3, 1)
    assert ide_detect.parse_version("2024-10") == (2024, 10)
    assert ide_detect.parse_version("AURIX Studio v1.10.6") == (1, 10, 6)
    assert ide_detect.check_range("1.10.6", {"min": "1.9", "max": "1.10"}) == "ok"
    assert ide_detect.check_range("1.11", {"min": "1.9", "max": "1.10"}) == "new"
    assert ide_detect.check_range("3.4", {"min": "3.5"}) == "old"
    assert ide_detect.check_range("", {"min": "3.5"}) == "unknown"
    assert ide_detect.range_text({"min": "1.9", "max": "1.10"}) == "1.9 – 1.10"
    assert ide_detect.range_text({"min": "2024-07"}) == "2024-07 or later"
    sup = ide_detect.support()
    assert "TODO" in sup["_todo"] and {i["id"] for i in sup["ides"]} == {"aurix", "s32ds", "e2studio", "mplab", "cmake"}


def test_scan_reads_registry_folders_and_user_paths(tmp_path):
    aurix = tmp_path / "Infineon" / "AURIX-Studio-1.10.6"
    _exe(aurix / "AURIX-Studio.exe")
    _exe(aurix / "tools" / "Compilers" / "tricore-gcc11" / "bin" / "tricore-elf-gcc.exe")
    tasking = tmp_path / "TASKING" / "TriCore v6.3r1" / "ctc"
    _exe(tasking / "bin" / "cctc.exe")
    s32 = tmp_path / "NXP" / "S32DS.3.4"
    _exe(s32 / "eclipse" / "s32ds.exe")
    reg = [{"name": "AURIX Development Studio", "version": "1.10.6", "location": str(aurix), "icon": ""},
           {"name": "TASKING VX-toolset for TriCore v6.3r1", "version": "6.3r1", "location": str(tasking), "icon": ""},
           {"name": "S32 Design Studio for S32 Platform 3.4", "version": "3.4", "location": str(s32), "icon": ""}]
    data = tmp_path / "data"
    res = ide_detect.scan(data, registry=reg, run_versions=False, bases=NO_BASES)
    ides = {i["id"]: i for i in res["ides"]}
    a = ides["aurix"]
    assert a["found"] and a["version"] == "1.10.6" and a["status"] == "ok" and a["source"] == "registry"
    tcs = {t["id"]: t for t in a["toolchains"]}
    assert tcs["tasking"]["status"] == "ok" and tcs["tasking"]["version"] == "6.3r1"
    assert tcs["aurix-gcc"]["found"] and tcs["aurix-gcc"]["source"] == "inside the IDE"
    assert ides["s32ds"]["status"] == "old" and ides["s32ds"]["rangeText"] == "3.5 or later"
    assert ides["mplab"]["status"] == "missing"
    assert ide_detect.blockers(res, "aurix", "tasking") == []
    why = ide_detect.blockers(res, "s32ds", "arm-gcc")
    assert any("older than the supported range (3.5 or later)" in w for w in why) and any("ARM GCC" in w for w in why)
    # the saved scan is what the page reads
    assert ide_detect.installations(data)["ides"][0]["id"] == "aurix"
    # Set path: a folder with the program; kept for the next scans
    mplab = tmp_path / "mine" / "v6.25" / "mplab_platform" / "bin"
    _exe(mplab / "mplab_ide64.exe")
    import app.services.ide_detect as d
    real_scan = d.scan
    d_scan_calls = []

    def fake_scan(data_dir, **kw):
        d_scan_calls.append(1)
        return real_scan(data_dir, registry=reg, run_versions=False, bases=NO_BASES)
    d.scan = fake_scan
    try:
        res = ide_detect.set_path(data, "mplab", str(mplab))
        m = next(i for i in res["ides"] if i["id"] == "mplab")
        assert m["found"] and m["source"] == "set by you" and m["version"] == "6.25" and m["status"] == "ok"
        assert json.loads((data / "_tools" / "ide_paths.json").read_text())["mplab"] == str(mplab)
        with pytest.raises(ide_detect.PathError):
            ide_detect.set_path(data, "mplab", str(tmp_path / "nowhere"))
        with pytest.raises(ide_detect.PathError):
            ide_detect.set_path(data, "nope", str(mplab))
    finally:
        d.scan = real_scan


def test_installations_api(tmp_path, monkeypatch):
    from fastapi.testclient import TestClient

    from app.api import ide as ide_api
    from app.main import app
    from app.services.ide_workspace_service import IdeWorkspaceService

    class Svc(IdeWorkspaceService):
        def __init__(self):
            self.data_dir = tmp_path

    monkeypatch.setattr(ide_detect, "registry_entries", lambda: [])
    monkeypatch.setattr(ide_detect, "_bases", lambda: NO_BASES)
    app.dependency_overrides[ide_api.get_service] = Svc
    try:
        c = TestClient(app)
        r = c.post("/api/ide/installations/scan")
        assert r.status_code == 200 and {i["id"] for i in r.json()["ides"]} >= {"aurix", "s32ds", "e2studio", "mplab"}
        assert c.get("/api/ide/installations").json()["ides"][0]["id"] == "aurix"
        assert c.put("/api/ide/path", json={"id": "aurix", "path": str(tmp_path / "x")}).status_code == 400
    finally:
        app.dependency_overrides.clear()


# ------------------------------------------------------------------ phase 2: licences, versions, dependencies
NOW = dt.datetime(2026, 12, 7, 8, 0, tzinfo=dt.timezone.utc)


def test_licence_states_and_grace_period():
    mods = ["Port", "Adc"]
    v = bsw_licenses.view(None, mods, now=NOW)
    assert v["server"]["state"] == "unchecked" and v["modules"]["Port"]["state"] == "unknown"
    stored = bsw_licenses.record(None, {"reached": True, "product": {"valid": True, "status": "Licensed", "headline": "Pro"}},
                                 now=NOW)
    v = bsw_licenses.view(stored, mods, now=NOW)
    assert v["server"]["state"] == "online" and v["modules"]["Adc"]["state"] == "licensed"
    # per-module answer wins: Adc in evaluation, 12 days left
    stored = bsw_licenses.record(stored, {"reached": True, "product": {"valid": True, "status": "Licensed"},
                                          "modules": {"Adc": {"state": "evaluation", "daysLeft": 12}}}, now=NOW)
    v = bsw_licenses.view(stored, mods, now=NOW)
    assert v["modules"]["Adc"] == {"state": "evaluation", "daysLeft": 12, "message": ""}
    assert v["modules"]["Port"]["state"] == "licensed"
    # offline: the last good check counts for the grace period, then not
    off = bsw_licenses.record(stored, {"reached": False}, now=NOW + dt.timedelta(hours=10))
    v = bsw_licenses.view(off, mods, support={"licenseGraceHours": 72}, now=NOW + dt.timedelta(hours=10))
    assert v["server"]["state"] == "grace" and v["modules"]["Adc"]["state"] == "evaluation"
    v = bsw_licenses.view(off, mods, support={"licenseGraceHours": 72}, now=NOW + dt.timedelta(hours=80))
    assert v["server"]["state"] == "offline" and v["modules"]["Port"]["state"] == "unknown"
    # a trial licence for the whole PC, and no licence
    trial = bsw_licenses.record(None, {"product": {"valid": True, "edition": "Evaluation", "remaining": "5 days"}}, now=NOW)
    assert bsw_licenses.view(trial, ["Dio"], now=NOW)["modules"]["Dio"]["daysLeft"] == 5
    none = bsw_licenses.record(None, {"product": {"valid": False, "message": "No licence"}}, now=NOW)
    assert bsw_licenses.view(none, ["Dio"], now=NOW)["modules"]["Dio"] == {"state": "not-licensed", "daysLeft": None, "message": "No licence"}


def test_grace_period_is_configurable(monkeypatch):
    monkeypatch.setenv("KARNEX_LICENSE_GRACE_HOURS", "1")
    assert bsw_licenses.grace_hours({"licenseGraceHours": 72}) == 1.0


def _header(folder: Path, module: str, sw: str, ar: str = "4.4.0", cfg: bool = False) -> None:
    up = module.upper() + ("_CFG" if cfg else "")
    a, b, c = sw.split(".")
    x, y, z = ar.split(".")
    folder.mkdir(parents=True, exist_ok=True)
    (folder / f"{module}{'_Cfg' if cfg else ''}.h").write_text(
        f"#define {up}_SW_MAJOR_VERSION ({a}U)\n#define {up}_SW_MINOR_VERSION {b}U\n#define {up}_SW_PATCH_VERSION {c}\n"
        f"#define {up}_AR_RELEASE_MAJOR_VERSION {x}\n#define {up}_AR_RELEASE_MINOR_VERSION {y}\n#define {up}_AR_RELEASE_REVISION_VERSION {z}\n")


def test_version_check_static_against_generated(tmp_path):
    _header(tmp_path / "static" / "Adc" / "inc", "Adc", "2.4.0")
    _header(tmp_path / "gen" / "Adc", "Adc", "2.4.1", cfg=True)
    s = bsw_modules.read_version(tmp_path / "static" / "Adc", "Adc")
    g = bsw_modules.read_version(tmp_path / "gen" / "Adc", "Adc")
    assert s["sw"] == [2, 4, 0] and g["sw"] == [2, 4, 1] and s["ar"] == [4, 4, 0]
    assert bsw_modules.version_check("Adc", s, g) == {"status": "warn", "text": "Generator is 2.4.1"}
    assert bsw_modules.version_check("Adc", s, {"sw": [3, 0, 0], "ar": [4, 4, 0]})["status"] == "error"
    bad = bsw_modules.version_check("Adc", s, {"sw": [2, 4, 0], "ar": [4, 6, 0]})
    assert bad["status"] == "error" and "Adc" in bad["text"] and "AUTOSAR" in bad["text"]
    assert bsw_modules.version_check("Adc", s, s)["text"] == "Matches generator"


# ------------------------------------------------------------------ phase 3: required modules
def _sel(*signals, mcu="Infineon AURIX TC375", can=0):
    return SimpleNamespace(mcu=mcu, hardware=SimpleNamespace(
        signals=[SimpleNamespace(kind=k, name=n) for k, n in signals], canChannels=[], linChannels=[], peripherals=[]),
        requirement=SimpleNamespace(**{f: 0 for f in bsw_modules._REQ_FIELDS}, **({"can": can} if can else {})) if False
        else SimpleNamespace(**{**{f: 0 for f in bsw_modules._REQ_FIELDS}, "can": can}))


def _good_licence(state):
    state["license"] = bsw_licenses.record(None, {"product": {"valid": True, "status": "Licensed"}})
    return state


def test_required_modules_follow_the_signals():
    sel = _sel(("ai", "HW_KL30_Volt"), ("pwmOut", "PWM_OUT_M1"), ("di", "DI_Ign"), ("wss", "WSS_FL"), can=2)
    rows = {r["name"]: r for r in bsw_modules.required(sel, [], ide_state.load(Path("/nonexistent-x"), "p"))}
    assert set(bsw_modules.BASE) <= set(rows)
    assert {"Adc", "Pwm", "Icu", "IoHwAb", "Can", "CanIf", "PduR", "Com"} <= set(rows)
    assert rows["Adc"]["reasons"] == ["analog input: HW_KL30_Volt"]
    assert any("PWM outputs" in r for r in rows["Mcu"]["reasons"]) and rows["Mcu"]["origin"] == "base"
    assert rows["Can"]["reasons"] == ["CAN bus: 2 × CAN bus"]
    assert bsw_modules.dynamic_deps(sel, []) == {"IoHwAb": ["Adc", "Pwm", "Icu"]}


def test_modules_overview_blocks_on_licence_provider_dependency_and_version(tmp_path):
    root = tmp_path / "kstack"
    for m in ("Port", "Dio", "Adc", "IoHwAb", "Mcu"):
        _header(root / "BSW" / m / "inc", m, "2.4.1")
    gen = tmp_path / "proj" / "gen"
    for m in ("Port", "Dio", "IoHwAb", "Mcu"):
        _header(gen / m, m, "2.4.1", cfg=True)
    _header(gen / "Adc", "Adc", "3.0.0", cfg=True)                 # major differs from the static 2.4.1
    sel = _sel(("ai", "HW_APS1_Volt"), ("di", "DI_Ign"), ("kline", "KL_Diag"))
    state = _good_licence(ide_state.load(tmp_path / "d", "p"))
    state["catalog"] = {"modules": ["Mcu", "Port", "Dio", "Adc", "IoHwAb", "Det", "EcuM"], "projectModules": ["Mcu", "Port", "Dio", "Adc", "Wdg"]}
    sup = ide_detect.support()

    def ov():
        return bsw_modules.overview(sel=sel, plan=[], state=state, support=sup, kstack_root=str(root),
                                    gen_root=str(gen), proj=tmp_path / "proj")
    o = ov()
    rows = {r["name"]: r for r in o["modules"]}
    assert rows["Port"]["static"]["shown"] == "$KSTACK_ROOT/BSW/Port" and rows["Port"]["static"]["version"] == "2.4.1"
    assert rows["Port"]["versionCheck"]["status"] == "ok" and rows["Port"]["config"]["shown"] == "gen/Port"
    assert rows["KLine"]["where"] == "outside" and not rows["KLine"]["inBuild"]
    kinds = {(b["module"], b["kind"]) for b in o["blockers"]}
    assert ("Adc", "version") in kinds and ("KLine", "provider") in kinds
    assert any(m["kind"] == "remove" and m["module"] == "Wdg" for m in o["mismatches"])     # in K-Stack, no channels
    assert any(m["kind"] == "sync" and m["module"] == "IoHwAb" for m in o["mismatches"])    # required, not in K-Stack
    assert o["kstackModules"] == ["Adc", "Det", "Dio", "EcuM", "IoHwAb", "Mcu", "Port"]
    # Adc not licensed: IoHwAb (which reads the analog input) cannot build either
    _header(gen / "Adc", "Adc", "2.4.1", cfg=True)
    state["license"] = bsw_licenses.record(None, {"product": {"valid": True}, "modules": {"Adc": {"state": "not-licensed"}}})
    state["modules"]["providers"]["KLine"] = {"kind": "cdd"}
    o = ov()
    texts = [b["text"] for b in o["blockers"]]
    assert "Adc is not licensed: request a licence or remove it." in texts
    assert "IoHwAb needs Adc, which is not licensed or has no provider." in texts
    assert {r["name"]: r for r in o["modules"]}["Adc"]["where"] == "not-licensed"
    # removed by the engineer: the analog signal still needs it
    state["license"] = bsw_licenses.record(None, {"product": {"valid": True}})
    state["modules"]["remove"] = ["Adc"]
    o = ov()
    assert any(m["kind"] == "add" and m["module"] == "Adc" for m in o["mismatches"])
    assert "IoHwAb needs Adc, which is not in the build. Add Adc." in [b["text"] for b in o["blockers"]]


def test_providers_for_modules_outside_kstack(tmp_path):
    proj = tmp_path / "P"
    w = bsw_modules.make_provider(proj, "Uart", "wrapper", "Infineon AURIX TC375")
    assert w["sdk"] == "iLLD" and (proj / "drivers" / "wrap_uart" / "Uart.h").is_file()
    assert "UART_SW_MAJOR_VERSION" in (proj / "drivers" / "wrap_uart" / "Uart.h").read_text()
    c = bsw_modules.make_provider(proj, "KLine", "cdd", "")
    assert c["folder"] == "drivers/cdd_kline" and "TODO" in (proj / "drivers/cdd_kline/Cdd_KLine.c").read_text()
    (proj / "drivers/cdd_kline/Cdd_KLine.c").write_text("/* mine */")
    bsw_modules.make_provider(proj, "KLine", "cdd", "")                  # never over the engineer's file
    assert (proj / "drivers/cdd_kline/Cdd_KLine.c").read_text() == "/* mine */"
    assert bsw_modules.write_cdd_hooks(proj, {"KLine": {"kind": "cdd"}}) == "drivers/Cdd_Init.c"
    assert "Cdd_KLine_Init();" in (proj / "drivers" / "Cdd_Init.c").read_text()
    assert bsw_modules.sdk_for("NXP S32K144") == "S32 SDK" and bsw_modules.sdk_for("RH850/F1K") == "FSP"


# ------------------------------------------------------------------ phase 4: files and include paths
def _aurix_project(proj: Path) -> None:
    from app.generate.ide_workspace import aurix_project

    a = aurix_project(proj.name, "TC375", ["include"])
    proj.mkdir(parents=True, exist_ok=True)
    (proj / ".project").write_text(a["project"])
    (proj / ".cproject").write_text(a["cproject"])


def test_tree_origins_and_file_rules(tmp_path):
    proj = tmp_path / "BCM"
    _aurix_project(proj)
    for f in ("src/app/main.c", "gen/Port/Port_Cfg.h", "gen/Rte/Rte.c", "Libraries/iLLD/Ifx.h", "include/io_map.h",
              "swc/FogLamp_SWC.c", "bsw/static/Port/Port.c", "tools/test_stub.c", "Lcf_Tasking_Tricore_Tc.lsl",
              "TriCore Debug (TASKING)/BCM.elf"):
        (proj / f).parent.mkdir(parents=True, exist_ok=True)
        (proj / f).write_text("x")
    state = ide_state.load(tmp_path / "d", "p")
    t = {n["path"]: n for n in ide_files.tree(proj, "gen", state)["nodes"]}
    assert t["gen/Port/Port_Cfg.h"]["origin"] == "kstack" and t["gen/Rte/Rte.c"]["origin"] == "rte"
    assert t["Libraries"]["origin"] == "template" and t["Lcf_Tasking_Tricore_Tc.lsl"]["origin"] == "template"
    assert t["include/io_map.h"]["origin"] == "pinplan" and t["swc/FogLamp_SWC.c"]["origin"] == "swc"
    assert t["bsw/static/Port/Port.c"]["origin"] == "static" and t["src/app/main.c"]["origin"] == "user"
    assert "TriCore Debug (TASKING)" not in t                          # build output is not shown
    assert t["gen"]["protected"] and not t["gen"]["movable"] and t["src/app/main.c"]["movable"]
    # add files and a dropped folder
    out = ide_files.add_files(proj, "drivers/can_tp", [("CanTp.c", b"int a;"), ("inc/CanTp.h", b"")], "gen", state)
    assert out["written"] == ["drivers/can_tp/CanTp.c", "drivers/can_tp/inc/CanTp.h"] and state["added"] == ["drivers/can_tp"]
    with pytest.raises(ide_files.FileOpError):
        ide_files.add_files(proj, "gen/Port", [("x.c", b"")], "gen", state)
    with pytest.raises(ide_files.FileOpError):
        ide_files.add_files(proj, "../outside", [("x.c", b"")], "gen", state)
    assert ide_files.add_files(proj, "drivers/can_tp", [("CanTp.c", b"new")], "gen", state)["skipped"] == ["drivers/can_tp/CanTp.c"]
    # move / rename: only src/app and added folders
    assert ide_files.move(proj, "drivers/can_tp", "drivers/cantp", "gen", state) == "drivers/cantp"
    assert state["added"] == ["drivers/cantp"] and (proj / "drivers/cantp/CanTp.c").is_file()
    assert ide_files.move(proj, "src/app/main.c", "src/app/core/main.c", "gen", state) == "src/app/core/main.c"
    for bad in (("gen/Port", "src/app/Port"), ("Libraries", "lib2"), ("src/app/core", "gen/core")):
        with pytest.raises(ide_files.FileOpError):
            ide_files.move(proj, *bad, "gen", state)
    assert ide_files.new_folder(proj, "src/app", "comms", "gen", state) == "src/app/comms"
    with pytest.raises(ide_files.FileOpError):
        ide_files.new_folder(proj, "gen", "mine", "gen", state)
    assert ide_files.exclude(proj, "tools/test_stub.c", True, state) == ["tools/test_stub.c"]
    t = {n["path"]: n for n in ide_files.tree(proj, "gen", state)["nodes"]}
    assert t["tools/test_stub.c"]["excluded"] and t["drivers/cantp"]["origin"] == "added"


def test_include_paths_written_to_cproject_project_and_cmake(tmp_path):
    proj = tmp_path / "BCM"
    _aurix_project(proj)
    for f in ("include/io_map.h", "gen/Port/Port_Cfg.h", "gen/Dio/Dio_Cfg.h", "src/app/main.c", "drivers/a/Util.h",
              "src/app/Util.h"):
        (proj / f).parent.mkdir(parents=True, exist_ok=True)
        (proj / f).write_text("")
    ks = tmp_path / "KStack"
    (ks / "BSW" / "Port" / "inc").mkdir(parents=True)
    (ks / "BSW" / "Port" / "inc" / "Port.h").write_text("")
    links = {"bsw/static/Port": "KSTACK_ROOT/BSW/Port"}
    state = ide_state.load(tmp_path / "d", "p")
    state["defines"] = ["KARNEX_DEBUG=1"]
    state["excluded"] = ["tools/test_stub.c"]
    dirs, dups = ide_files.header_dirs(proj, state, links, str(ks))
    assert dirs == ["bsw/static/Port/inc", "drivers/a", "gen/Dio", "gen/Port", "include", "src/app"]
    assert dups == {"util.h": ["drivers/a", "src/app"]}
    out = ide_files.write_all(proj, "BCM", state, links, str(ks), ["src", "gen", "drivers", "bsw/static"])
    assert set(out["written"]) == {".cproject", ".project", "CMakeLists.txt"}
    c = (proj / ".cproject").read_text()
    assert c.count("${workspace_loc:/${ProjName}/gen/Port}") == 4          # Debug and Release, TASKING and GCC
    assert c.count('value="KARNEX_DEBUG=1"') >= 2 and 'excluding="tools/test_stub.c"' in c
    import xml.etree.ElementTree as ET
    ET.fromstring(c.split("?>", 2)[2])
    p = (proj / ".project").read_text()
    assert "<name>bsw/static/Port</name>" in p and "<locationURI>KSTACK_ROOT/BSW/Port</locationURI>" in p
    assert "<name>KSTACK_ROOT</name>" in p and "file:/" in p
    ET.fromstring(p.split("?>", 1)[1])
    cm = (proj / "CMakeLists.txt").read_text()
    assert cm.startswith(ide_files.CMAKE_OURS) and '"${KSTACK_ROOT}/BSW/Port/inc"' in cm
    assert '"${CMAKE_CURRENT_SOURCE_DIR}/gen/Port"' in cm and '"KARNEX_DEBUG=1"' in cm
    # K-Stack adds a folder: shown as new until the include paths are written again
    (proj / "gen" / "Wdg").mkdir()
    (proj / "gen" / "Wdg" / "Wdg_Cfg.h").write_text("")
    v = ide_files.include_view(proj, state, "gen", links, str(ks))
    assert v["kstackNew"] == ["gen/Wdg"] and not v["inSync"]
    # a renamed folder follows; a removed define is taken out again
    (proj / "gen" / "Dio").rename(proj / "gen" / "Dio2")
    state["defines"] = []
    ide_files.write_all(proj, "BCM", state, links, str(ks), ["src"])
    c = (proj / ".cproject").read_text()
    assert "/gen/Dio}" not in c and "/gen/Dio2}" in c and "/gen/Wdg}" in c and "KARNEX_DEBUG" not in c
    assert ide_files.include_view(proj, state, "gen", links, str(ks))["inSync"]
    # the engineer's own CMakeLists keeps everything but the marked block
    (proj / "CMakeLists.txt").write_text("project(Mine C)\nadd_executable(m main.c)\n")
    ide_files.write_all(proj, "BCM", state, links, str(ks), ["src"])
    cm = (proj / "CMakeLists.txt").read_text()
    assert cm.startswith("project(Mine C)") and cm.count(ide_files.CMAKE_BEGIN) == 1
    ide_files.write_all(proj, "BCM", state, links, str(ks), ["src"])
    assert (proj / "CMakeLists.txt").read_text().count(ide_files.CMAKE_BEGIN) == 1


# ------------------------------------------------------------------ phase 5: build
def test_problems_are_parsed_with_their_source():
    lines = ["[ 38%] cctc gen/Adc/Adc_PBcfg.c",
             "gen/Adc/Adc_PBcfg.c:214: W526 variable \"AdcGroup_Wiper_Buf\" not used",
             'ctc E275: ["C:/w/BCM/swc/MirrorFold_SWC.c" 88/3] condition is always true',
             "src/app/main.c:31:5: warning: implicit declaration of function 'IoHwAb_Init'",
             "../src/app/main.c:40:1: error: expected ';' before '}' token",
             "drivers\\cdd\\x.c(12):E0520020:identifier \"y\" is undefined",
             "Build finished"]
    p = ide_build.parse(lines, Path("C:/w/BCM"), "gen")
    assert [(x["severity"], x["file"], x["line"], x["source"]) for x in p] == [
        ("warning", "gen/Adc/Adc_PBcfg.c", 214, "K-Stack"),
        ("error", "swc/MirrorFold_SWC.c", 88, "SWC"),
        ("warning", "src/app/main.c", 31, "App"),
        ("error", "src/app/main.c", 40, "App"),
        ("error", "drivers/cdd/x.c", 12, "App")]
    assert p[0]["code"] == "526" and p[1]["message"] == "condition is always true"


def test_memory_use_from_map_and_size():
    text = ("* Memory usage in bytes\n"
            "| Memory      | Code       | Data       | Reserved   | Free       | Total      |\n"
            "| mpe:pfls0   | 0x0004e000 | 0x00000000 | 0x00000000 | 0x002b2000 | 0x00300000 |\n"
            "| mpe:dspr0   | 0x00000000 | 0x0000f400 | 0x00000000 | 0x0002cc00 | 0x0003c000 |\n")
    m = ide_build.memory_from_map(text)
    assert m[0] == {"name": "Program flash", "used": 0x4e000, "total": 0x300000}
    assert m[1] == {"name": "Data RAM (DSPR0)", "used": 0xf400, "total": 0x3c000}
    s = ide_build.memory_from_size("   text\t   data\t    bss\t    dec\t    hex\tfilename\n  1000\t  20\t  300\t 1320\t 528\tx.elf\n")
    assert s == [{"name": "Program flash", "used": 1020, "total": 0}, {"name": "Data RAM", "used": 320, "total": 0}]


def test_build_runs_streams_and_keeps_history(tmp_path):
    proj = tmp_path / "P"
    (proj / "Debug").mkdir(parents=True)
    script = ("import sys,pathlib;print('[ 50%] cc src/app/main.c');"
              "print('src/app/main.c:3:1: warning: unused x');"
              "pathlib.Path('Debug/P.elf').write_text('x');pathlib.Path('Debug/P.hex').write_text('x')")
    run = ide_build.start(tmp_path / "d", "p1", [[sys.executable, "-c", script]], cwd=proj, proj=proj, gen_rel="gen",
                          out_dir=proj / "Debug", tc=None, size_exe="", meta={"configuration": "Debug"}, wait=True)
    assert run.status == "passed"
    res = ide_build.result(tmp_path / "d", "p1", run.id)
    assert res["warnings"] == 1 and res["errors"] == 0 and res["outputs"] == ["P.elf", "P.hex"]
    events = list(ide_build.stream(tmp_path / "d", "p1", run.id))
    assert events[0].startswith("id: 1\ndata: > ") and "warning: unused x" in "".join(events)
    assert events[-1].startswith("event: done") and '"passed"' in events[-1]
    assert ide_build.history(tmp_path / "d", "p1")[0]["id"] == run.id
    bad = ide_build.start(tmp_path / "d", "p1", [[sys.executable, "-c", "import sys;print('a.c:1:1: error: no');sys.exit(2)"]],
                          cwd=proj, proj=proj, gen_rel="", out_dir=proj / "Debug", tc=None, size_exe="", meta={}, wait=True)
    assert bad.status == "failed" and [h["status"] for h in ide_build.history(tmp_path / "d", "p1")] == ["failed", "passed"]
    assert ide_build.clean(proj, proj / "Debug") and not (proj / "Debug").exists()
    (proj / "src").mkdir()
    with pytest.raises(ide_build.BuildError):
        ide_build.clean(proj, proj / "src")
    with pytest.raises(ide_build.BuildError):
        ide_build.clean(proj, tmp_path)


def test_headless_commands(tmp_path):
    proj = tmp_path / "BCM"
    _aurix_project(proj)
    ide = {"path": str(_exe(tmp_path / "AS" / "AURIX-Studio.exe"))}
    _exe(tmp_path / "AS" / "eclipsec.exe")
    cmds, cfg = ide_build.commands(ide=ide, ide_spec=ide_detect.ide_spec("aurix"), tc=None, proj=proj,
                                   workspace=tmp_path, configuration="Release", toolchain="tasking")
    assert cfg == "TriCore Release (TASKING)"
    assert cmds[0][0].endswith("eclipsec.exe") and cmds[0][-2:] == ["-build", "BCM/TriCore Release (TASKING)"]
    assert "org.eclipse.cdt.managedbuilder.core.headlessbuild" in cmds[0]
    assert ide_build.config_name(proj, "Debug", "aurix-gcc") == "TriCore Debug (GCC)"
    cm, cfg = ide_build.commands(ide={"path": "cmake"}, ide_spec=ide_detect.ide_spec("cmake"),
                                 tc={"path": "C:/gcc/arm-none-eabi-gcc.exe"}, proj=proj, workspace=tmp_path,
                                 configuration="Debug", toolchain="arm-gcc")
    assert cm[0][:3] == ["cmake", "-S", str(proj)] and "-DCMAKE_C_COMPILER=C:/gcc/arm-none-eabi-gcc.exe" in cm[0]
    assert cm[1][:3] == ["cmake", "--build", str(proj / "build" / "Debug")]


# ------------------------------------------------------------------ the tab end to end
@pytest.fixture()
def project(tmp_path, monkeypatch):
    from app.models.ecu_select import CanChannel, HardwareSetup
    from app.models.workspace import CreateWorkspaceRequest
    from app.services import ide_knowledge
    from app.services.ecu_select_service import EcuSelectService
    from app.services.project_service import ProjectService
    from app.services.workspace_service import WorkspaceService
    from app.store.file_store import FileStore

    monkeypatch.setattr(ide_knowledge, "_dir", lambda: tmp_path / "no_ide_scan")
    monkeypatch.setattr(ide_detect, "registry_entries", lambda: [])
    monkeypatch.setattr(ide_detect, "_bases", lambda: NO_BASES)
    monkeypatch.delenv("KSTACK_ROOT", raising=False)
    monkeypatch.setattr(ide_detect, "kstack_root", lambda data_dir: str(tmp_path / "KStack"))
    projects = ProjectService(store=FileStore(data_dir=tmp_path / "data"))
    sel, ws = EcuSelectService(project_service=projects), WorkspaceService(project_service=projects)
    p = projects.create("Truck ABS")
    no = next(e.no for e in sel.catalog() if "ABS ECU" in e.name)
    sel.confirm(p.id, no, None, None, HardwareSetup(canChannels=[CanChannel(name="Vehicle", bitrate="500 kbit/s")]))
    ws.create(p.id, CreateWorkspaceRequest(location=str(tmp_path / "store"), platformId="s32ds"))
    return p, ws, projects


def test_tab_view_update_and_build(project, tmp_path, monkeypatch):
    from app.services.ide_workspace_service import IdeError, IdeWorkspaceService

    p, ws, _projects = project
    svc = IdeWorkspaceService(ws)
    for m in ("Port", "Dio", "Mcu"):
        _header(tmp_path / "KStack" / "BSW" / m / "inc", m, "1.0.0")
    v = svc.view(p.id)
    assert v["settings"]["ide"] == "s32ds" and v["settings"]["toolchain"] == "arm-gcc"
    assert v["settings"]["folder"].startswith("03_Workspace")
    assert not v["ready"]["canBuild"]
    assert any("S32 Design Studio" in b and "not installed" in b for b in v["ready"]["blockers"])
    assert any("licence" in b.lower() for b in v["ready"]["blockers"])
    names = {r["name"] for r in v["modules"]["modules"]}
    assert {"Mcu", "Port", "Dio", "Det", "EcuM", "Can", "CanIf", "PduR", "Com"} <= names
    # the page reports K-Stack's licence and catalogue
    svc.record_license(p.id, {"reached": True, "product": {"valid": True, "status": "Licensed"}})
    ov = svc.record_catalog(p.id, {"part": "S32K144", "catalog": [{"layer": "MCAL", "modules": ["Mcu", "Port", "Dio", "Can", "Adc", "Icu"]},
                                                                 {"layer": "BSW", "modules": ["CanIf", "PduR", "Com", "Det", "EcuM", "IoHwAb"]}],
                                   "generator": "2.0.50"})
    assert ov["catalogRead"] and not [b for b in ov["blockers"] if b["kind"] == "license"]
    # a module outside K-Stack needs a provider
    ov = svc.set_modules(p.id, add=["Uart"])
    assert any(b["module"] == "Uart" and b["kind"] == "provider" for b in ov["blockers"])
    ov = svc.set_provider(p.id, "Uart", "wrapper")
    proj = Path(ws.get(p.id).ideProjectPath)
    assert (proj / "drivers" / "wrap_uart" / "Uart.c").is_file() and not [b for b in ov["blockers"] if b["module"] == "Uart"]
    with pytest.raises(IdeError):
        svc.set_modules(p.id, remove=["Mcu"])
    # Update workspace: static source linked, include paths written, SWC sources copied
    code = tmp_path / "data" / p.id / "code" / "src"
    code.mkdir(parents=True)
    (code / "Abs_SWC.c").write_text("int abs;")
    (code / "main.c").write_text("int main;")
    out = svc.update_workspace(p.id)
    assert any("KSTACK_ROOT" in s for s in out["steps"]) and (proj / "swc" / "Abs_SWC.c").is_file()
    assert not (proj / "swc" / "main.c").exists()
    assert "<name>bsw/static/Port</name>" in (proj / ".project").read_text()
    assert out["includes"]["inSync"] and out["workspace"]["state"] == "Up to date"
    # files through the service
    r = svc.add_files(p.id, "drivers/can_tp", [("CanTp.h", b"")])
    assert any(n["path"] == "drivers/can_tp/CanTp.h" and n["origin"] == "added" for n in r["nodes"])
    assert svc.includes(p.id)["pending"] == ["drivers/can_tp"]
    assert svc.sync_includes(p.id)["inSync"]
    with pytest.raises(IdeError):
        svc.move(p.id, "src/bsw", "src/app/bsw")
    # the build waits for the IDE; with a supported one installed it runs
    with pytest.raises(IdeError) as e:
        svc.build(p.id)
    assert "S32 Design Studio" in str(e.value)
    inst = ide_detect.installations(tmp_path / "data")
    for i in inst["ides"]:
        if i["id"] == "s32ds":
            i.update(found=True, status="ok", version="3.5", path=sys.executable)
            for t in i["toolchains"]:
                t.update(found=True, status="ok", version="10.2", path=sys.executable)
    monkeypatch.setattr(ide_detect, "installations", lambda data_dir: inst)
    monkeypatch.setattr(ide_build, "commands", lambda **kw: ([[sys.executable, "-c", "print('src/app/main.c:1:1: warning: w')"]], "Debug"))
    v = svc.view(p.id)
    assert v["ready"]["canBuild"], v["ready"]["blockers"]
    b = svc.build(p.id, "Debug")
    run = ide_build.current(p.id)
    run.done.wait(30)
    res = ide_build.result(tmp_path / "data", p.id, b["id"])
    assert res["status"] == "passed" and res["warnings"] == 1 and res["problems"][0]["source"] == "App"
    assert svc.view(p.id)["build"]["last"]["id"] == b["id"]
    assert svc.clean(p.id)["folder"] == "Default"          # the generic Eclipse project has one configuration


def test_tab_api(project, tmp_path):
    from fastapi.testclient import TestClient

    from app.api import ide as ide_api
    from app.main import app
    from app.services.ide_workspace_service import IdeWorkspaceService

    p, ws, _projects = project
    app.dependency_overrides[ide_api.get_service] = lambda: IdeWorkspaceService(ws)
    try:
        c = TestClient(app)
        v = c.get(f"/api/projects/{p.id}/ide")
        assert v.status_code == 200 and v.json()["settings"]["ide"] == "s32ds"
        r = c.put(f"/api/projects/{p.id}/ide/settings", json={"ide": "cmake", "configuration": "Release"})
        assert r.status_code == 200 and r.json()["settings"]["toolchain"] == "arm-gcc"     # CMake builds with ARM GCC too
        assert c.put(f"/api/projects/{p.id}/ide/settings", json={"configuration": "Fast"}).status_code == 409
        r = c.post(f"/api/projects/{p.id}/ide/files", data={"folder": "src/app/extra"},
                   files=[("files", ("a.c", b"int a;", "text/plain")), ("files", ("inc/a.h", b"", "text/plain"))])
        assert r.status_code == 200, r.text
        assert r.json()["result"]["written"] == ["src/app/extra/a.c", "src/app/extra/inc/a.h"]
        assert c.post(f"/api/projects/{p.id}/ide/files/move", json={"src": "src/app/extra", "dst": "src/app/more"}).status_code == 200
        assert c.post(f"/api/projects/{p.id}/ide/files/exclude", json={"path": "src/app/more/a.c"}).json()["result"] == ["src/app/more/a.c"]
        assert c.post(f"/api/projects/{p.id}/ide/files/folder", json={"parent": "src/bsw", "name": "x"}).status_code == 409
        r = c.put(f"/api/projects/{p.id}/ide/includes", json={"manual": ["C:/sdk/inc"], "defines": ["A=1"]})
        assert any(x["path"] == "C:/sdk/inc" and x["kind"] == "manual" for x in r.json()["paths"]) and r.json()["defines"] == ["A=1"]
        assert c.post(f"/api/projects/{p.id}/ide/license", json={"product": {"valid": True}}).json()["license"]["state"] == "online"
        assert c.post(f"/api/projects/{p.id}/ide/build", json={}).status_code == 409
        assert c.get(f"/api/projects/{p.id}/ide/builds").json() == []
        assert c.get(f"/api/projects/{p.id}/ide/build/nope").status_code == 404
        assert c.get("/api/projects/missing/ide").status_code in (404, 409)
    finally:
        app.dependency_overrides.clear()
