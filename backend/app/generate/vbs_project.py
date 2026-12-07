"""The bench as a Karnex VBS (VEH-SIM) project: project_create's arguments, and the update plan.

project_create does VBS's New Project wizard in one call (checks everything before writing) and returns the
start-validation report. An existing .kvbs is updated with the per-item tools (network_add, database_attach,
sysvar_define, tx_node_add, tx_frame_add/update, window_add, dashboard_create, panel_control_add, network_update),
compared against project_get detail:full. Nothing is ever removed: items the engineer added in VBS are left, and a
value the studio sent is changed again only while VBS still holds what the studio sent (`sent`), as the
file manifest does for files.

Shapes of project_get's answer are read defensively (TODO(VBS): confirm the key names of project_get detail:full).
"""
from __future__ import annotations

from pathlib import PurePosixPath, PureWindowsPath

from app.generate.bench_db import control_of, phys_range
from app.generate.test_env import _db_rel, dashboard_signals, ident, simulated

PROTOCOL = {"CAN": "Can", "CAN FD": "CanFd", "LIN": "Lin"}
MAX_CONTROLS = 60            # writable controls per simulated ECU's dashboard
GRAPH_SIGNALS = 8
BENCH_DASHBOARD = "Bench dashboard"
TELLTALE_WORDS = ("warn", "fault", "lamp", "telltale", "mil", "error", "fail")


def _join(folder: str, rel: str) -> str:
    if not folder:
        return rel
    if "\\" in folder or (len(folder) > 1 and folder[1] == ":"):
        return str(PureWindowsPath(folder) / PureWindowsPath(rel))
    return str(PurePosixPath(folder) / rel)


def kvbs_name(bench: dict) -> str:
    return ident(bench["project"]) or "Bench"


def kvbs_path(bench: dict, folder: str) -> str:
    return _join(folder, kvbs_name(bench) + ".kvbs")


def node_var(ecu: str) -> str:
    return f"Bench_{ident(ecu)}::NodeOn"


def _ref(channel: str, message: str, signal: str) -> dict:
    return {"network": channel, "message": message, "signal": signal}


def network(ch: dict, folder: str) -> dict:
    net = {"protocol": PROTOCOL.get(ch["kind"], "Can"), "name": ch["name"],
           "databases": [_join(folder, _db_rel(d)) for d in ch["databases"]],
           "hardware": ch.get("hardware") or "virtual"}
    if ch.get("bitrate"):
        net["baudrate"] = int(ch["bitrate"])
    if ch["kind"] == "CAN FD" and ch.get("dataBitrate"):
        net["fdDataBaudrate"] = int(ch["dataBitrate"])
    return net


def frames(ecu: dict) -> list[dict]:
    """One frame per message the simulated ECU sends: the DBC cycle time and start values.
    No cycle time in the database: periodMs 0 (VBS: not cyclic, sent on its key only; VBS's default would be 100 ms)."""
    out = []
    for m in ecu["messages"]:
        f: dict = {"message": m["name"], "periodMs": int(m["cycleMs"]) if m.get("cycleMs") else 0}
        sigs = {s["name"]: s["startPhys"] for s in m["signals"] if s.get("startPhys") is not None}
        if sigs:
            f["signals"] = sigs
        out.append(f)
    return out


def writable_kind(sig: dict) -> str:
    c = control_of(sig)
    if c == "dropdown":
        return "Segmented" if len(sig.get("values") or {}) <= 4 else "Dropdown"
    if c == "switch":
        return "Toggle"
    return "Slider"


def display_kind(sig: dict) -> str:
    vals = sig.get("values") or {}
    boolean = sig.get("size") == 1 or len(vals) == 2
    if boolean:
        return "Telltale" if any(w in sig["name"].lower() for w in TELLTALE_WORDS) else "Led"
    if vals:
        return "ValueDisplay"
    if sig.get("min") is not None and sig.get("max") is not None and sig["max"] > sig["min"]:
        return "Gauge"
    return "ValueDisplay"


def ecu_dashboard(ecu: dict) -> tuple[dict, int]:
    """Writable controls for every signal the simulated ECU sends (scale, unit, range and value table come
    from the database when VBS binds), and the node's on/off as a Toggle on its system variable."""
    controls, seen = [], set()
    for m in ecu["messages"]:
        for s in m["signals"]:
            if s["name"] in seen:
                continue
            seen.add(s["name"])
            controls.append({"kind": writable_kind(s), "text": s["name"], "bind": {"type": "signal", **_ref(ecu["channel"], m["name"], s["name"])}})
    left_out = max(0, len(controls) - MAX_CONTROLS)
    controls = controls[:MAX_CONTROLS]
    controls.insert(0, {"kind": "Toggle", "text": f"{ecu['name']} sending", "bind": {"type": "sysvar", "variable": node_var(ecu["name"])}})
    return {"name": f"{ecu['name']} (simulated)", "autoLayoutColumns": 3, "controls": controls}, left_out


def bench_dashboard(bench: dict) -> dict:
    controls = [{"kind": display_kind(s), "text": s["name"], "bind": {"type": "signal", **_ref(s["channel"], s["message"], s["name"])}}
                for s in dashboard_signals(bench)]
    return {"name": BENCH_DASHBOARD, "autoLayoutColumns": 4, "controls": controls}


def windows(bench: dict, folder: str) -> list[dict]:
    sigs = dashboard_signals(bench)
    key = [s for s in sigs if not s.get("values")][:GRAPH_SIGNALS] or sigs[:GRAPH_SIGNALS]
    return [
        {"kind": "trace", "title": "Trace"},
        *({"kind": "stats", "title": f"Bus statistics {ch['name']}", "network": ch["name"]} for ch in bench.get("channels", [])),
        {"kind": "graph", "title": f"{bench['dut']} key signals", "signals": [_ref(s["channel"], s["message"], s["name"]) for s in key]},
        {"kind": "signals", "title": f"{bench['dut']} signals", "signals": [_ref(s["channel"], s["message"], s["name"]) for s in sigs]},
        {"kind": "log", "title": "Logging", "logPath": _join(folder, "Logging/bench.blf"), "logFormat": "blf", "logStart": "measurement"},
    ]


def project_create_args(bench: dict, folder: str, overwrite: bool = False) -> dict:
    """project_create's arguments. folder "" writes relative paths (the offline file, run in the folder)."""
    sims = simulated(bench)
    dashboards, notes = [], []
    for e in sims:
        d, left = ecu_dashboard(e)
        dashboards.append(d)
        if left:
            notes.append(f"{e['name']}: {left} signals left off its dashboard (more than {MAX_CONTROLS}).")
    dashboards.append(bench_dashboard(bench))
    args = {
        "name": kvbs_name(bench), "folder": folder or ".", "overwrite": overwrite,
        "networks": [network(ch, folder) for ch in bench["channels"]],
        "systemVariables": [{"name": node_var(e["name"]), "type": "Int", "initialValue": "1", "min": 0, "max": 1,
                             "comment": f"1 = {e['name']} sends, 0 = stopped"} for e in sims],
        "transmitNodes": [{"network": e["channel"], "name": e["name"], "frames": frames(e)} for e in sims],
        "windows": windows(bench, folder),
        "dashboards": dashboards,
    }
    return {"args": args, "notes": notes}


def smoke_signal(bench: dict) -> dict | None:
    """One writable signal of a simulated ECU for the smoke check: set it, read it back."""
    for e in simulated(bench):
        for m in e["messages"]:
            for s in m["signals"]:
                lo, hi = phys_range(s)
                if control_of(s) == "slider" and hi > lo:
                    v = round(lo + (hi - lo) / 2, 3)
                    return {**_ref(e["channel"], m["name"], s["name"]), "value": int(v) if float(v).is_integer() else v}
    for e in simulated(bench):
        for m in e["messages"]:
            for s in m["signals"]:
                return {**_ref(e["channel"], m["name"], s["name"]), "value": 1}
    return None


# ------------------------------------------------------------------ updating an existing .kvbs
def _doc(current) -> dict:
    if not isinstance(current, dict):
        return {}
    for k in ("project", "kvbs", "document"):
        if isinstance(current.get(k), dict) and any(x in current[k] for x in ("networks", "dashboards", "transmitNodes", "txNodes")):
            return current[k]
    return current


def _items(doc: dict, *keys) -> list[dict]:
    for k in keys:
        v = doc.get(k)
        if isinstance(v, list):
            return [x for x in v if isinstance(x, dict)]
    return []


def _nm(item: dict, *keys) -> str:
    for k in keys or ("name",):
        if item.get(k):
            return str(item[k])
    return ""


def _low(s) -> str:
    return str(s or "").strip().lower()


def _sysvar_names(doc: dict) -> set[str]:
    out = set()
    for v in _items(doc, "systemVariables", "sysvars", "variables"):
        full = v.get("fullName") or (f"{v['namespace']}::{v['name']}" if v.get("namespace") and "::" not in str(v.get("name", "")) else v.get("name"))
        out.add(_low(full))
    return out


def _db_names(net: dict) -> set[str]:
    out = set()
    for d in net.get("databases") or []:
        p = d if isinstance(d, str) else (d.get("path") or d.get("file") or d.get("name") or "")
        out.add(_low(PureWindowsPath(str(p)).name))
    return out


def _control_key(c: dict) -> str:
    b = c.get("bind") or c.get("binding") or {}
    if isinstance(b, dict):
        if b.get("variable"):
            return "v:" + _low(b["variable"])
        if b.get("signal"):
            return "s:" + _low(b.get("message")) + "." + _low(b["signal"])
    return "t:" + _low(c.get("text") or c.get("name"))


def update_plan(project: str, desired: dict, current, sent: dict | None = None) -> dict:
    """The per-item ops that bring an existing .kvbs up to `desired` (project_create's args) without removing
    anything. sent: {key: value the studio last sent}; a value VBS holds that differs from it was changed by the
    engineer and is kept. Returns {ops:[{tool, arguments, key, why}], kept:[...], yours:[...], snapshot:{key: value}}."""
    sent = sent or {}
    doc = _doc(current)
    ops: list[dict] = []
    kept: list[str] = []
    snapshot: dict = {}

    def op(tool: str, why: str, key: str = "", value=None, **arguments):
        ops.append({"tool": tool, "arguments": {"project": project, **arguments}, "why": why, "key": key})
        if key:
            snapshot[key] = value

    def maybe_update(key: str, want, have, tool: str, why: str, **arguments):
        if want is None:
            return
        if have is None or have == want:
            snapshot[key] = want
            return
        if key in sent and sent[key] != have:
            kept.append(f"{why}: {have} (changed in VBS, kept)")
            snapshot[key] = sent[key]
            return
        op(tool, why, key, want, **arguments)

    # networks and their databases
    nets = {_low(_nm(n, "name", "alias")): n for n in _items(doc, "networks")}
    for net in desired["networks"]:
        cur = nets.get(_low(net["name"]))
        if cur is None:
            op("network_add", f"network {net['name']}", f"net:{net['name']}", True, **{k: v for k, v in net.items()})
            continue
        maybe_update(f"net:{net['name']}#baudrate", net.get("baudrate"), cur.get("baudrate"), "network_update",
                     f"{net['name']} bit rate", network=net["name"], baudrate=net.get("baudrate"))
        if "fdDataBaudrate" in net:
            maybe_update(f"net:{net['name']}#fdDataBaudrate", net["fdDataBaudrate"], cur.get("fdDataBaudrate"), "network_update",
                         f"{net['name']} data bit rate", network=net["name"], fdDataBaudrate=net["fdDataBaudrate"])
        have = _db_names(cur)
        for path in net["databases"]:
            if _low(PureWindowsPath(path).name) not in have:
                op("database_attach", f"{PureWindowsPath(path).name} on {net['name']}", f"db:{net['name']}|{PureWindowsPath(path).name}", True,
                   network=net["name"], path=path)

    # system variables
    have_vars = _sysvar_names(doc)
    for v in desired["systemVariables"]:
        if _low(v["name"]) not in have_vars:
            op("sysvar_define", f"system variable {v['name']}", f"var:{v['name']}", True, **v)

    # transmit nodes and their frames
    nodes = {(_low(n.get("network") or n.get("networkName")), _low(_nm(n, "name"))): n
             for n in _items(doc, "transmitNodes", "txNodes", "nodes")}
    by_name = {_low(_nm(n, "name")): n for n in nodes.values()}
    for node in desired["transmitNodes"]:
        cur = nodes.get((_low(node["network"]), _low(node["name"]))) or by_name.get(_low(node["name"]))
        if cur is None:
            op("tx_node_add", f"simulated node {node['name']}", f"node:{node['network']}|{node['name']}", True,
               network=node["network"], name=node["name"], frames=node["frames"])
            continue
        cur_frames = {_low(_nm(f, "message", "name")): f for f in _items(cur, "frames", "messages")}
        for f in node["frames"]:
            cf = cur_frames.get(_low(f["message"]))
            key = f"frame:{node['network']}|{node['name']}|{f['message']}"
            if cf is None:
                op("tx_frame_add", f"{node['name']} sends {f['message']}", key, True, network=node["network"], node=node["name"], **f)
            else:
                maybe_update(key + "#periodMs", f.get("periodMs"), cf.get("periodMs"), "tx_frame_update",
                             f"{f['message']} cycle time", network=node["network"], node=node["name"], message=f["message"],
                             periodMs=f.get("periodMs"))

    # windows
    titles = {_low(_nm(w, "title", "name")) for w in _items(doc, "windows")}
    for w in desired["windows"]:
        if _low(w["title"]) not in titles:
            op("window_add", f"window {w['title']}", f"win:{w['title']}", True, **w)

    # dashboards and their controls
    dashes = {_low(_nm(d, "name")): d for d in _items(doc, "dashboards", "panels")}
    for d in desired["dashboards"]:
        cur = dashes.get(_low(d["name"]))
        if cur is None:
            op("dashboard_create", f"dashboard {d['name']}", f"dash:{d['name']}", True, **d)
            continue
        have = {_control_key(c) for c in _items(cur, "controls", "widgets")}
        for c in d["controls"]:
            if _control_key(c) not in have:
                op("panel_control_add", f"{c['text']} on {d['name']}", f"ctl:{d['name']}|{_control_key(c)}", True, dashboard=d["name"], **c)

    # what the engineer has in VBS that the studio did not make: left as is
    want = {
        "network": {_low(n["name"]) for n in desired["networks"]},
        "node": {_low(n["name"]) for n in desired["transmitNodes"]},
        "window": {_low(w["title"]) for w in desired["windows"]},
        "dashboard": {_low(d["name"]) for d in desired["dashboards"]},
    }
    yours = [f"network {_nm(n, 'name')}" for n in _items(doc, "networks") if _low(_nm(n, "name", "alias")) not in want["network"]]
    yours += [f"node {_nm(n, 'name')}" for n in _items(doc, "transmitNodes", "txNodes", "nodes")
              if _low(_nm(n, "name")) not in want["node"] and not _nm(n, "name").startswith("Panel")]
    yours += [f"window {_nm(w, 'title', 'name')}" for w in _items(doc, "windows") if _low(_nm(w, "title", "name")) not in want["window"]]
    yours += [f"dashboard {_nm(d, 'name')}" for d in _items(doc, "dashboards", "panels") if _low(_nm(d, "name")) not in want["dashboard"]]
    return {"ops": ops, "kept": kept, "yours": yours, "snapshot": snapshot}


def create_snapshot(desired: dict) -> dict:
    """What project_create sent, as `sent` keys for the next update."""
    snap: dict = {}
    for net in desired["networks"]:
        snap[f"net:{net['name']}"] = True
        if net.get("baudrate"):
            snap[f"net:{net['name']}#baudrate"] = net["baudrate"]
        if net.get("fdDataBaudrate"):
            snap[f"net:{net['name']}#fdDataBaudrate"] = net["fdDataBaudrate"]
    for node in desired["transmitNodes"]:
        for f in node["frames"]:
            if f.get("periodMs"):
                snap[f"frame:{node['network']}|{node['name']}|{f['message']}#periodMs"] = f["periodMs"]
    return snap


def report_of(result) -> dict:
    """The start-validation report from project_create / project_validate: {ok, errors, warnings, items}.
    TODO(VBS): confirm the report's key names."""
    r = result if isinstance(result, dict) else {}
    rep = r.get("validation") or r.get("startValidation") or r.get("report") or r
    if not isinstance(rep, dict):
        rep = {}
    items = rep.get("issues") or rep.get("items") or rep.get("findings") or []
    errs = rep.get("errors")
    warns = rep.get("warnings")
    if isinstance(errs, list) or isinstance(warns, list):
        items = [*({"severity": "error", **(e if isinstance(e, dict) else {"message": str(e)})} for e in (errs or [])),
                 *({"severity": "warning", **(w if isinstance(w, dict) else {"message": str(w)})} for w in (warns or []))]
    norm = []
    for i in items if isinstance(items, list) else []:
        if isinstance(i, dict):
            norm.append({"severity": str(i.get("severity") or i.get("level") or "info").lower(),
                         "code": i.get("code") or i.get("id") or "", "message": i.get("message") or i.get("text") or str(i),
                         "where": i.get("where") or i.get("path") or i.get("item") or ""})
        else:
            norm.append({"severity": "info", "code": "", "message": str(i), "where": ""})
    n_err = sum(1 for i in norm if i["severity"].startswith("err"))
    n_warn = sum(1 for i in norm if i["severity"].startswith("warn"))
    ok = rep.get("ok", rep.get("valid", n_err == 0))
    return {"ok": bool(ok), "errors": n_err, "warnings": n_warn, "items": norm[:200]}
