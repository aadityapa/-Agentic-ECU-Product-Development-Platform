"""The Hardware Architecture Specification as a document (Word or PDF through report_doc), KARNEX 2026-12-09: "Need to
download hw architecture once all 8 steps complete as same as system architecture".

Section 1 is the hardware requirements (the accepted system requirements' HW-REQs with their allocation) and the
standards applied; sections 2 to 8 are the architecture as the page shows it, each point with the engineer's decision.
"""
from __future__ import annotations

from app.generate import report_doc

DECISION = {"accept": "Accepted", "include": "Included", "exclude": "Excluded"}


def _decision(points: dict, pid: str) -> str:
    p = next((x for x in points.get("points", []) if x["id"] == pid), None)
    d = (p or {}).get("decision")
    if not d:
        return "Open"
    return DECISION.get(d["decision"], d["decision"]) + (f": {d['reason']}" if d.get("reason") else "")


def blocks(d, spec: dict | None, points: dict) -> tuple[list, str]:
    st = d.stages.get("arch")
    status = "Approved" if st and st.status == "approved" else "Draft"
    out: list = [("title", f"Hardware Architecture Specification · {d.ecu or d.docId}"),
                 ("kv", [("Document", d.docId), ("Version", st.version if st else ""), ("Status", status),
                         ("Approved", f"{st.approvedAt} {st.approvedBy}".strip() if st and st.status == "approved" else "—"),
                         ("Made from", d.basedOn), ("Board", d.board), ("MCU", d.mcu),
                         ("ASIL target", d.asilTarget + ("" if d.asilStated else " (not stated)")),
                         ("Hardware specification", (f"v{spec['version']}" + ("" if spec["frozen"] else ", changed since"))
                          if spec and spec.get("version") else "not frozen yet"),
                         ("Points decided", f"{points.get('decided', 0)} of {len(points.get('points', []))}")])]
    out.append(("h", "1 Hardware requirements (HWE.1)"))
    if spec and spec.get("items"):
        reqs = [i for i in spec["items"] if i["kind"] != "standard"]
        out.append(("table", ["ID", "Requirement", "From", "Allocated to", "Decision"],
                    [[i["id"], i["text"], i.get("source", ""),
                      "; ".join(" · ".join(x for x in (a.get("element"), a.get("interface"), a.get("pin")) if x)
                                for a in i.get("allocation", [])),
                      {"accepted": "Accepted", "edited": "Edited", "excluded": f"Excluded: {i.get('reason', '')}"}.get(i["state"], "Open")]
                     for i in reqs]))
        out.append(("h", "Standards applied"))
        out.append(("table", ["Item", "Standard", "Topic", "Decision"],
                    [[i["id"], i["standard"], i["topic"],
                      "Excluded: " + i.get("reason", "") if i["state"] == "excluded" else ("Applies" if i["state"] else "Open")]
                     for i in spec["items"] if i["kind"] == "standard"]))
    else:
        out.append(("table", ["ID", "Requirement", "Derived from", "Verification", "ASIL", "Element"],
                    [[r.id, r.text, r.source, r.verification, r.asil, r.element] for r in d.requirements]))
    out.append(("h", "2 Static architecture (HWE.2 BP1)"))
    out.append(("table", ["Element", "Name", "Responsibility", "ASIL", "Decision"],
                [[e.id, e.name, e.responsibility, e.asil, _decision(points, e.id)] for e in d.elements]))
    out.append(("h", "3 Interfaces (HWE.2 BP1)"))
    out.append(("table", ["ID", "Type", "Between", "Characteristics", "Decision"],
                [[i.id, i.kind, i.between, i.characteristics, _decision(points, i.id)] for i in d.interfaces]))
    out.append(("h", "4 Dynamic behaviour (HWE.2 BP2)"))
    out.append(("table", ["Mode", "Supplies on", "Current", "Entry / exit", "Decision"],
                [[m.mode, m.supplies, m.current, m.entry, _decision(points, f"MODE-{m.mode}")] for m in d.modes]))
    out.append(("h", "5 Design decisions and alternatives (HWE.2 BP1)"))
    if d.mcuStudy.rationale:
        out.append(("p", d.mcuStudy.rationale))
    out.append(("table", ["MCU", "Total", "Notes", "Decision"],
                [[f"{c.vendor} {c.part}{' (chosen)' if c.chosen else ''}", str(c.total), c.notes, _decision(points, f"MCU-{c.part}")]
                 for c in d.mcuStudy.candidates]))
    out.append(("table", ["Decision", "Engineer"], [[t, _decision(points, f"DEC-{n:02d}")] for n, t in enumerate(d.decisions, 1)]))
    out.append(("h", "6 Resource and power budgets (HWE.2)"))
    out.append(("table", ["Resource", "Used", "Available", "Reserve", "Note", "Decision"],
                [[b.resource, str(b.used), str(b.available), f"{b.reservePct} %", b.note, _decision(points, f"BUD-{b.resource}")]
                 for b in d.budgets]))
    out.append(("h", "7 Safety, robustness and standards (ISO 26262-5)"))
    out.append(("table", ["Topic", "Measure", "Standard", "Decision"],
                [[s.topic, s.measure, s.standard, _decision(points, f"SAF-{n:02d}")] for n, s in enumerate(d.safety, 1)]))
    out.append(("h", "8 Traceability, verification and review (HWE.2 BP3 / BP4)"))
    out.append(("table", ["Check", "Result", "Detail"], [[t.check, "OK" if t.ok else "Open", t.detail] for t in d.trace]))
    if d.assumptions:
        out.append(("h", "Assumptions"))
        for a in d.assumptions:
            out.append(("p", f"• {a}"))
    return out, f"{d.docId} v{st.version if st else ''} · {status}"


def export_architecture(project_id: str, d, spec: dict | None, points: dict, fmt: str) -> tuple[bytes, str, str]:
    bl, footer = blocks(d, spec, points)
    data, media = report_doc.render(bl, fmt, footer)
    st = d.stages.get("arch")
    return data, media, f"{d.docId}_Hardware_Architecture_v{st.version if st else ''}.{fmt}"
