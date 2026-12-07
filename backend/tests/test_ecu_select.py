"""ECU catalogue selection + Karnex variant matching tests."""
from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from app.models.ecu_select import CanChannel, HardwareSetup, IoRequirement, PinSetup
from app.services.ecu_select_service import EcuSelectService, UnknownEcu
from app.services.project_service import ProjectService
from app.store.file_store import FileStore


@pytest.fixture()
def wired(tmp_path):
    projects = ProjectService(store=FileStore(data_dir=tmp_path / "data"))
    return projects, EcuSelectService(project_service=projects)


def _no(svc, text):
    return next(e.no for e in svc.catalog() if text in e.name)


def test_catalog_has_150_unique_ecus_with_profiles(wired):
    _, svc = wired
    cat = svc.catalog()
    assert len(cat) == 150
    assert len({e.no for e in cat}) == 150
    assert all(e.requirement.can + e.requirement.lin > 0 for e in cat)


def test_three_karnex_variants(wired):
    _, svc = wired
    assert {v.id for v in svc.variants()} == {"low", "high", "abs", "ccm"}


def test_abs_ecu_selects_karnex_abs(wired):
    _, svc = wired
    r = svc.match(_no(svc, "ABS ECU"))
    assert r.recommendedVariantId == "abs"
    best = next(m for m in r.matches if m.recommended)
    assert best.status == "full" and not best.gaps


def test_bcm_selects_low_variant(wired):
    _, svc = wired
    r = svc.match(_no(svc, "BCM"))
    assert r.recommendedVariantId == "low"
    abs_m = next(m for m in r.matches if m.variantId == "abs")
    assert abs_m.status == "not_applicable"


def test_ivi_needs_ethernet_so_high_with_external_hardware(wired):
    _, svc = wired
    r = svc.match(_no(svc, "IVI ECU"))
    assert r.recommendedVariantId == "high"
    best = next(m for m in r.matches if m.recommended)
    assert best.status == "external" and best.externalNeeds
    low = next(m for m in r.matches if m.variantId == "low")
    assert low.status == "partial" and any("Ethernet" in g for g in low.gaps)


def test_cluster_found_by_ipc_alias(wired):
    _, svc = wired
    ipc = next(e for e in svc.catalog() if "IPC" in e.aliases)
    assert "Instrument Cluster" in ipc.name
    assert svc.match(ipc.no).recommendedVariantId == "low"


def test_vcu_three_can_selects_high(wired):
    _, svc = wired
    assert svc.match(_no(svc, "VCU")).recommendedVariantId == "high"


def test_edited_requirement_changes_recommendation(wired):
    _, svc = wired
    bcm = _no(svc, "BCM")
    req = svc.ecu(bcm).requirement.model_copy(update={"ethernet": 1})
    assert svc.match(bcm, req).recommendedVariantId == "high"


def test_requirement_beyond_every_board_is_partial(wired):
    _, svc = wired
    r = svc.match(_no(svc, "BCM"), IoRequirement(di=40, can=1))
    best = next(m for m in r.matches if m.recommended)
    assert best.status == "partial" and best.gaps and best.score < 100


def test_unknown_ecu(wired):
    _, svc = wired
    with pytest.raises(UnknownEcu):
        svc.match(999)


def test_confirm_sets_project_ecu_controller_and_unlocks_clarifications(wired):
    projects, svc = wired
    p = projects.create("Brake")
    sel = svc.confirm(p.id, _no(svc, "ABS ECU"))
    assert sel.variantId == "abs" and not sel.overridden
    p2 = projects.get(p.id)
    assert p2.ecuType == "ABS ECU"
    assert p2.setup.microcontroller == sel.mcu
    assert p2.tabAvailability.get("clarifications") is True
    assert svc.get(p.id).variantId == "abs"
    assert "Karnex ABS ECU" in svc.board_brief(p.id)


def test_confirm_manual_override_is_flagged(wired):
    projects, svc = wired
    p = projects.create("Body")
    sel = svc.confirm(p.id, _no(svc, "BCM"), variant_id="high")
    assert sel.variantId == "high" and sel.overridden


def test_board_answer_is_saved_and_kept(wired):
    """"Is the hardware board already fixed?" (KARNEX, 2026-12-08): saved as boardMode, kept when not resent."""
    from app.models.ecu_select import HardwareSetup
    projects, svc = wired
    p = projects.create("Body")
    assert svc.confirm(p.id, _no(svc, "BCM")).boardMode == ""            # older projects: not asked
    sel = svc.confirm(p.id, _no(svc, "BCM"), hardware=HardwareSetup(domain="Body", boardMode="decide"))
    assert sel.boardMode == "decide" and sel.hardware.boardMode == "decide"
    assert svc.get(p.id).boardMode == "decide"
    # saved again without an answer: the earlier one stays
    assert svc.confirm(p.id, _no(svc, "BCM"), hardware=HardwareSetup(domain="Body")).boardMode == "decide"
    assert svc.confirm(p.id, _no(svc, "BCM"), hardware=HardwareSetup(domain="Body", boardMode="fixed")).boardMode == "fixed"
    with pytest.raises(ValueError):
        HardwareSetup(boardMode="maybe")


def test_connector_pinouts_match_board_resources(wired):
    _, svc = wired
    for v in svc.variants():
        assert v.connectors, v.id
        groups: dict[str, set] = {}
        for conn in v.connectors:
            for block in conn["blocks"]:
                for pin in block["pins"]:
                    groups.setdefault(pin["kind"], set()).add(pin["group"])
        for key in ("di", "ai", "wss", "hsOut", "lsOut", "hbridge", "can", "lin", "kline", "flexray"):
            assert len(groups.get(key, ())) == v.resources[key], (v.id, key)


def test_pwm_outputs_share_the_motor_drivers(wired):
    _, svc = wired
    bcm = _no(svc, "BCM")
    base = svc.ecu(bcm).requirement                      # needs 2 H-bridges
    ok = svc.match(bcm, base.model_copy(update={"pwmOut": 2}))
    assert next(m for m in ok.matches if m.recommended).status == "full"
    over = svc.match(bcm, base.model_copy(update={"pwmOut": 3}))
    best = next(m for m in over.matches if m.recommended)
    assert best.status == "partial" and any("PWM" in g for g in best.gaps)


def test_function_suggestions_always_answer(wired, monkeypatch):
    # never call a real AI provider from the tests, whatever backend/.env says
    import app.ai.ai_service as ai_service
    from types import SimpleNamespace

    monkeypatch.setattr(ai_service, "get_provider", lambda: SimpleNamespace(name="mock"))
    _, svc = wired
    abs_s = svc.suggest_functions(_no(svc, "ABS ECU"))
    assert abs_s.provider == "built-in" and len(abs_s.functions) >= 5
    assert any("heel-speed" in f for f in abs_s.functions)
    for e in svc.catalog():                              # every ECU gets a list
        assert len(svc.suggest_functions(e.no).functions) >= 5


def test_hardware_setup_is_saved_and_briefed(wired):
    projects, svc = wired
    p = projects.create("Body")
    hw = HardwareSetup(
        domain="Body control and access", functions=["Central locking"],
        canChannels=[CanChannel(name="Body CAN", bitrate="500 kbit/s")],
        pins=[PinSetup(connector="J1", pin="A11", kind="di", boardSignal="IP-1",
                       label="Door ajar switch", option="Active low")])
    svc.confirm(p.id, _no(svc, "BCM"), hardware=hw)
    saved = svc.get(p.id)
    assert saved.hardware.functions == ["Central locking"]
    brief = svc.board_brief(p.id)
    assert "Central locking" in brief and "Body CAN" in brief and "Door ajar switch" in brief


def test_api_roundtrip(tmp_path):
    from app.api import ecu_select as api
    from app.main import app

    projects = ProjectService(store=FileStore(data_dir=tmp_path / "data"))
    app.dependency_overrides[api.get_service] = lambda: EcuSelectService(project_service=projects)
    try:
        c = TestClient(app)
        assert len(c.get("/api/ecu-catalog").json()) == 150
        assert len(c.get("/api/karnex-variants").json()) == 4
        m = c.post("/api/ecu-catalog/match", json={"ecuNo": 11}).json()
        assert m["recommendedVariantId"] == "abs"
        p = projects.create("X")
        assert c.get(f"/api/projects/{p.id}/ecu-select").json() is None
        s = c.post(f"/api/projects/{p.id}/ecu-select", json={"ecuNo": 21}).json()
        assert s["variantId"] == "low"
        assert c.post("/api/ecu-catalog/match", json={"ecuNo": 999}).status_code == 404
        assert c.post("/api/ecu-catalog/11/functions").json()["functions"]
        assert c.post("/api/projects/nope/ecu-select", json={"ecuNo": 21}).status_code == 404
    finally:
        app.dependency_overrides.pop(api.get_service, None)


def test_ccm_board_from_the_ccm_hsis(wired):
    from app.data.karnex_variants import connectors_for
    from app.generate.kstack_port import plan_port

    _, svc = wired
    ccm = next(v for v in svc.variants() if v.id == "ccm")
    assert ccm.dedicated and ccm.pwmDedicated and ccm.mcuVendor == "Microchip"
    # connector tables: 2 x 40 pins, channel counts equal the board resources
    groups: dict[str, set] = {}
    for con in connectors_for("ccm"):
        pins = [p for b in con["blocks"] for p in b["pins"]]
        assert len(pins) == 40
        for p in pins:
            groups.setdefault(p["kind"], set()).add(p["group"])
    for key in ("di", "ai", "hsOut", "hbridge", "pwmOut", "can", "lin"):
        assert len(groups[key]) == ccm.resources[key], key
    assert "other" not in groups

    # offered and recommended for the Climate Control Module, not for a BCM or ABS
    climate = svc.match(72)
    assert climate.recommendedVariantId == "ccm"
    assert next(m for m in climate.matches if m.variantId == "ccm").status == "full"
    assert climate.requirement.pwmOut == 2 and climate.requirement.hbridge == 8
    for no in (_no(svc, "BCM"), _no(svc, "ABS ECU")):
        m = next(x for x in svc.match(no).matches if x.variantId == "ccm")
        assert m.status == "not_applicable" and "climate" in m.reason

    # MCU pins: only the channels in use are configured, shared pins follow
    plan = plan_port("ccm", None, IoRequirement(ai=2, hbridge=1, can=1, hsOut=1))
    by = {r.signal: r for r in plan}
    assert by["CAN1_TX_uC"].used and by["CAN1_TX_uC"].mode == "CAN0/TX" and by["CAN1_TX_uC"].pad == "PIN74"
    assert not by["CAN2_TX_uC"].used and not by["LIN1_TX_uC"].used
    assert by["HB_SPI_MOSI"].used and by["MUX1_SEL0_DO"].used
    assert by["HSS2_VRLED_CTRL_DO_uC"].used and not by["FTXV_CTRL_DO"].used
    assert not by["FAN_FR_PWM_CTRL"].used
    assert "GND" not in by and "VDD" not in by and "OSC1_XIN" not in by
