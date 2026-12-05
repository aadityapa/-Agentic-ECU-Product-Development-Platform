"""Check this PC: K-Stack, IDEs and compilers are found wherever they are installed."""
from app.services import tool_scan


def _touch(p):
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_bytes(b"")


def test_scan_finds_kstack_ides_and_compilers(tmp_path):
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


def test_checker_for_the_engineers_pc_is_a_windows_batch_file():
    bat = tool_scan.script()
    assert bat.startswith("@echo off\r\n") and "\n" not in bat.replace("\r\n", "")
    head, body = bat.split("#PS-START\r\n", 1)
    assert "Invoke-Expression" in head and "exit /b" in head
    assert "'s32ds.exe' = 'platform|s32ds|" in body and "'aurix-studio.exe' = 'platform|aurix|" in body
    assert "ecu-tools.json" in body and "__" not in body.replace("__pycache__", "")
    assert "http" not in body.lower()                       # nothing is sent anywhere
