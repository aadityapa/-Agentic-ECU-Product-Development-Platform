"""Tier-1 peripheral settings: read from and written into K-Stack Config XML."""
from __future__ import annotations

import json
import re
import shutil
import xml.etree.ElementTree as ET
from pathlib import Path
from types import SimpleNamespace as N

import pytest

from app.models.workspace import PortPinPlan
from app.services import peripheral_settings as ps

TC4 = Path(__file__).parent / "data" / "kstack_tc4"


def _plan():
    row = dict(role="channel", used=True)
    return [
        PortPinPlan(mcuPin="A1", pad="P40.1", signal="BAT", kind="ai", channel=1, muxSignal="AN12", label="Bat_Sense", **row),
        PortPinPlan(mcuPin="A2", pad="P02.2", signal="EN", kind="di", channel=1, label="CAN_EN",
                    function="Switch, active low", **row),
        PortPinPlan(mcuPin="A3", pad="P02.3", signal="V", kind="hsOut", channel=1, label="IV_RF_IN", **row),
        PortPinPlan(mcuPin="A4", pad="P02.4", signal="P", kind="pwmOut", channel=1, label="Valve_PWM", **row),
        PortPinPlan(mcuPin="A5", pad="P02.5", signal="W", kind="wss", channel=1, label="WSS_LF_Sense", **row),
    ]


@pytest.fixture()
def tc4(tmp_path):
    ks = tmp_path / "ks"
    shutil.copytree(TC4, ks / "Config")
    ws = N(kstack=str(ks))
    sel = N(mcu="TC4D7XP", variantId="high", hardware=N(peripherals=[]))
    return ws, sel, _plan(), tmp_path / "data", ks / "Config"


def _group(view, gid):
    return next(g for g in view["groups"] if g["id"] == gid)


def _value(cfg: Path, module: str, container: str, param: str) -> str | None:
    root = ET.parse(cfg / f"{module}.xml").getroot()
    for c in root.iter("ContainerDto"):
        if c.findtext("ShortName") == container:
            for p in c.find("Params"):
                if p.findtext("Name") == param:
                    return p.findtext("Value")
    return None


def test_tc4_values_come_from_the_kstack_files(tc4):
    ws, sel, plan, base, cfg = tc4
    v = ps.view("p1", ws, sel, plan, base)
    assert v["family"] == "AURIX"
    ai = _group(v, "ai")
    ids = [f["id"] for f in ai["fields"]]
    assert "sampleTimeNs" in ids and "sampleCycles" not in ids        # TC4 samples in ns
    unit = _group(v, "adcUnit")["items"][0]
    assert unit["label"] == "TMADC0" and unit["values"]["resolution"]["value"] == "12"
    do = _group(v, "do")["items"][0]
    assert do["values"]["initValue"] == {**do["values"]["initValue"], "value": "off", "source": "kstack"}
    wdg = _group(v, "wdg")["items"][0]["values"]
    assert wdg["mode"]["value"] == "slow" and wdg["initialTimeout"]["value"] == 600   # 0.6 s
    # AN12 is not a TMADC channel name: the engineer picks the K-Stack channel
    bat = ai["items"][0]
    adc_link = next(link for link in bat["links"] if link["module"] == "Adc")
    assert adc_link["chosen"] == "" and "AdcChannel_TMADC0_CH2" in adc_link["options"]
    assert bat["values"]["sampleTimeNs"]["status"] == "noContainer"
    # IoHwAb container named after the signal
    assert next(link for link in bat["links"] if link["module"] == "IoHwAb")["chosen"] == "Bat_Sense"


def test_pwm_channel_is_added_with_unconfirmed_autosar_names(tc4):
    ws, sel, plan, base, cfg = tc4
    pwm = _group(ps.view("p1", ws, sel, plan, base), "pwm")
    assert all(f.get("unconfirmed") for f in pwm["fields"])
    assert pwm["items"][0]["values"]["frequency"]["status"] == "add"
    res = ps.save("p1", ws, sel, plan, {"pwm/pwmOut1/frequency": 20000, "pwm/pwmOut1/duty": 25}, {}, base)
    assert "Pwm" in res["files"]
    assert _value(cfg, "Pwm", "PwmChannel_Valve_PWM", "PwmPeriodDefault") == "0.00005"
    assert _value(cfg, "Pwm", "PwmChannel_Valve_PWM", "PwmDutycycleDefault") == str(round(0.25 * 0x8000))
    assert _value(cfg, "Pwm", "PwmChannel_Valve_PWM", "PwmPolarity") == "PWM_HIGH"
    assert _value(cfg, "Pwm", "PwmChannel_Valve_PWM", "PwmChannelId") == "0"
    raw = (cfg / "Pwm.xml").read_bytes()
    assert raw.startswith(b"\xef\xbb\xbf")                                    # K-Stack's BOM kept
    assert b'xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"' in raw[:300]
    assert b"not yet confirmed" in raw
    again = _group(res["view"], "pwm")["items"][0]["values"]
    assert again["frequency"] == {**again["frequency"], "value": 20000, "source": "yours", "status": "ok"}
    assert again["duty"]["value"] == 25


def test_values_and_channel_choice_are_written_in_place(tc4):
    ws, sel, plan, base, cfg = tc4
    before = (cfg / "Icu.xml").read_text(encoding="utf-8-sig")
    res = ps.save("p1", ws, sel, plan, {
        "adcUnit/AdcHwUnit_TMADC0/resolution": "10",
        "ai/ai1/sampleTimeNs": 500,
        "di/di1/debounce": 3,
        "wss/wss1/edge": "both",
        "wdg/main/initialTimeout": 150,
        "do/hsOut1/initValue": "on",
    }, {"ai/ai1": {"Adc": "AdcChannel_TMADC0_CH2"}}, base)
    assert _value(cfg, "Adc", "AdcHwUnit_TMADC0", "AdcResolution") == "10"
    assert _value(cfg, "Adc", "AdcChannel_TMADC0_CH2", "AdcChannelSampleTimeNs") == "500"
    assert _value(cfg, "Adc", "AdcChannel_TMADC0_CH1", "AdcChannelSampleTimeNs") != "500"
    assert _value(cfg, "IoHwAb", "CAN_EN", "IoHwAbDebounceCount") == "3"
    assert _value(cfg, "IoHwAb", "IV_RF_IN", "IoHwAbInitValue") == "IOHWAB_ACTIVE"
    assert _value(cfg, "Icu", "IcuChannel_0", "IcuDefaultStartEdge") == "ICU_BOTH_EDGES"   # one signal, one channel
    assert _value(cfg, "Wdg", "WdgSettingsConfig", "WdgInitialTimeout") == "0.15"
    after = (cfg / "Icu.xml").read_text(encoding="utf-8-sig")
    # only the value changed: the rest of the file is as K-Stack wrote it
    assert after.replace("ICU_BOTH_EDGES</Value>", "ICU_RISING_EDGE</Value>", 1).split() == before.split()
    bat = _group(res["view"], "ai")["items"][0]
    assert next(link for link in bat["links"] if link["module"] == "Adc")["chosen"] == "AdcChannel_TMADC0_CH2"


def test_the_last_change_wins_when_kstack_edits_a_value(tc4):
    ws, sel, plan, base, cfg = tc4
    ps.save("p1", ws, sel, plan, {"wdg/main/initialTimeout": 150}, {}, base)
    p = cfg / "Wdg.xml"
    text = p.read_text(encoding="utf-8-sig")
    text = re.sub(r"(<Name>WdgInitialTimeout</Name>\s*<Kind>2</Kind>\s*<Value>)[^<]*", r"\g<1>0.25", text)
    p.write_text(text, encoding="utf-8-sig")                      # the engineer changed it in K-Stack
    val = _group(ps.view("p1", ws, sel, plan, base), "wdg")["items"][0]["values"]["initialTimeout"]
    assert val["value"] == 250 and val["source"] == "kstack"
    ps.apply("p1", ws, sel, plan, base)                           # does not put 150 back
    assert _value(cfg, "Wdg", "WdgSettingsConfig", "WdgInitialTimeout") == "0.25"
    assert ps.load("p1", base)["values"]["wdg/main/initialTimeout"] == 250


def test_invalid_values_are_refused(tc4):
    ws, sel, plan, base, cfg = tc4
    with pytest.raises(ps.SettingsError):
        ps.save("p1", ws, sel, plan, {"di/di1/debounce": 999}, {}, base)
    with pytest.raises(ps.SettingsError):
        ps.save("p1", ws, sel, plan, {"pwm/pwmOut1/polarity": "sideways"}, {}, base)
    with pytest.raises(ps.SettingsError):
        ps.save("p1", ws, sel, plan, {"nope/x/y": 1}, {}, base)
    with pytest.raises(ps.SettingsError):
        ps.load("../escape", base)


def test_conversions():
    f = {"type": "number", "label": "F", "convert": "hzToPeriodS"}
    assert ps.to_raw(f, 1000, None) == "0.001" and ps.from_raw(f, "0.001") == 1000
    d = {"type": "number", "label": "D", "convert": "percentTo0x8000"}
    assert ps.to_raw(d, 100, None) == "32768" and ps.from_raw(d, "16384") == 50
    r = {"type": "choice", "label": "R", "choices": [{"label": "12", "value": "12", "match": "12"}]}
    lits = ET.fromstring("<P><EnumLiterals><string>ADC_RESOLUTION_10BIT</string>"
                         "<string>ADC_RESOLUTION_12BIT</string></EnumLiterals></P>")
    assert ps.to_raw(r, "12", lits) == "ADC_RESOLUTION_12BIT"     # S32K writes the resolution as an enum
    assert ps.family("ATSAME51N20A") == "SAM" and ps.family("TC4D7XP") == "AURIX"


def test_profile_fields_are_complete():
    for g in ps.profile()["groups"]:
        for f in g["fields"]:
            assert f["targets"] and f["targets"][0]["params"], f["id"]
            if f["type"] == "choice":
                assert f["default"] in {c["value"] for c in f["choices"]}


def test_settings_survive_regenerating_the_abs_project(tmp_path, monkeypatch):
    from app.models.workspace import CreateWorkspaceRequest
    from app.services import ide_knowledge
    from app.services.ecu_select_service import EcuSelectService
    from app.services.project_service import ProjectService
    from app.services.workspace_service import WorkspaceService
    from app.store.file_store import FileStore

    monkeypatch.setattr(ide_knowledge, "_dir", lambda: tmp_path / "no_ide_scan")
    projects = ProjectService(store=FileStore(data_dir=tmp_path / "data"))
    sel, ws = EcuSelectService(project_service=projects), WorkspaceService(project_service=projects)
    p = projects.create("Settings")
    sel.confirm(p.id, next(e.no for e in sel.catalog() if "ABS ECU" in e.name))
    ws.create(p.id, CreateWorkspaceRequest(location=str(tmp_path)))
    view = ws.peripheral_settings(p.id)
    assert view["family"] == "S32K"
    ai = _group(view, "ai")
    assert "sampleCycles" in [f["id"] for f in ai["fields"]]
    first = ai["items"][0]
    assert first["values"]["sampleCycles"]["status"] == "ok"           # our own Adc.xml has the channel
    key = f"ai/{first['id']}/sampleCycles"
    ws.save_peripheral_settings(p.id, {key: 40}, {})
    cfg = Path(ws.get(p.id).kstack) / "Config"
    chan = next(link["chosen"] for link in first["links"] if link["module"] == "Adc")
    assert _value(cfg, "Adc", chan, "AdcChannelSampTime") == "40"
    ws.generate(p.id)                                                  # rewrites Adc.xml, then the settings
    assert _value(cfg, "Adc", chan, "AdcChannelSampTime") == "40"
    manifest = json.loads((cfg.parent / ps.MANIFEST).read_text())
    assert manifest["Adc"] == ps._sha((cfg / "Adc.xml").read_text(encoding="utf-8"))   # still ours
    # the watchdog placeholder of our own gets the AUTOSAR container
    ws.save_peripheral_settings(p.id, {"wdg/main/mode": "fast"}, {})
    assert _value(cfg, "Wdg", "WdgSettingsConfig", "WdgDefaultMode") == "WDGIF_FAST_MODE"
