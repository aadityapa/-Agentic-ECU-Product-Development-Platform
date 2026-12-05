"""The clock tree worked out from what the peripherals need and the MCU's data sheet limits."""
import pytest

from app.data.mcu_clocks import family_for
from app.generate import clock_plan, hw_verify
from app.generate.clock_plan import Needs, can_timing, lin_divider, plan, pwm_setting

MHz = 1e6
NEEDS = Needs(
    can=[{"name": "Body_CAN", "channel": "CAN0", "nominal": 500e3, "data": None, "source": "dbc"},
         {"name": "PT_CAN", "channel": "CAN1", "nominal": 500e3, "data": 2e6, "source": "dbc"}],
    lin=[{"name": "LIN0", "channel": "LIN0", "baud": 19200, "source": "ldf"}],
    adc=["HW_APS1_Volt"],
    pwm=[{"name": "HW_LoBeam", "hz": 200, "steps": 100, "source": ""}, {"name": "HW_FanPwm", "hz": 25000, "steps": 1000, "source": ""}],
)


def test_can_timing_is_exact_or_nothing():
    lim = family_for("S32K144")["can"]
    t = can_timing(80 * MHz, 500e3, lim)
    assert t == {"prescaler": 10, "tq": 16, "tseg1": 13, "tseg2": 2, "sjw": 2, "samplePoint": 87.5}
    assert 80 * MHz / (t["prescaler"] * t["tq"]) == 500e3
    assert can_timing(48 * MHz, 500e3, lim) is not None              # 48 MHz / 6 / 16
    assert can_timing(50.5 * MHz, 500e3, lim) is None                # no whole prescaler


def test_lin_and_pwm_dividers():
    d = lin_divider(40 * MHz, 19200, family_for("RH850/F1K")["lin"])
    assert d["error"] <= 0.005
    p = pwm_setting(80 * MHz, 25000, 1000, family_for("S32K144")["pwm"])
    assert p == {"prescaler": 1, "period": 3200, "resolution": 0.0312, "error": 0.0}
    assert pwm_setting(80 * MHz, 1, 100, family_for("S32K144")["pwm"]) is None   # 1 Hz does not fit a 16-bit counter at /128


@pytest.mark.parametrize("mcu,core,can_clock", [
    ("Infineon AURIX TC4D7XP", 500 * MHz, 80 * MHz),
    ("NXP S32K144", 80 * MHz, 80 * MHz),
    ("Renesas RH850/F1K", 120 * MHz, 40 * MHz),
    ("Microchip ATSAME51N20A", 120 * MHz, 40 * MHz),
])
def test_every_board_mcu_gets_a_tree_within_its_data_sheet(mcu, core, can_clock):
    p = plan(mcu, NEEDS)
    assert p["met"] == p["needed"] == 6
    assert all(c["ok"] for c in p["checks"])                          # crystal, PLL input, VCO, output, every domain
    assert p["domains"][0]["frequency"] == core
    assert p["can"]["clock"] == can_clock
    for ch in p["can"]["channels"]:
        t = ch["timing"]
        assert p["can"]["clock"] / (t["prescaler"] * t["tq"]) == ch["nominal"]
        if ch["data"]:
            d = ch["dataTiming"]
            assert p["can"]["clock"] / (d["prescaler"] * d["tq"]) == ch["data"]
    assert any("Crystal" in a for a in p["assumptions"])               # the HSIS does not state it
    assert p["sources"] and all(s["url"].startswith("https://") for s in p["sources"])


def test_can_fd_uses_one_prescaler_for_both_phases_where_the_controller_allows():
    p = plan("TC4D7", NEEDS)
    pt = next(c for c in p["can"]["channels"] if c["data"])
    assert pt["timing"]["prescaler"] == pt["dataTiming"]["prescaler"] == 2


def test_a_crystal_outside_the_data_sheet_is_refused():
    assert "outside" in plan("S32K144", NEEDS, crystal=48 * MHz)["error"]
    assert plan("Unknown MCU", NEEDS)["family"] is None


def test_kstack_can_timing_is_checked_against_the_clock_and_corrected():
    from tests.test_hw_verify import plan_port, selection, snapshot

    sel = selection()
    clock = plan("RH850/F1K", NEEDS)
    res = hw_verify.check(sel, plan_port("low", sel.hardware, None), snapshot(), "RH850/F1K", clock)
    f = {(x["severity"], x["module"], x["item"], x["parameter"]): x for x in res.findings}
    bad = f[("error", "Can", "CanControllerBaudrateConfig_CAN1", "CanControllerBaudRate")]
    # 48 MHz with 18 time quanta: not exact; at 48 MHz prescaler 6 with 16 time quanta is
    assert bad["fix"]["also"] == {"CanControllerSeg1": "5", "CanControllerSeg2": "2", "CanControllerPropSeg": "8"}
    assert "clock plan for RH850/F1K: CAN clock 40 MHz" in bad["note"]
    # CAN0 takes 40 MHz from Mcu: that is the plan's CAN clock, so nothing to say
    assert not any(k[2] == "CanControllerBaudrateConfig_CAN0" for k in f)
    # a CAN clock above what RS-CAN allows (40 MHz, data sheet) is an error; one that is exact but not planned, a warning
    snap = snapshot()
    next(c for c in snap["Mcu"] if c.name == "McuClockReferencePoint_CAN").params["McuClockReferencePointFrequency"] = "80000000"
    f = {(x["severity"], x["module"], x["item"], x["parameter"]): x
         for x in hw_verify.check(sel, plan_port("low", sel.hardware, None), snap, "RH850/F1K", clock).findings}
    over = f[("error", "Mcu", "McuClockReferencePoint_CAN", "McuClockReferencePointFrequency")]
    assert over["expected"] == "at most 40 MHz for RS-CAN" and "data sheet" in over["note"]
    assert f[("warning", "Mcu", "CanControllerBaudrateConfig_CAN0", "CAN clock")]["expected"] == "40 MHz (clock plan)"


def test_the_crystal_k_stack_states_is_used():
    snap = hw_verify.snapshot_from_dict({"Mcu": [{"path": "Mcu/McuGeneralConfiguration", "type": "McuGeneralConfiguration", "name": "McuGeneralConfiguration",
                                                  "params": {"McuOscillatorFrequency": "16"}}]})
    assert hw_verify.kstack_crystal(snap) == 16 * MHz


def test_the_ai_review_is_skipped_without_an_ai():
    r = clock_plan.ai_review(plan("S32K144", NEEDS))
    assert r["available"] is False and r["issues"] == []
