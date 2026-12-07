"""Sync from K-Stack: baseline after a push, the engineer's edits, conflicts, error statuses, adoption."""
from __future__ import annotations

from app.services import kstack_sync as ks
from app.services.project_service import ProjectService
from app.services.workspace_service import WorkspaceService
from app.store.file_store import FileStore

PIN = "Port/PortConfigSet/PortContainers/PortContainer_P10/PortPins/PortPin_P10_2"
P83 = "Port/PortConfigSet/PortContainers/PortContainer_P08/PortPins/PortPin_P08_3"
GRP = "Adc/AdcConfigSet/AdcHwUnit_0/AdcGroup_Wiper"

PUSHED = {
    f"{PIN}#": "PortPin", f"{PIN}#PortPinMode": "TAUD0_TO2",
    f"{P83}#PortPinDirection": "PORT_PIN_OUT",
    f"{GRP}#AdcGroupPriority": "2", f"{GRP}#AdcGroupTriggSrc": "",
    "SWC/MirrorFold_SWC#port:R_FoldReq": "Require If_FoldReq",
}
PLAN_AT_PUSH = {f"{PIN}#PortPinMode": "TAUD0_TO2", f"{P83}#PortPinDirection": "PORT_PIN_OUT", f"{GRP}#AdcGroupPriority": "2"}
FIND_AT_PUSH = [
    {"severity": "Error", "module": "Port", "path": PIN, "field": "PortPinMode", "rule": "mode", "message": "Mode TAUD0_TO2 is not available"},
    {"severity": "Error", "module": "Adc", "path": GRP, "field": "AdcGroupTriggSrc", "rule": "mandatory", "message": "Trigger source missing"},
    {"severity": "Warning", "module": "Adc", "path": GRP, "field": "AdcGroupPriority", "rule": "prio", "message": "Shared priority"},
    {"severity": "Info", "module": "Os", "path": "Os", "field": "", "rule": "i", "message": "just info"},
]


def _pushed() -> dict:
    st = {"baseline": None, "keep": {}, "settings": dict(ks.DEFAULT_SETTINGS), "history": [], "last": None}
    return ks.record_push(st, dict(PUSHED), FIND_AT_PUSH, dict(PLAN_AT_PUSH), "kp1")


def _edited() -> tuple[dict, list]:
    now = dict(PUSHED)
    now[f"{PIN}#PortPinMode"] = "GTM_TOM0_3"                 # fixes the mode error; studio unchanged
    now[f"{P83}#PortPinDirection"] = "PORT_PIN_IN"           # conflicts: the studio changed it too
    now[f"{GRP}#AdcGroupTriggSrc"] = "ADC_TRIGG_SRC_HW"      # fixes the trigger error; studio never sends it
    now["SWC/connector#MirrorFold_SWC.R_FoldReq"] = "BodyCtrl_SWC.P_FoldReq"   # added in K-Stack
    findings = [
        {"severity": "Warning", "module": "Adc", "path": GRP, "field": "AdcGroupPriority", "rule": "prio", "message": "Shared priority"},
        {"severity": "Error", "module": "Dio", "path": "Dio/DioConfig/DioPort_8/DioChannel_P08_3", "field": "", "rule": "dir", "message": "P08_3 is an input now"},
    ]
    return now, findings


def test_plan_map_and_keys():
    m = ks.plan_map([{"op": "set", "path": "Adc/G", "name": "P", "value": 3}, {"op": "ref", "path": "IoHwAb/E", "name": "R", "target": "/x"},
                     {"op": "insert", "parent": "Dio/DioConfig", "type": "DioPort", "name": "DioPort_8"}, {"op": "rename", "path": "a", "name": "b"}])
    assert m == {"Adc/G#P": "3", "IoHwAb/E#>R": "/x", "Dio/DioConfig/DioPort_8#": "DioPort"}
    assert ks.split_key("IoHwAb/E#>R") == ("IoHwAb", "IoHwAb/E", "R")
    assert [ks.kind_of(k) for k in ("A/b#x", "A/b#>r", "A/b#", "SWC/C#port:p")] == ["parameter", "reference", "container", "swc"]


def test_compare_finds_edits_conflicts_and_error_statuses():
    st = _pushed()
    now, findings = _edited()
    plan_now = {**PLAN_AT_PUSH, f"{P83}#PortPinDirection": "PORT_PIN_OUT_HIGH"}     # the studio changed this pin since the push
    r = ks.compare(st, now, findings, plan_now)
    by = {c["key"]: c for c in r["changes"]}
    assert set(by) == {f"{PIN}#PortPinMode", f"{P83}#PortPinDirection", f"{GRP}#AdcGroupTriggSrc", "SWC/connector#MirrorFold_SWC.R_FoldReq"}
    assert by[f"{P83}#PortPinDirection"]["conflict"] and by[f"{P83}#PortPinDirection"]["studio"] == "PORT_PIN_OUT_HIGH"
    mode = by[f"{PIN}#PortPinMode"]
    assert not mode["conflict"] and mode["overwritten"] and mode["fixes"] == ["Mode TAUD0_TO2 is not available"]
    trig = by[f"{GRP}#AdcGroupTriggSrc"]
    assert not trig["overwritten"] and trig["fixes"] == ["Trigger source missing"] and trig["studio"] is None
    assert by["SWC/connector#MirrorFold_SWC.R_FoldReq"]["change"] == "added"
    assert r["summary"] == {"edited": 4, "conflicts": 1, "resolved": 2, "open": 1, "new": 1, "overwritten": 1}
    assert [e["status"] for e in r["errors"]] == ["new", "open", "resolved", "resolved"]     # infos are not on the list


def test_adopt_keeps_kstack_values_and_leaves_undecided_for_later():
    st = _pushed()
    now, findings = _edited()
    plan_now = {**PLAN_AT_PUSH, f"{P83}#PortPinDirection": "PORT_PIN_OUT_HIGH"}
    st, out = ks.adopt(st, now, findings, plan_now, {
        f"{PIN}#PortPinMode": "kstack", f"{P83}#PortPinDirection": "studio", f"{GRP}#AdcGroupTriggSrc": "kstack"})
    assert out == {"adopted": 2, "studio": 1, "later": 0, "keep": 2}
    # kept: what the studio would send over it, and what an import could replace (the push puts it back)
    assert st["keep"] == {f"{PIN}#PortPinMode": "GTM_TOM0_3", f"{GRP}#AdcGroupTriggSrc": "ADC_TRIGG_SRC_HW"}
    again = ks.compare(st, now, findings, plan_now)
    keys = {c["key"] for c in again["changes"]}
    # decided edits are the baseline now; the connector was not decided and shows again
    assert keys == {"SWC/connector#MirrorFold_SWC.R_FoldReq"}
    assert again["summary"]["resolved"] == 0 and again["summary"]["new"] == 0


def test_push_keeps_adopted_values_while_kstack_has_them():
    st = _pushed()
    now, findings = _edited()
    st, _ = ks.adopt(st, now, findings, PLAN_AT_PUSH, {f"{PIN}#PortPinMode": "kstack"})
    ks.record_push(st, now, findings, PLAN_AT_PUSH, "kp1")
    assert st["keep"] == {f"{PIN}#PortPinMode": "GTM_TOM0_3"}
    gone = dict(now); gone[f"{PIN}#PortPinMode"] = "TAUD0_TO2"
    ks.record_push(st, gone, findings, PLAN_AT_PUSH, "kp1")
    assert st["keep"] == {} and "no longer in K-Stack" in st["history"][0]["note"]


def test_api_round_trip(tmp_path):
    from fastapi.testclient import TestClient

    from app.api import kstack_sync as api
    from app.main import app

    projects = ProjectService(store=FileStore(data_dir=tmp_path / "data"))
    app.dependency_overrides[api.get_service] = lambda: WorkspaceService(project_service=projects)
    try:
        c = TestClient(app)
        p = projects.create("Sync ECU")
        assert c.get("/api/projects/nope/kstack-sync").status_code == 404
        s = c.get(f"/api/projects/{p.id}/kstack-sync").json()
        assert s["baseline"] is None and s["settings"] == {"beforePush": True, "onOpen": True, "autoAdopt": False}
        assert c.post(f"/api/projects/{p.id}/kstack-sync/adopt", json={"values": {}, "choices": {}}).status_code == 409
        # a project pushed before sync existed: the first sync sets the baseline
        first = c.post(f"/api/projects/{p.id}/kstack-sync/compare", json={"kstackProject": "kp1", "values": PUSHED, "findings": FIND_AT_PUSH}).json()
        assert first["hasBaseline"] is False and first["state"]["baseline"]["values"] == len(PUSHED)
        now, findings = _edited()
        r = c.post(f"/api/projects/{p.id}/kstack-sync/compare", json={"values": now, "findings": findings}).json()
        assert r["summary"]["edited"] == 4 and r["summary"]["conflicts"] == 0 and r["adopted"] is None
        assert r["state"]["last"]["summary"]["edited"] == 4 and r["state"]["history"][0]["kind"] == "sync"
        a = c.post(f"/api/projects/{p.id}/kstack-sync/adopt", json={"values": now, "findings": findings,
                                                                    "choices": {k["key"]: "kstack" for k in r["changes"]}}).json()
        assert a["adopted"] == 4 and a["state"]["baseline"]["reason"] == "adopt"
        assert c.post(f"/api/projects/{p.id}/kstack-sync/adopt", json={"values": now, "choices": {"x": "maybe"}}).status_code == 422
        st = c.put(f"/api/projects/{p.id}/kstack-sync/settings", json={"autoAdopt": True}).json()
        assert st["settings"]["autoAdopt"] is True and st["settings"]["beforePush"] is True
        more = dict(now); more[f"{GRP}#AdcGroupPriority"] = "5"
        r = c.post(f"/api/projects/{p.id}/kstack-sync/compare", json={"values": more, "findings": findings}).json()
        assert r["adopted"]["adopted"] == 1                       # no conflict: adopted without asking
        b = c.post(f"/api/projects/{p.id}/kstack-sync/baseline", json={"kstackProject": "kp1", "values": more, "findings": [], "aliases": {"Port/PortConfigSet/A": "Port/X/A"}}).json()
        assert b["baseline"]["reason"] == "push" and b["last"] is None
    finally:
        app.dependency_overrides.clear()


def test_plan_under_kstack_names_finds_conflicts_on_renamed_pins():
    # the studio's pin PortPin_HW_FogLamp went onto K-Stack's own pin P10_2 at the push
    ours = "Port/PortConfigSet/PortPin_HW_FogLamp"
    aliases = {ours: PIN, "Dio/DioConfig/DioPort_10/DioChannel_HW_FogLamp": "Dio/DioConfig/DioPort_P10/DioChannel_HW_FogLamp"}
    plan = ks.aliased({f"{ours}#PortPinMode": "TAUD0_TO2", f"{ours}/Sub#X": "1", "Dio/DioConfig/DioPort_10/DioChannel_HW_FogLamp#>Ref": "t",
                       "Adc/G#P": "2"}, aliases)
    assert plan == {f"{PIN}#PortPinMode": "TAUD0_TO2", f"{PIN}/Sub#X": "1", "Dio/DioConfig/DioPort_P10/DioChannel_HW_FogLamp#>Ref": "t", "Adc/G#P": "2"}
    st = {"baseline": None, "keep": {}, "settings": dict(ks.DEFAULT_SETTINGS), "history": [], "last": None}
    ks.record_push(st, dict(PUSHED), [], plan, "kp1", aliases)
    assert st["aliases"] == aliases
    now = dict(PUSHED); now[f"{PIN}#PortPinMode"] = "GTM_TOM0_3"
    later = ks.aliased({f"{ours}#PortPinMode": "TAUD0_TO4"}, aliases)        # the studio changed the same pin since
    r = ks.compare(st, now, [], later)
    assert r["changes"][0]["conflict"] and r["changes"][0]["studio"] == "TAUD0_TO4"


def test_edits_in_imported_modules_are_overwritten_unless_kept():
    assert ks.reimported(["dbc"]) >= {"Com", "CanIf", "PduR"} and "Dcm" not in ks.reimported(["dbc"])
    assert ks.reimported(["cdd"]) == {"Dcm", "Dem"} and ks.reimported([]) == set()
    com = "Com/ComConfig/ComIPdu_Diag#ComIPduSignalProcessing"
    st = _pushed(); st["baseline"]["values"][com] = "DEFERRED"
    now = dict(PUSHED); now[com] = "IMMEDIATE"
    r = ks.compare(st, now, [], PLAN_AT_PUSH, ks.reimported(["dbc"]))
    c = next(x for x in r["changes"] if x["key"] == com)
    assert c["overwritten"] and not c["conflict"] and c["studio"] is None
    st, _ = ks.adopt(st, now, [], PLAN_AT_PUSH, {com: "kstack", "SWC/MirrorFold_SWC#port:R_FoldReq": "kstack"})
    assert st["keep"] == {com: "IMMEDIATE"}                                  # SWC ports are K-Stack's anyway: not kept
    r = ks.compare(st, {**now, "x/y#z": "1"}, [], PLAN_AT_PUSH, ks.reimported(["dbc"]))
    assert all(not x["overwritten"] for x in r["changes"])
