"""Software architecture from what the earlier stages decided (KARNEX, 2026-12-09: "We have already fixed or selected the
hardware in System Engineering for a specific baseline. Later we have analyzed the System Specification Analysis stage in
Software Design and accepted the requirements then designed the Software Requirement. This architecture should be take
all the inputs from the stages").

No AI and no questions: every element says where it comes from.

* **Application layer**: the SWCs K-Stack makes (`kstack_autoconfig.components`, one per feature of the baseline, its
  signals as ports) with the approved software requirements applied (`kstack_swreq.apply`: their SWC, runnables, period,
  ports and Dem events), so the names are the ones K-Stack and the code use.
* **RTE**: a required port is connected to the SWC that provides the same port, to IoHwAb (a wired signal) or to Com
  (a CAN / LIN signal).
* **BSW**: the services the ECU needs for what it has: start-up and modes always; IoHwAb for wired signals; Com, PduR,
  CanIf, CanSM, CanTp, Dcm and Dem for CAN; LinIf and LinSM for LIN; Dem for the Dem events of the software
  requirements; NvM, MemIf and Fee when a requirement keeps data; WdgM and WdgIf for an ASIL feature.
* **MCAL**: the drivers of the finalized hardware signals (Dio, Adc, Pwm, Icu … from the channel plan), Can and Lin per
  channel, Mcu with the MCU and crystal, Port, Gpt for the OS tick, Wdg and Fls when the BSW needs them.
"""
from __future__ import annotations

import re

from app.models.ecu_arch import (BswModule, ConfigParam, McalModule, PimVariable, PortInterface, RteConnection,
                                 Runnable, Swc)

_NVM = re.compile(r"\b(nvm|non-?volatile|eeprom|readall|writeall|retain(?:ed)? (?:after|over|across) (?:reset|power))", re.I)
_ASIL = re.compile(r"\b([BCD])\b")


def _period(r: dict) -> float | None:
    m = re.match(r"\s*([0-9.]+)\s*s", str(r.get("MinimumStartInterval", "")))
    if r.get("EventText") != "TimingEvent" or not m:
        return None
    ms = float(m.group(1)) * 1000
    return round(ms, 3) if ms else None


def _cfg(*pairs) -> list[ConfigParam]:
    return [ConfigParam(name=n, value=v) for n, v in pairs if v not in (None, "", [])]


def _names(items: list[str], limit: int = 24) -> str:
    items = [i for i in items if i]
    return ", ".join(items[:limit]) + (f" … (+{len(items) - limit})" if len(items) > limit else "")


def build(*, sel, apps: list, comps: list[dict], channels: list[dict], swreq: dict, swr_rows: list[dict],
          env: dict, baseline_label: str, ecu_type: str) -> dict:
    """{swcs, rte, bsw, mcal, controller, toolchain, ide, inputs, findings} for EcuArchitecture."""
    hw = sel.hardware if sel else None
    findings: list[dict] = []
    feature_of = {}
    for a in apps:
        from app.generate.kstack_autoconfig import c_ident
        feature_of[f"{c_ident(a.name)}_SWC"] = a.name
    per_swc = {s["swc"]: s for s in (swreq or {}).get("swcs", [])}

    # ---------------------------------------------------------------- application layer
    swcs: list[Swc] = []
    provided: dict[str, str] = {}
    for c in comps:
        for p in c.get("Provides", []):
            provided.setdefault(p["Name"], c["Name"])
    for i, c in enumerate(comps):
        rep = per_swc.get(c["Name"]) or {}
        reqs = rep.get("requirements") or []
        ports = []
        for kind, direction in (("Provides", "provided"), ("Requires", "required")):
            for p in c.get(kind, []):
                if p.get("IoHwAb"):
                    src, el = f"IoHwAb entry {p['IoHwAb']} (wired signal)", p["IoHwAb"]
                elif p.get("Via"):
                    src, el = f"{p['Via'].upper()} signal {p.get('Signal', p['Name'])} through Com", p.get("Signal", p["Name"])
                else:
                    src, el = "between features", p["Name"]
                ports.append(PortInterface(name=p["Name"], kind="sender-receiver", direction=direction,
                                           elements=[el], description=f"{p.get('TypeName', '')} · {src}".strip(" ·")))
        runnables = [Runnable(name=r["Symbol"], event=r.get("EventText", "TimingEvent"), periodMs=_period(r),
                              description=("Initialisation" if r.get("EventText") == "InitEvent"
                                           else "From " + _names(reqs, 8) if reqs else "Cyclic main function of the feature"))
                     for r in c.get("Runnables", [])]
        feat = feature_of.get(c["Name"])
        src = []
        if feat:
            src.append(f"feature {feat}")
        if reqs:
            src.append(f"software requirements {_names(reqs, 10)}")
        elif feat:
            src.append("no approved software requirement yet: planned from the feature")
        if rep.get("dem"):
            src.append(f"Dem events: {_names(rep['dem'], 6)}")
        swcs.append(Swc(id=f"swc.{i}", name=c["Name"], feature=feat, kind="application", runnables=runnables, ports=ports,
                        pim=[PimVariable(name=v["Name"], type=v.get("TypeName", "uint8"), init=str(v.get("InitValue", "0")))
                             for v in c.get("Pims", [])],
                        description="From " + "; ".join(src) + "." if src else None))

    # ---------------------------------------------------------------- RTE
    rte: list[RteConnection] = []
    for c in comps:
        for p in c.get("Requires", []):
            to = f"{c['Name']}.{p['Name']}"
            if p.get("IoHwAb"):
                rte.append(RteConnection(fromRef=f"IoHwAb.{p['IoHwAb']}", toRef=to, kind="service (IoHwAb)"))
            elif p.get("Via"):
                rte.append(RteConnection(fromRef=f"Com.{p.get('Signal', p['Name'])}", toRef=to, kind=f"network ({p['Via'].upper()})"))
            elif provided.get(p["Name"]) and provided[p["Name"]] != c["Name"]:
                rte.append(RteConnection(fromRef=f"{provided[p['Name']]}.{p['Name']}", toRef=to, kind="sender-receiver"))
            else:
                findings.append({"level": "warning", "swc": c["Name"], "port": p["Name"],
                                 "text": f"{c['Name']}.{p['Name']} has no writer: no feature provides it and it is not a "
                                         "wired or network signal."})
        for p in c.get("Provides", []):
            if p.get("Via"):
                rte.append(RteConnection(fromRef=f"{c['Name']}.{p['Name']}", toRef=f"Com.{p.get('Signal', p['Name'])}",
                                         kind=f"network ({p['Via'].upper()})"))

    # ---------------------------------------------------------------- what the ECU has
    can = list(hw.canChannels) if hw else []
    lin = list(hw.linChannels) if hw else []
    net_ports = [p for c in comps for k in ("Provides", "Requires") for p in c.get(k, []) if p.get("Via")]
    can_used = bool(can) or any(p.get("Via") == "can" for p in net_ports)
    lin_used = bool(lin) or any(p.get("Via") == "lin" for p in net_ports)
    iohwab = sorted({r["iohwabName"] for r in channels if r.get("iohwab")})
    dem = sorted({d for s in (swreq or {}).get("swcs", []) for d in (s.get("dem") or [])})
    texts = " ".join([r.get("text", "") for r in swr_rows] + [getattr(a, "purpose", "") or "" for a in apps])
    nvm = bool(_NVM.search(texts))
    asil = sorted({m.group(1) for a in apps for m in [_ASIL.search(str(getattr(a, "asil", "") or "").upper().replace("ASIL", ""))] if m})
    periods = sorted({r.periodMs for s in swcs for r in s.runnables if r.periodMs})

    def bsw(name: str, cat: str, why: str, *cfg) -> BswModule:
        return BswModule(id=f"bsw.{name}", name=name, category=cat, description=why, config=_cfg(*cfg))

    bsw_mods = [
        bsw("EcuM", "services", "Start-up and shutdown of the ECU.", ("Wake-up sources", "as stated by the features")),
        bsw("BswM", "services", "Mode management of the BSW (start-up, run, shutdown)."),
        bsw("Os", "services", "Runs the runnables of the application layer.",
            ("Cyclic tasks (ms)", ", ".join(f"{p:g}" for p in periods) or "none yet"), ("SWCs", len(swcs))),
        bsw("Det", "services", "Development error tracing."),
    ]
    if iohwab:
        bsw_mods.append(bsw("IoHwAb", "ecu_abstraction", "Serves the finalized wired signals to the SWCs.",
                            ("Entries", len(iohwab)), ("Names", _names(iohwab))))
    if can_used or lin_used:
        bsw_mods += [bsw("Com", "services", "Network signals of the features.", ("Signals", len({p.get('Signal') for p in net_ports}))),
                     bsw("PduR", "services", "Routes the PDUs between Com, Dcm and the bus interfaces.")]
    if can_used:
        bsw_mods += [bsw("CanIf", "ecu_abstraction", "CAN interface of the CAN channels.", ("Controllers", len(can) or 1),
                         ("Channels", _names([f"{c.name or 'CAN'} {c.bitrate}{' FD' if c.canFd else ''}" for c in can]))),
                     bsw("CanSM", "services", "CAN state manager (bus-off recovery)."),
                     bsw("CanTp", "ecu_abstraction", "Transport protocol for diagnostics over CAN."),
                     bsw("Dcm", "services", "Diagnostic communication (UDS) over CAN.")]
    if can_used or dem:
        bsw_mods.append(bsw("Dem", "services", "Diagnostic events and fault memory.",
                            ("Events from the software requirements", len(dem)), ("Events", _names(dem, 12))))
    if lin_used:
        bsw_mods += [bsw("LinIf", "ecu_abstraction", "LIN interface of the LIN channels.", ("Channels", len(lin) or 1),
                         ("Roles", _names([f"{c.name or 'LIN'} {c.role} {c.bitrate}" for c in lin]))),
                     bsw("LinSM", "services", "LIN state manager.")]
    if nvm:
        bsw_mods += [bsw("NvM", "services", "A requirement keeps data over a reset or power cycle."),
                     bsw("MemIf", "ecu_abstraction", "Memory abstraction for NvM."),
                     bsw("Fee", "ecu_abstraction", "Flash EEPROM emulation for NvM.")]
    if asil:
        bsw_mods += [bsw("WdgM", "services", f"Watchdog supervision of the runnables (ASIL {'/'.join(asil)} features)."),
                     bsw("WdgIf", "ecu_abstraction", "Watchdog interface.")]

    # ---------------------------------------------------------------- MCAL
    mcu = getattr(sel, "mcu", "") or None
    by_module: dict[str, list[dict]] = {}
    for r in channels:
        if r.get("module") and r.get("status") != "none":
            by_module.setdefault(r["module"], []).append(r)
    xtal = float(getattr(hw, "crystalHz", 0) or 0) if hw else 0

    def mc(name: str, why: str, *cfg) -> McalModule:
        return McalModule(id=f"mcal.{name}", name=name, controller=mcu, description=why, config=_cfg(*cfg))

    mcal_mods = [mc("Mcu", "Clock and reset of the MCU.", ("MCU", mcu), ("Crystal", f"{xtal / 1e6:g} MHz" if xtal else "not stated")),
                 mc("Port", "Pin functions of the finalized signals.", ("Pins used", sum(len(r.get("pads", [])) for r in channels)))]
    for mod, rows in sorted(by_module.items()):
        if mod in ("Can", "Lin"):
            continue
        sigs = [r["signal"] for r in rows if r.get("signal") and not r.get("pad")]
        pending = [r["signal"] for r in rows if r.get("status") == "pending"]
        mcal_mods.append(mc(mod, f"Driver of {len(sigs)} finalized hardware signal(s).", ("Channels", len(rows)),
                            ("Signals", _names(sigs)), ("Not mapped yet", _names(pending))))
    for r in channels:                     # a finalized signal without its MCAL channel yet, and why
        if r.get("status") == "pending" and r.get("signal"):
            findings.append({"level": "warning", "swc": "", "port": r["signal"], "text": f"{r['signal']}: {r.get('note', '')}"})
    if can_used:
        mcal_mods.append(mc("Can", "CAN controllers of the CAN channels.", ("Controllers", len(can) or 1),
                            ("Bit rates", _names([c.bitrate for c in can]))))
    if lin_used:
        mcal_mods.append(mc("Lin", "LIN channels.", ("Channels", len(lin) or 1)))
    mcal_mods.append(mc("Gpt", "Timer of the OS tick."))
    if asil:
        mcal_mods.append(mc("Wdg", "Hardware watchdog for WdgM."))
    if nvm:
        mcal_mods.append(mc("Fls", "Flash driver for Fee / NvM."))

    # ---------------------------------------------------------------- what was read
    for f in (swreq or {}).get("findings", []):
        findings.append(f)
    if (swreq or {}).get("note"):
        findings.append({"level": "info", "swc": "", "port": "", "text": swreq["note"]})
    if not apps:
        findings.append({"level": "warning", "swc": "", "port": "",
                         "text": "The baseline holds no features: the application layer is empty."})
    approved = sum(1 for r in swr_rows if r.get("status") == "approved")
    inputs = {
        "baseline": baseline_label or "the live draft (Software Design has no baseline)",
        "ecu": getattr(sel, "ecuName", "") or ecu_type or "",
        "board": getattr(sel, "variantName", "") or "",
        "mcu": mcu or "",
        "crystal": f"{xtal / 1e6:g} MHz" if xtal else "",
        "signals": len(hw.signals) if hw else 0,
        "can": [f"{c.name or 'CAN'} {c.bitrate}{' FD' if c.canFd else ''}" for c in can],
        "lin": [f"{c.name or 'LIN'} {c.role} {c.bitrate}" for c in lin],
        "features": [a.name for a in apps],
        "swRequirements": {"total": len(swr_rows), "approved": approved, "used": (swreq or {}).get("used", 0)},
        "ide": env.get("ide", ""), "compiler": env.get("compiler", ""), "kstack": env.get("kstack", ""),
    }
    return {"swcs": swcs, "rte": rte, "bsw": bsw_mods, "mcal": mcal_mods, "controller": mcu,
            "toolchain": [env["compiler"]] if env.get("compiler") else [], "ide": env.get("ide") or None,
            "inputs": inputs, "findings": findings}
