"""Reading the installed S32 Design Studio and handing it to the AI."""
from __future__ import annotations

import zipfile
from pathlib import Path

from app.services import ide_knowledge as ik


def _fake_install(tmp_path):
    root = tmp_path / "NXP" / "S32DS.3.5"
    files = {
        "eclipse/s32ds.exe": "MZ",
        "eclipse/.eclipseproduct": "name=S32 Design Studio\nid=com.nxp.s32ds.product\nversion=3.5.0\n",
        "eclipse/configuration/config.ini": "eclipse.product=com.nxp.s32ds.product.product\n",
        "eclipse/s32ds.ini": "-vm\njre/bin\n",
        "S32DS/build_tools/gcc_v10.2/gcc-10.2-arm32-eabi/bin/arm-none-eabi-gcc.exe": "MZ",
        "S32DS/build_tools/msys32/usr/bin/make.exe": "MZ",
        "S32DS/software/S32SDK_S32K1XX_RTM_4.0.3/platform/devices/S32K144/linker/gcc/S32K144_64_flash.ld": "MEMORY {}",
        "S32DS/software/S32SDK_S32K1XX_RTM_4.0.3/platform/devices/S32K144/startup/gcc/startup_S32K144.S": "x",
        "S32DS/software/S32SDK_S32K1XX_RTM_4.0.3/platform/devices/S32K144/startup/system_S32K144.c": "x",
        "S32DS/software/S32SDK_S32K1XX_RTM_4.0.3/platform/devices/S32K144/include/S32K144.h": "x",
        "S32DS/software/S32SDK_S32K1XX_RTM_4.0.3/examples/S32K144/hello_world/.cproject":
            '<cproject><toolChain id="a.1" superClass="com.freescale.s32ds.cross.gnu.toolchain.exe.debug"/>'
            '<builder superClass="com.freescale.s32ds.cross.gnu.builder"/></cproject>',
        "eclipse/plugins/com.pemicro.debug.gdbjtag.pne_5.0.0/plugin.xml": "<plugin/>",
        "eclipse/jre/lib/huge.ld": "ignored",
    }
    for rel, text in files.items():
        f = root / rel
        f.parent.mkdir(parents=True, exist_ok=True)
        f.write_text(text)
    jar = root / "eclipse" / "plugins" / "com.freescale.s32ds.cross.gnu_1.0.0.jar"
    with zipfile.ZipFile(jar, "w") as z:
        z.writestr("plugin.xml", '<plugin><projectType id="com.freescale.s32ds.cross.gnu.target.exe" name="Executable"/>'
                                 '<toolChain id="com.freescale.s32ds.cross.gnu.toolchain.base" name="NXP GCC"/></plugin>')
    return root


def test_scan_reads_the_installation(tmp_path, monkeypatch):
    root = _fake_install(tmp_path)
    monkeypatch.setattr(ik.settings, "data_dir", tmp_path / "data")
    prof = ik.scan_and_save(str(root / "eclipse" / "s32ds.exe"))
    assert prof["version"]["version"] == "3.5.0" and prof["complete"]
    assert prof["softwarePackages"] == ["S32SDK_S32K1XX_RTM_4.0.3"] and "gcc_v10.2" in prof["buildTools"]
    assert any(p.endswith("S32K144_64_flash.ld") for p in prof["linkerScripts"])
    assert not any("jre" in p for p in prof["linkerScripts"])
    assert any("startup_S32K144.S" in p for p in prof["startupFiles"]) and "S32K144" in prof["devices"]
    assert prof["debuggers"] == ["pemicro"]
    assert "com.freescale.s32ds.cross.gnu.toolchain.exe.debug" in prof["toolchainIds"]["fromProjects"]
    assert prof["toolchainIds"]["fromPlugins"][0]["toolChains"][0]["name"] == "NXP GCC"
    assert prof["exampleFolders"][0]["contains"] == ["S32K144"]
    # real project files of an S32K144 example are kept as templates
    tpl = {x["name"]: x for x in prof["templates"]}
    assert "hello_world" in tpl and tpl["hello_world"]["saved"] == [".cproject"]
    assert "S32K144.h" in " ".join(tpl["device_S32K144"]["files"])
    assert "toolchain.exe.debug" in (tmp_path / "data" / "_ide" / "templates" / "hello_world" / "cproject.xml").read_text()

    text = ik.knowledge_text()
    assert "S32SDK_S32K1XX_RTM_4.0.3" in text and "S32K144_64_flash.ld" in text and "pemicro" in text
    assert ik.load()["root"] == str(root)


def test_knowledge_is_given_to_the_model_only_when_relevant(tmp_path, monkeypatch):
    root = _fake_install(tmp_path)
    monkeypatch.setattr(ik.settings, "data_dir", tmp_path / "data")
    # nothing scanned: requests are untouched
    msgs = [{"role": "system", "content": "You are an engineer."}, {"role": "user", "content": "Which toolchain builds this?"}]
    ik._cache.update(at=0.0)
    assert ik.for_messages(msgs) == msgs
    ik.scan_and_save(str(root / "eclipse" / "s32ds.exe"))
    out = ik.for_messages(msgs)
    assert len(out) == 3 and out[1]["role"] == "system" and "S32SDK_S32K1XX_RTM_4.0.3" in out[1]["content"]
    assert out[0] == msgs[0] and out[2] == msgs[1]
    # a request that is not about code or builds gets nothing added
    other = [{"role": "user", "content": "Suggest a vehicle domain for the name Truck."}]
    assert ik.for_messages(other) == other


def test_managed_project_is_made_from_the_installed_example(tmp_path, monkeypatch):
    """Uses the .project/.cproject read from a real S32DS 3.5 installation."""
    import json
    import shutil
    import xml.etree.ElementTree as ET
    from app.generate import ide_workspace as iw
    monkeypatch.setattr(ik.settings, "data_dir", tmp_path / "data")
    assert iw.s32ds_managed_project("abs test") is None            # nothing scanned yet
    shutil.copytree(Path(__file__).parent / "data" / "s32ds_hello_world", ik.templates_dir() / "hello_world")
    ik.profile_path().write_text(json.dumps({"root": "C:\\NXP\\S32DS.3.5", "templates": [
        {"name": "device_S32K144", "path": "S32DS/software/S32SDK_S32K1XX_RTM_4.0.1/platform/devices/S32K144"},
        {"name": "hello_world", "path": "S32DS/software/S32SDK_S32K1XX_RTM_4.0.1/examples/S32K144/demo_apps/hello_world"}]}))
    m = iw.s32ds_managed_project("abs test")
    assert m["configs"] == ["Debug_FLASH", "Debug_RAM"]
    p = ET.fromstring(m["project"].encode())
    c = ET.fromstring(m["cproject"].encode())
    assert p.findtext("name") == "abs test"
    assert not any("processorexpert" in (e.text or "") for e in p.iter())
    links = {l.findtext("name"): l.findtext("location") for l in p.iter("link")}
    sdk = "C:/NXP/S32DS.3.5/S32DS/software/S32SDK_S32K1XX_RTM_4.0.1"
    assert links["Project_Settings/Startup_Code/startup_S32K144.S"] == sdk + "/platform/devices/S32K144/startup/gcc/startup_S32K144.S"
    assert links["Project_Settings/Linker_Files/S32K144_64_flash.ld"].startswith(sdk)
    assert "SDK/platform/devices/S32K144/startup/system_S32K144.c" in links
    assert not any("/drivers/" in n for n in links)
    text = m["cproject"]
    assert "hello_world" not in text and "/board}" not in text and "platform/drivers" not in text
    assert "com.nxp.s32ds.cle.arm.mbs.arm32.bare.toolchain.debug" in text
    assert "${workspace_loc:/${ProjName}/src/bsw}" in text and "CPU_S32K144HFT0VLLT" in text
    for cfg in c.iter("sourceEntries"):
        assert [e.get("name") for e in cfg] == ["Project_Settings", "SDK", "src"]
