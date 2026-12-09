"""K-Stack's application layer from the approved software requirements (KARNEX, 2026-12-08: "Fix the GAP that AI Studio
should read the SWE requirement and based on it update the KSTACK Application layer and runnables and port interfaces").

`kstack_autoconfig.components` plans one SWC per feature from System Engineering (its signals as ports, an Init and a
cyclic MainFunction runnable). Once software requirements are approved (Software Design → Software requirements,
app/services/sw_requirements.py), they decide the application layer of the SWCs they are allocated to:

* **SWCs**: each SWC an approved requirement names; one not in the feature plan (renamed or new in the requirement) is
  added as an application SWC with an Init runnable.
* **Runnables**: per SWC, Init plus one TimingEvent runnable per runnable the approved requirements name, with their
  period (the shortest when two requirements give one runnable different periods: a finding says so). These replace
  the feature's MainFunction.
* **Ports**: the ports of the approved requirements. A port the feature plan has (same name and direction) keeps its
  plan (IoHwAb entry and interface, network signal, data type); a new one is a sender-receiver port (a Com route makes it
  a network signal port). A port that an approved requirement puts in another SWC moves there. Plan ports no approved
  requirement of the SWC traces are kept, with a finding.
* **Dem events** named by the requirements are listed for the SWC; K-Stack's Dem service ports are connected by the
  K-Stack agent (`diagnosticOps`) as before.

SWCs no approved requirement is allocated to are left as the feature plan has them. With no approved requirement the
plan is the feature plan, and the report says why.
"""
from __future__ import annotations

import re

_IDENT = re.compile(r"[A-Za-z_][A-Za-z0-9_]*")


def _port_entry(p: dict, plan: dict[tuple[str, bool], dict]) -> dict:
    provide = p.get("direction") == "provide"
    have = plan.get((p["port"], provide))
    if have:
        return dict(have)
    route = p.get("route", "")
    entry = {"Name": p["port"], "Direction": 0 if provide else 1, "InterfaceName": "", "InitValue": "0",
             "TypeName": "uint16" if route.startswith("Com") else "uint8"}
    if route.startswith("Com") and p.get("signal"):
        entry.update(Via="lin" if "(LIN)" in route else "can", Signal=p["signal"])
    elif route.startswith("IoHwAb") and p.get("signal"):
        entry.update(Wired=True, Signal=p["signal"])    # the port mapping finds its hardware signal and IoHwAb entry
    return entry


def apply(comps: list[dict], approved: list[dict], total: int = 0) -> tuple[list[dict], dict]:
    """(components, report) with the approved software requirements applied. report: {used, total, swcs:
    [{swc, requirements, runnables, ports, dem, added}], findings: [{level, swc, port, text}], note}."""
    report: dict = {"used": len(approved), "total": total, "swcs": [], "findings": [], "note": ""}
    if not approved:
        report["note"] = ("No software requirement is approved yet: K-Stack's application layer is planned from the features."
                          if total else "No software requirement yet: K-Stack's application layer is planned from the features.")
        return comps, report
    out = [{**c, "Provides": [dict(p) for p in c["Provides"]], "Requires": [dict(p) for p in c["Requires"]],
            "Runnables": [dict(r) for r in c["Runnables"]]} for c in comps]
    by_name = {c["Name"]: c for c in out}
    plan_ports = {(p["Name"], k == "Provides"): p for c in comps for k in ("Provides", "Requires") for p in c[k]}
    groups: dict[str, list[dict]] = {}
    for r in approved:
        if not _IDENT.fullmatch(r.get("swc") or ""):
            report["findings"].append({"level": "error", "swc": r.get("swc", ""), "port": "",
                                       "text": f"{r['id']} names no valid SWC: it is left out of K-Stack."})
            continue
        groups.setdefault(r["swc"], []).append(r)
    # ports an approved requirement places: (name, provide) -> SWC
    placed = {(p["port"], p.get("direction") == "provide"): swc for swc, rs in groups.items() for r in rs for p in r.get("ports", [])}
    # a port moved to another SWC leaves the one the feature plan had it in
    for c in out:
        for key in ("Provides", "Requires"):
            c[key] = [p for p in c[key] if placed.get((p["Name"], key == "Provides"), c["Name"]) == c["Name"]]
    for swc, rs in groups.items():
        c = by_name.get(swc)
        added = c is None
        if added:
            c = {"Name": swc, "Category": "ApplicationSwComponentType", "Implementation": f"{swc}_Impl",
                 "MultipleInstantiation": False, "Provides": [], "Requires": [], "Pims": [],
                 "Runnables": [{"Symbol": f"{swc.removesuffix('_SWC')}_Init", "EventText": "InitEvent",
                                "CanBeInvokedConcurrently": False, "MinimumStartInterval": "0 s"}]}
            out.append(c)
            by_name[swc] = c
        # runnables: Init stays, the requirements' runnables replace the cyclic ones
        periods: dict[str, list[int]] = {}
        for r in rs:
            if r.get("runnable"):
                periods.setdefault(r["runnable"], []).append(int(r.get("periodMs") or 10))
        if periods:
            c["Runnables"] = [x for x in c["Runnables"] if x.get("EventText") == "InitEvent"]
            for name, ms in periods.items():
                if len(set(ms)) > 1:
                    report["findings"].append({"level": "warning", "swc": swc, "port": "",
                                               "text": f"{name} has periods {', '.join(f'{m} ms' for m in sorted(set(ms)))} in its requirements: "
                                                       f"{min(ms)} ms is used."})
                c["Runnables"].append({"Symbol": name, "EventText": "TimingEvent", "CanBeInvokedConcurrently": False,
                                       "MinimumStartInterval": f"{min(ms) / 1000:g} s"})
        # ports: those of the requirements, planned as the feature plan has them
        traced: set[tuple[str, bool]] = set()
        for r in rs:
            for p in r.get("ports", []):
                provide = p.get("direction") == "provide"
                traced.add((p["port"], provide))
                key = "Provides" if provide else "Requires"
                if any(x["Name"] == p["port"] for x in c[key]):
                    continue
                c[key].append(_port_entry(p, plan_ports))
        for key in ("Provides", "Requires"):
            for p in c[key]:
                if (p["Name"], key == "Provides") not in traced:
                    report["findings"].append({"level": "info", "swc": swc, "port": p["Name"],
                                               "text": "No approved software requirement of this SWC uses this port: kept from the feature plan."})
        report["swcs"].append({
            "swc": swc, "added": added, "requirements": [r["id"] for r in rs],
            "runnables": [{"name": n, "periodMs": min(ms), "requirements": [r["id"] for r in rs if r.get("runnable") == n]} for n, ms in periods.items()],
            "ports": [{"name": p["Name"], "direction": "provide" if k == "Provides" else "require",
                       "via": "IoHwAb" if p.get("IoHwAb") else ("network" if p.get("Via") else "RTE"),
                       "requirements": [r["id"] for r in rs if any(x["port"] == p["Name"] for x in r.get("ports", []))]}
                      for k in ("Provides", "Requires") for p in c[k]],
            "dem": sorted({d for r in rs for d in r.get("dem", [])}),
        })
    return out, report
