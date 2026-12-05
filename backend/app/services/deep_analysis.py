"""Deep analysis: the AI studies every document in full, then writes one report.

The quick analysis asks the AI one narrow question about a short excerpt. Here
each prose document goes to the model whole, with high reasoning effort, and a
last call combines the findings with the counts the application made itself
(those counts are facts for the model: it explains them, it does not redo them).
It runs in the background because it takes minutes; the page asks for progress.
"""
from __future__ import annotations

import json
import threading
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

_JOBS: dict[str, dict] = {}
_LOCK = threading.Lock()
_PROSE = (".docx", ".pdf", ".txt", ".md", ".rtf", ".doc", ".html", ".htm", ".pptx", ".odt")
MAX_DOC_CHARS = 120_000
MAX_DOCS = 80


def provider():
    try:
        from app.ai.ai_service import get_provider

        prov = get_provider()
        return prov if getattr(prov, "name", "mock") == "openai" and hasattr(prov, "_chat") else None
    except Exception:  # noqa: BLE001
        return None


def _ask(prov, system: str, user: str, timeout: float) -> dict:
    messages = [{"role": "system", "content": system}, {"role": "user", "content": user}]
    try:
        raw = prov._chat(messages, effort="high", timeout=timeout, knowledge=False)  # noqa: SLF001
    except TypeError:
        raw = prov._chat(messages)  # noqa: SLF001
    try:
        return json.loads(raw)
    except (TypeError, ValueError):
        return {"text": str(raw)}


_DOC_SYSTEM = (
    "You are a senior automotive systems engineer reviewing one document of an ECU requirement package. "
    "Read the whole document carefully and report what it actually says. Do not guess: if something is not in "
    "the document, say it is not stated. Reply with JSON only:\n"
    '{"kind": "<feature specification | diagnostic specification | hardware/interface specification | other>", '
    '"title": "", "summary": "<5-8 sentences: purpose, behaviour, states and sequences>", '
    '"ecu": "<the ECU specified, its role>", "networks": ["<bus: nodes, speed>"], '
    '"inputs": "<what it reads, by CAN / LIN / hardwired / internal, with counts if the document gives them>", '
    '"outputs": "<what it drives, same split>", "requirements": "<how many numbered requirements, highest ASIL>", '
    '"diagnostics": "<DTCs, services, sessions it defines>", "safety": "<safety goals, safe state, timing>", '
    '"openPoints": ["<anything draft, missing, contradictory or needing confirmation>"]}'
)
_FINAL_SYSTEM = (
    "You are a senior automotive systems engineer. Write an engineering understanding of an ECU requirement package "
    "for the team that will build its software. You are given (1) FACTS the application counted itself from the files "
    "and (2) your own notes on each document. Rules: the FACTS are correct, use those numbers exactly and name their "
    "source; never add counts of different views together (a Tx/Rx matrix or a traceability sheet shows the same "
    "signals again); keep source facts apart from your interpretation; list conflicts and missing information "
    "plainly instead of smoothing them over; do not call a draft approved. Reply with JSON only: "
    '{"report": "<markdown>"}. The markdown has these sections: '
    "1. Executive understanding; 2. ECU identity and what it is not; 3. Networks and nodes; 4. Features and their "
    "responsibilities (a table: feature, responsibility, requirements, highest ASIL); 5. Behaviour understood from the "
    "specifications; 6. Signals and hardware I/O (per source, not summed); 7. Diagnostics; 8. Functional safety; "
    "9. Limitations, conflicts and review items; 10. Bottom line."
)


def start(files: list[tuple[str, bytes]], ecu_name: str = "") -> str:
    job = {"id": uuid.uuid4().hex[:12], "state": "running", "done": 0, "total": 0, "current": "Reading the files",
           "report": "", "error": "", "started": time.time(), "took": 0.0, "notes": []}
    with _LOCK:
        for k in [k for k, v in _JOBS.items() if time.time() - v["started"] > 6 * 3600]:
            del _JOBS[k]
        _JOBS[job["id"]] = job
    threading.Thread(target=_run, args=(job, files, ecu_name), daemon=True).start()
    return job["id"]


def get(job_id: str) -> dict | None:
    j = _JOBS.get(job_id)
    return None if j is None else {k: v for k, v in j.items() if k != "notes"} | {"took": round((time.time() - j["started"]) if j["state"] == "running" else j["took"], 1)}


def _run(job: dict, files: list[tuple[str, bytes]], ecu_name: str) -> None:
    try:
        from app.ai import injection_guard
        from app.services import requirement_scan

        prov = provider()
        if prov is None:
            raise RuntimeError("No AI is configured on this server (set OPENAI_API_KEY).")
        facts = requirement_scan.scan(files, ecu_name, fast=True)
        docs, texts = requirement_scan.read_documents(files, limit=MAX_DOC_CHARS)
        prose, seen = [], set()
        for name, text in texts:
            short = name.split(" › ")[-1]
            if Path(short).suffix.lower() in _PROSE and short not in seen:      # a copy inside a package is read once
                seen.add(short)
                prose.append((short, text))
        prose = prose[:MAX_DOCS]
        job["total"] = len(prose) + 1

        def one(item):
            name, text = item
            job["current"] = f"Studying {name}"
            try:
                note = _ask(prov, _DOC_SYSTEM, f"ECU: {ecu_name or 'not named'}\nDOCUMENT: {name}\n\n{injection_guard.sanitize(text)}", 300)
            except Exception as e:  # noqa: BLE001
                note = {"title": name, "summary": f"(could not be studied: {type(e).__name__})"}
            job["done"] += 1
            return name, note

        with ThreadPoolExecutor(max_workers=4) as pool:
            notes = list(pool.map(one, prose))
        job["notes"] = notes
        job["current"] = "Writing the report"
        fact_lines = [f"- [{i.group}] {i.label}: {i.value} (source: {i.source}){' NOTE: ' + i.note if i.note else ''}" for i in facts.overview]
        fact_lines += [f"- [Feature] {a.name}: {a.requirements} requirements, {a.asil or 'ASIL not stated'}, "
                       f"{len(a.inputs)} inputs, {len(a.outputs)} outputs, {a.dtcs} DTCs (source: {a.document})" for a in facts.applications]
        fact_lines += [f"- [Network source] {d.document}{' / ' + d.where if d.where else ''}: {d.bus}, nodes {', '.join(d.nodes[:20])}; "
                       + "; ".join(f"{n.name} sends {n.tx} receives {n.rx}" for n in d.nodeList[:20]) for d in facts.networks]
        fact_lines += [f"- [File not read] {d.name}: {d.error}" for d in facts.documents if not d.ok]
        body = ("ECU: " + (ecu_name or "not named") + "\n\nFACTS COUNTED BY THE APPLICATION\n" + "\n".join(fact_lines)
                + "\n\nNOTES PER DOCUMENT\n" + "\n\n".join(f"### {n}\n{json.dumps(x, ensure_ascii=False)[:6000]}" for n, x in notes))
        final = _ask(prov, _FINAL_SYSTEM, body[:400_000], 600)
        job["report"] = str(final.get("report") or final.get("text") or "").strip() or "The AI returned no report."
        job["done"] = job["total"]
        job["state"] = "done"
    except Exception as e:  # noqa: BLE001
        job["state"] = "failed"
        job["error"] = str(e) or type(e).__name__
    finally:
        job["took"] = time.time() - job["started"]
        job["current"] = ""
