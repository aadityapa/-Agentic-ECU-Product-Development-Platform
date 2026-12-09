"""Port mapping: every SWC port to the signal it carries (KARNEX, 2026-12-09: "In Software Architecture under the
Software Design, It should map the all network signals (CAN Signals, Lin Signals) to the respective Network Databse
Signals if any imbugity then should error or warning which can be corrected. Hence While creating the Software
Archiecture then it should show the mapping of the actual Network signals or H/W Signals to the SWC modules. Hence
During the KSTACK SWC interface , use that understanding and map the ports").

One mapping, used twice: the Software Architecture shows it (with what to correct), and K-Stack's application layer is
planned from it (`WorkspaceService.autoconfig` and the .kpa), so the agent maps each network port to the Com signal of
the database signal named here and each wired port to its IoHwAb entry.

* **Network ports** (CAN / LIN): the database is the project's DBC / LDF files (K-Stack's inputs), read with the node
  this ECU is in each. A port is matched to a signal by name: the same name, or the sender / message name followed by
  the signal name (`BMS_HVReady` = sender BMS, signal HVReady). The direction must fit: a require port reads a signal
  the ECU receives, a provide port writes one it sends. One fit is mapped; several are ambiguous; a signal of the other
  direction is an error; none is an error. A name that only ends like a signal is a guess: listed to be confirmed.
  With no DBC / LDF, the communication matrices of the requirement documents give the names, but K-Stack imports
  only a DBC / LDF, so that is an error of its own.
* **Hardware ports**: the finalized hardware signals (System Engineering) and their IoHwAb entries (the channel plan).
  A port of the same name as a finalized signal is that signal, whatever the feature said; it becomes an IoHwAb client
  port when the signal has its IoHwAb entry.
* **Diagnostic (`Diag_*`) and network-management (`*_NM_*`) ports** are served by Dcm and CanNm, not Com.
* **Between features**: a require port another SWC provides.

The engineer's corrections are kept per port (`<data>/<project>/port_map.json`) and win over the matching.
"""
from __future__ import annotations

import json
import re
from pathlib import Path

_MAX_CANDIDATES = 8


def _norm(text: str) -> str:
    return re.sub(r"[^a-z0-9]", "", (text or "").lower())


def _tokens(text: str) -> set[str]:
    spaced = re.sub(r"([a-z0-9])([A-Z])", r"\1 \2", text or "")
    return {t for t in re.findall(r"[a-z0-9]+", spaced.lower()) if t not in ("the", "of", "to", "and", "signal", "sig")}


# ---------------------------------------------------------------- the engineer's corrections

def _file(data_dir: Path, project_id: str) -> Path:
    return Path(data_dir) / project_id / "port_map.json"


def load_choices(data_dir: Path, project_id: str) -> dict[str, dict]:
    try:
        raw = json.loads(_file(data_dir, project_id).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    got = raw.get("choices") if isinstance(raw, dict) else None
    return {k: v for k, v in (got or {}).items() if isinstance(v, dict)}


def save_choice(data_dir: Path, project_id: str, key: str, choice: dict | None, by: str = "", at: str = "") -> dict[str, dict]:
    """Keep (or with None, forget) the engineer's mapping of one port, "<SWC>.<port>"."""
    choices = load_choices(data_dir, project_id)
    if choice:
        choices[key] = {**choice, "by": by, "at": at}
    else:
        choices.pop(key, None)
    path = _file(data_dir, project_id)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps({"choices": choices}, indent=1), encoding="utf-8")
    return choices


# ---------------------------------------------------------------- the network database

def database(dbc_files: list, network_nodes: list, ecu_name: str = "") -> dict:
    """{signals, sources, notes}. A signal: {key, name, message, bus, channel, document, dir (tx | rx | ""), importable}.
    The DBC / LDF files K-Stack gets come first; with none, the communication matrices and network descriptions of the
    requirement documents (the node chosen in System Engineering), which K-Stack cannot import."""
    from app.services import network_scan

    signals: list[dict] = []
    sources: list[dict] = []
    notes: list[str] = []
    chosen = {(_norm(Path(n.document).name), n.where or ""): n for n in network_nodes or []}
    for d in dbc_files or []:
        if d.kind not in ("dbc", "ldf"):
            continue
        data = b""
        for p in (d.kstackPath, d.path):
            try:
                if p and Path(p).is_file():
                    data = Path(p).read_bytes()
                    break
            except OSError:
                continue
        if not data:
            notes.append(f"{d.name} could not be read: its signals are not in the mapping.")
            continue
        doc = (network_scan.from_ldf if d.kind == "ldf" else network_scan.from_dbc)(d.name, data)
        if not doc:
            notes.append(f"{d.name} holds no signals.")
            continue
        pick = chosen.get((_norm(d.name), ""))
        node = d.node or (pick.node if pick else "") or network_scan.suggest(doc.nodes, ecu_name)
        bus = "LIN" if d.kind == "ldf" else "CAN"
        n0 = len(signals)
        for s in doc.signals:
            direction = "tx" if node and s.sender == node else "rx" if node and node in s.receivers else ""
            signals.append({"key": f"{d.name}|{s.message}|{s.name}", "name": s.name, "message": s.message, "bus": bus,
                            "channel": d.channel, "document": d.name, "sender": s.sender, "dir": direction, "importable": True})
        sources.append({"document": d.name, "kind": d.kind, "bus": bus, "channel": d.channel, "node": node,
                        "signals": len(signals) - n0, "importable": True})
        if not node:
            notes.append(f"{d.name}: the node this ECU is is not set, so the direction of its signals is not known.")
    if sources:
        return {"signals": signals, "sources": sources, "notes": notes}
    for n in network_nodes or []:
        if not n.node:
            continue
        doc = f"{n.document}{f' ({n.where})' if n.where else ''}"
        n0 = len(signals)
        for direction, names in (("tx", n.tx), ("rx", n.rx)):
            for name in names:
                signals.append({"key": f"{doc}||{name}", "name": name, "message": "", "bus": n.bus or "CAN", "channel": "",
                                "document": doc, "sender": n.node if direction == "tx" else "", "dir": direction,
                                "importable": False})
        sources.append({"document": doc, "kind": "matrix" if n.where else Path(n.document).suffix.lstrip(".").lower() or "matrix",
                        "bus": n.bus or "CAN", "channel": "", "node": n.node, "signals": len(signals) - n0, "importable": False})
    return {"signals": signals, "sources": sources, "notes": notes}


def label(s: dict) -> str:
    where = " · ".join(x for x in (s["bus"] + (f" {s['channel']}" if s.get("channel") else ""),
                                   f"{s['message']}.{s['name']}" if s.get("message") else s["name"]) if x)
    return f"{where} ({s['document']}{', sent' if s['dir'] == 'tx' else ', received' if s['dir'] == 'rx' else ''})"


# ---------------------------------------------------------------- matching

def _same_word(a: str, b: str) -> bool:
    """The same word, or one written short: Temp / Temperature, Spd / Speed, Sts / Status."""
    if a == b:
        return True
    short, long_ = sorted((a, b), key=len)
    if len(short) < 3 or short[0] != long_[0] or short.isdigit() or long_.isdigit():
        return False
    if long_.startswith(short):
        return True
    it = iter(long_)
    return all(ch in it for ch in short)          # the letters of the short word, in order


def _network_candidates(names: list[str], signals: list[dict]) -> tuple[list[dict], str]:
    """(signals, how): how = exact | qualified | partial | similar."""
    keys = {_norm(n) for n in names if n}
    exact = [s for s in signals if _norm(s["name"]) in keys]
    if exact:
        return exact, "exact"
    qual = [s for s in signals if any(_norm(f"{pre}{s['name']}") in keys for pre in (s.get("sender", ""), s.get("message", "")) if pre)]
    if qual:
        return qual, "qualified"
    # one name ends in the other (BMS_Sts_HVReady / HVReady), or starts with it, shortened (MotorTemp / MotorTemperature)
    part = [s for s in signals if len(_norm(s["name"])) >= 4 and any(
        k.endswith(_norm(s["name"])) or _norm(s["name"]).endswith(k) or (min(len(k), len(_norm(s["name"]))) >= 6 and (
            k.startswith(_norm(s["name"])) or _norm(s["name"]).startswith(k))) for k in keys if len(k) >= 4)]
    if part:
        return part, "partial"
    want = set().union(*(_tokens(n) for n in names if n)) if names else set()
    scored = []
    for s in signals:
        # the signal's own words, and those of its message the port's name repeats (BMS of message BMS_Status)
        own = _tokens(s["name"])
        toks = own | {t for t in _tokens(s.get("message", "")) if any(_same_word(t, w) for w in want)}
        if want and own:
            hit = sum(1 for w in want if any(_same_word(w, t) for t in toks))
            j = hit / max(len(want), len(toks))
            if j >= 0.6:
                scored.append((j, s))
    scored.sort(key=lambda x: -x[0])
    return [s for _, s in scored[:_MAX_CANDIDATES]], "similar"


_HW_PREFIX = re.compile(r"^(hw|io|di|do|ai|ao|pwm)")


def _hw_candidates(names: list[str], hw: list, loose: bool = True) -> list:
    """The finalized hardware signals of the port's name; loose: also without a HW_ / DI_ … prefix on either side."""
    keys = {_norm(n) for n in names if n}
    exact = [s for s in hw if _norm(s.name) in keys]
    if exact or not loose:
        return exact
    bare = {_HW_PREFIX.sub("", k) for k in keys} - {""}
    return [s for s in hw if _HW_PREFIX.sub("", _norm(s.name)) in bare]


def _off_bus(name: str) -> str:
    if re.search(r"(^|_)NM[A-Z]{0,2}_", name):
        return "nm"
    if re.match(r"Diag_", name, re.I):
        return "diagnostic"
    return ""


def apply(comps: list[dict], db: dict, hw_signals: list, rows: list[dict], choices: dict[str, dict] | None = None,
          has_cdd: bool = False) -> tuple[list[dict], list[dict]]:
    """(mapping rows, findings), and every port of `comps` changed in place to carry what it is mapped to:
    a network port Via (can | lin), ComSignal, ComMessage, Channel, Database; a wired port IoHwAb, its service
    interface and type (moved to the require side: IoHwAb serves the SWC). Row: {swc, port, direction (in | out), kind
    (network | hardware | feature | diagnostic | nm), status (ok | chosen | check | ambiguous | direction | missing |
    info), level (ok | info | warning | error), target, candidates [{key, label}], note}."""
    from app.generate.kstack_autoconfig import ANALOG_IN, OUT_KINDS, PWM_KINDS, PWM_OUT, SERVICE_INTERFACES, iohwab_rows

    choices = choices or {}
    signals = db.get("signals", [])
    by_key = {s["key"]: s for s in signals}
    importable = any(s.get("importable") for s in db.get("sources", []))
    hw = list(hw_signals or [])
    hw_by = {_norm(s.name): s for s in hw}
    served = {_norm(r["signal"]): r for r in iohwab_rows(rows)}
    pending = {_norm(r["signal"]): r for r in rows if r.get("signal")}
    provided = {p["Name"]: c["Name"] for c in comps for p in c.get("Provides", [])}
    out: list[dict] = []
    findings: list[dict] = []
    writers: dict[str, list[str]] = {}

    def to_network(p: dict, s: dict) -> None:
        p.update(Via=s["bus"].lower(), Signal=p.get("Signal") or p["Name"], ComSignal=s["name"], ComMessage=s.get("message", ""),
                 Channel=s.get("channel", ""), Database=s["document"])
        p.pop("Wired", None)

    def to_hardware(c: dict, p: dict, sig, row: dict | None, was_out: bool) -> None:
        p.pop("Via", None)
        for k in ("ComSignal", "ComMessage", "Channel", "Database"):
            p.pop(k, None)
        p["HwSignal"] = sig.name
        if row:
            p.update(IoHwAb=row["iohwabName"], InterfaceName=SERVICE_INTERFACES[row["iohwab"]]["Name"], Direction=1,
                     TypeName={ANALOG_IN: "sint32", PWM_OUT: "uint16"}.get(row["iohwab"], "uint8"))
            p.pop("Wired", None)
            if was_out:                          # an IoHwAb client port is a require port, also for an output
                c["Provides"] = [x for x in c["Provides"] if x is not p]
                if not any(x["Name"] == p["Name"] for x in c["Requires"]):
                    c["Requires"].append(p)
        else:
            p["Wired"] = True

    done: set[int] = set()
    for c in comps:
        for kind_key, is_out in (("Provides", True), ("Requires", False)):
            for p in list(c.get(kind_key, [])):
                if id(p) in done:                    # moved to the require side above: mapped already
                    continue
                done.add(id(p))
                key = f"{c['Name']}.{p['Name']}"
                names = [p["Name"], p.get("Signal", "")]
                row = {"swc": c["Name"], "port": p["Name"], "direction": "out" if is_out else "in", "kind": "feature",
                       "status": "ok", "level": "ok", "target": "", "candidates": [], "note": ""}
                choice = choices.get(key)
                if choice:
                    kind = choice.get("kind")
                    if kind == "network" and choice.get("key") in by_key:
                        s = by_key[choice["key"]]
                        to_network(p, s)
                        row.update(kind="network", status="chosen", target=label(s), note=f"Chosen by {choice.get('by') or 'the engineer'}.")
                        if is_out:
                            writers.setdefault(s["key"], []).append(key)
                        out.append(row)
                        continue
                    if kind == "hardware" and _norm(choice.get("signal", "")) in hw_by:
                        sig = hw_by[_norm(choice["signal"])]
                        r = served.get(_norm(sig.name))
                        to_hardware(c, p, sig, r, is_out)
                        row.update(kind="hardware", status="chosen" if r else "missing", level="ok" if r else "warning",
                                   target=f"IoHwAb · {r['iohwabName']} ({sig.name})" if r else sig.name,
                                   note=f"Chosen by {choice.get('by') or 'the engineer'}."
                                   + ("" if r else f" {sig.name} has no IoHwAb entry yet: {(pending.get(_norm(sig.name)) or {}).get('note') or 'no MCAL channel'}."))
                        out.append(row)
                        continue
                    if kind == "feature":
                        p.pop("Via", None)
                        p.pop("Wired", None)
                        for k in ("ComSignal", "ComMessage", "Channel", "Database"):
                            p.pop(k, None)
                        w = provided.get(p["Name"])
                        row.update(status="chosen", target=f"{w}.{p['Name']}" if w and w != c["Name"] and not is_out else "RTE (between SWCs)",
                                   note="Chosen as a signal between SWCs, not on the network.")
                        out.append(row)
                        continue
                    row["note"] = "The earlier choice no longer exists in the database or the hardware; matched again. "

                net_hits, net_how = _network_candidates(names, signals) if signals else ([], "")
                # ---- a wired signal: the port of a finalized hardware signal of the same name (a network port only when
                # the database has no signal of its name)
                on_net = bool(p.get("Via")) and net_how in ("exact", "qualified")
                hw_hits = [] if on_net else _hw_candidates(names, hw, loose=not p.get("Via"))
                if p.get("IoHwAb") or p.get("Wired") or hw_hits:
                    row["kind"] = "hardware"
                    if p.get("IoHwAb"):
                        row["target"] = f"IoHwAb · {p['IoHwAb']}"
                        out.append(row)
                        continue
                    if len(hw_hits) == 1 and is_out and hw_hits[0].kind not in (*OUT_KINDS, *PWM_KINDS) and hw_hits[0].kind != "other":
                        row.update(status="direction", level="error", target=hw_hits[0].name,
                                   note=row["note"] + f"{hw_hits[0].name} is an input of the ECU ({hw_hits[0].kind}), but the port writes it.")
                        out.append(row)
                        continue
                    if len(hw_hits) == 1:
                        sig = hw_hits[0]
                        r = served.get(_norm(sig.name))
                        to_hardware(c, p, sig, r, is_out)
                        if r:
                            row["target"] = f"IoHwAb · {r['iohwabName']} ({sig.name})"
                        else:
                            why = (pending.get(_norm(sig.name)) or {}).get("note") or "it has no MCAL channel"
                            row.update(status="missing", level="warning", target=sig.name,
                                       note=row["note"] + f"{sig.name} has no IoHwAb entry yet: {why}.")
                    elif hw_hits:
                        row.update(status="ambiguous", level="warning", candidates=[{"key": s.name, "label": f"{s.name} ({s.kind})"} for s in hw_hits[:_MAX_CANDIDATES]],
                                   note=row["note"] + f"{len(hw_hits)} finalized hardware signals fit: choose one.")
                    else:
                        row.update(status="missing", level="error",
                                   note=row["note"] + f"{p.get('Signal') or p['Name']} is not one of the finalized hardware signals "
                                                      "(System Engineering): choose the signal it is.")
                    out.append(row)
                    continue

                off = _off_bus(p["Name"])
                if off and not (p.get("Via") and net_how == "exact"):
                    row.update(kind=off, status="info", level="info",
                               target="Dcm (DIDs from the diagnostic description)" if off == "diagnostic" else "CanNm (network management)",
                               note=("Diagnostic data is read and written by Dcm through the DIDs of the CDD, not by Com."
                                     + ("" if has_cdd else " The project has no diagnostic description (CDD) yet.")) if off == "diagnostic"
                               else "Network management data goes through CanNm / ComM, not Com.")
                    if off == "diagnostic" and not has_cdd:
                        row["level"] = "warning"
                    p["OffBus"] = "Dcm" if off == "diagnostic" else "CanNm"
                    out.append(row)
                    continue

                # ---- between features (no network route): the SWC that provides it
                if not p.get("Via"):
                    w = provided.get(p["Name"])
                    if not is_out and w and w != c["Name"]:
                        row["target"] = f"{w}.{p['Name']}"
                        out.append(row)
                        continue
                    fit = [s for s in net_hits if s["dir"] in ("tx" if is_out else "rx", "")]
                    if net_how == "exact" and len(fit) == 1:       # the network database has it: a network signal
                        to_network(p, fit[0])
                        row.update(kind="network", target=label(fit[0]),
                                   note=f"The network database has it, so it is {'sent' if is_out else 'read'} through Com.")
                        if is_out:
                            writers.setdefault(fit[0]["key"], []).append(key)
                        out.append(row)
                        continue
                    if is_out:
                        row["target"] = "RTE (between SWCs)"
                        out.append(row)
                        continue
                    row.update(status="missing", level="warning", target="", note="No SWC provides it, and it is not a wired or network signal.")
                    out.append(row)
                    continue

                # ---- a network signal
                row["kind"] = "network"
                if not signals:
                    row.update(status="missing", level="error", note="No CAN / LIN database in the project to map it to.")
                    out.append(row)
                    continue
                hits, how = net_hits, net_how
                want = "tx" if is_out else "rx"
                fit = [s for s in hits if s["dir"] in (want, "")]
                wrong = [s for s in hits if s["dir"] and s["dir"] != want]
                cands = [{"key": s["key"], "label": label(s)} for s in (fit or hits)[:_MAX_CANDIDATES]]
                if len(fit) == 1 and how in ("exact", "qualified"):
                    to_network(p, fit[0])
                    row["target"] = label(fit[0])
                    if fit[0]["dir"] == "":
                        row.update(status="check", level="warning", note="The node this ECU is in the database is not set: the direction is not checked.")
                    if is_out:
                        writers.setdefault(fit[0]["key"], []).append(key)
                elif len(fit) == 1:
                    row.update(status="check", level="warning", target=label(fit[0]), candidates=cands,
                               note=f"Only a similar name ({fit[0]['name']}) is in the database: confirm it or choose another.")
                elif fit:
                    row.update(status="ambiguous", level="warning", candidates=cands,
                               note=f"{len(fit)} {'sent' if is_out else 'received'} signals fit: choose the one this port carries.")
                elif wrong:
                    row.update(status="direction", level="error", candidates=cands,
                               note=f"{wrong[0]['name']} is {'received' if wrong[0]['dir'] == 'rx' else 'sent'} by this ECU in {wrong[0]['document']}, "
                                    f"but the port {'writes' if is_out else 'reads'} it.")
                else:
                    row.update(status="missing", level="error",
                               note=f"No signal named like {p.get('Signal') or p['Name']} in {', '.join(x['document'] for x in db.get('sources', []))}.")
                out.append(row)

    for k, who in writers.items():
        if len(who) > 1:
            for r in out:
                if f"{r['swc']}.{r['port']}" in who:
                    r.update(status="ambiguous", level="error", note=f"{by_key[k]['name']} is written by {len(who)} ports ({', '.join(who)}): "
                                                                     "a sent signal has one writer.")

    # ---- findings
    net = [r for r in out if r["kind"] == "network"]
    if net and not signals:
        findings.append({"level": "error", "swc": "", "port": "",
                         "text": f"No CAN / LIN database (DBC / LDF) in the project: {len(net)} network port(s) cannot be mapped to a "
                                 "network signal, and K-Stack's Com, PduR and CanIf stay empty. Add the DBC / LDF under K-Stack → "
                                 "Input files in K-Stack (and choose the node this ECU is)."})
    elif net and not importable:
        findings.append({"level": "error", "swc": "", "port": "",
                         "text": "The network signals come from the communication matrix of the requirement documents "
                                 f"({', '.join(s['document'] for s in db.get('sources', []))}). K-Stack imports a DBC / LDF only, so "
                                 "its Com has none of them: add the DBC / LDF under K-Stack → Input files in K-Stack."})
    for r in out:
        if r["level"] in ("warning", "error") and r["status"] != "info":
            findings.append({"level": r["level"], "swc": r["swc"], "port": r["port"],
                             "text": f"Port mapping {r['swc']}.{r['port']}: {r['note'] or r['status']}".strip()})
    findings += [{"level": "warning", "swc": "", "port": "", "text": n} for n in db.get("notes", [])]
    return out, findings


def summary(rows: list[dict], db: dict) -> dict:
    """Counts for the page: per kind and per status, and the databases read."""
    count: dict[str, int] = {}
    for r in rows:
        count[r["level"]] = count.get(r["level"], 0) + 1
    return {"ports": len(rows), "ok": count.get("ok", 0), "info": count.get("info", 0), "warnings": count.get("warning", 0),
            "errors": count.get("error", 0), "network": sum(1 for r in rows if r["kind"] == "network"),
            "hardware": sum(1 for r in rows if r["kind"] == "hardware"),
            "sources": db.get("sources", [])}
