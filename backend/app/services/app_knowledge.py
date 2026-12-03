"""The application's own data as text for the knowledge base: the Karnex
boards with their pin tables, the ECU catalogue, the peripheral catalogue,
what is known about K-Stack, the manual, and the data of each project."""
from __future__ import annotations

import hashlib
import json
from pathlib import Path

from app.core.config import settings
from app.services import knowledge_base as kb

VERSION = "3"
_PROJECT_EXT = {".dbc", ".kdbc", ".ldf", ".txt", ".md", ".csv", ".h", ".c", ".log", ".json"}
_PROJECT_MAX = 600_000


def board_texts() -> list[tuple[str, str]]:
    from app.data.karnex_variants import RESOURCE_KEYS, RESOURCE_LABELS, all_variants
    from app.data.mcu_pins import mcu_pins_for
    from app.data.peripherals import peripherals_for

    out = []
    for v in all_variants():
        res = v.get("resources", {})
        lines = [f"Karnex board: {v['name']} (id {v['id']}).",
                 f"MCU: {v.get('mcu', '')}{' (assumed, confirm the part number)' if v.get('mcuAssumed') else ''}. "
                 f"Supply: {v.get('supply', 'n/a')}. Source document: {v.get('source', '')}.",
                 "Resources: " + "; ".join(f"{res[k]} x {RESOURCE_LABELS[k]}" for k in RESOURCE_KEYS if res.get(k)) + "."]
        if v.get("dedicated"):
            lines.append(f"Dedicated board: {v.get('dedicatedReason', 'made for specific ECUs')}.")
        for n in v.get("notes", []):
            lines.append(str(n))
        per = peripherals_for(v["id"])
        if per:
            lines.append("MCU peripherals: " + "; ".join(
                f"{p['label']} ({p.get('instances', '')}) - {p.get('help', '')}"
                + (f", K-Stack modules {', '.join(p['modules'])}" if p.get("modules") else "") for p in per) + ".")
        out.append((f"Board {v['name']}", "\n".join(lines)))
        pins = mcu_pins_for(v["id"])
        if pins:
            rows = [f"Pin table of {v['name']} ({v.get('mcu', '')}), from the HSIS document. "
                    "Columns: MCU pin, board signal, used as (pin function), description, direction."]
            block: list[str] = []
            for i, (pin, sig, used, desc, direction) in enumerate(pins):
                block.append(f"MCU pin {pin}: signal {sig}, used as {used}, {desc}, {direction}.")
                if len(block) == 12 or i == len(pins) - 1:      # a blank line keeps passages small
                    rows.append("\n".join(block))
                    block = []
            out.append((f"Pin table {v['name']}", "\n\n".join(rows)))
    return out


def catalogue_text() -> str:
    from app.services.ecu_select_service import EcuSelectService

    blocks: list[str] = ["ECU catalogue of this application: every ECU type with its usual inputs and outputs."]
    cur: list[str] = []
    for e in EcuSelectService().catalog():
        r = e.requirement
        io = ", ".join(f"{k} {getattr(r, k)}" for k in ("di", "ai", "wss", "hsOut", "lsOut", "hbridge", "pwmOut", "can",
                                                        "lin", "ethernet", "flexray", "kline") if getattr(r, k))
        cur.append(f"ECU {e.no}: {e.name} [{e.category}]. {e.primaryFunction}. Used in {e.typicalApplication}. "
                   f"Typical I/O: {io or 'none listed'}." + (f" Special: {', '.join(r.specials)}." if r.specials else ""))
        if len(cur) == 6:
            blocks.append("\n".join(cur))
            cur = []
    if cur:
        blocks.append("\n".join(cur))
    return "\n\n".join(blocks)


def index_app() -> int:
    """Store the application's own data. Cheap: done at start-up when missing
    or when the data version changed."""
    n = 0
    for title, text in board_texts():
        n += kb.add_text("app", title, text, f"app/boards/{title}", "board")
    n += kb.add_text("app", "ECU catalogue", catalogue_text(), "app/ecu_catalogue", "catalogue")
    here = Path(__file__).resolve().parent.parent
    notes = here / "data" / "kstack_notes.md"
    if notes.is_file():
        n += kb.add_text("app", "K-Stack Configurator notes", notes.read_text(encoding="utf-8"), "app/kstack_notes.md", "kstack")
    readme = here.parent.parent / "README.md"
    if readme.is_file():
        n += kb.add_text("app", "ECU AI Development Assistant manual", readme.read_text(encoding="utf-8", errors="replace"),
                         "README.md", "manual")
    kb.set_meta("appVersion", VERSION)
    kb.set_meta("appChunks", str(n))
    return n


def ensure_app() -> None:
    try:
        if kb.get_meta("appVersion") != VERSION:
            index_app()
    except Exception:  # noqa: BLE001
        pass


def _project_files(project_id: str) -> list[Path]:
    files: list[Path] = []
    base = Path(settings.data_dir) / project_id
    try:
        ws = json.loads((base / "workspace.json").read_text(encoding="utf-8"))
    except Exception:  # noqa: BLE001
        ws = {}
    for key, depth in (("aiData", 2), ("userData", 2)):
        folder = Path(ws.get(key) or "")
        if ws.get(key) and folder.is_dir():
            for p in sorted(folder.rglob("*")):
                if (p.is_file() and p.suffix.lower() in _PROJECT_EXT and "_removed" not in p.parts
                        and len(p.relative_to(folder).parts) <= depth + 1):
                    files.append(p)
    return files[:120]


def ensure_project(project_id: str | None) -> str:
    """Bring the project's own files (databases, notes, pin map, logs, the
    requirement documents) into the knowledge base. Returns the source name
    to search, '' when there is no such project."""
    if not project_id:
        return ""
    base = Path(settings.data_dir) / project_id
    if not base.is_dir():
        return ""
    source = f"project:{project_id}"
    try:
        files = _project_files(project_id)
        units = base / "units"
        unit_files = sorted(units.glob("*.json"))[:400] if units.is_dir() else []
        sig = hashlib.blake2b(digest_size=12)
        for p in [*files, *unit_files]:
            st = p.stat()
            sig.update(f"{p}|{st.st_size}|{int(st.st_mtime)}".encode())
        mark = sig.hexdigest()
        if kb.get_meta(f"sig:{source}") == mark:
            return source
        kb.clear_source(source)
        for p in files:
            if p.stat().st_size > _PROJECT_MAX:
                continue
            text = p.read_text(encoding="utf-8", errors="replace")
            kb.add_text(source, p.name, text, str(p), "project")
        req: list[str] = []
        for p in unit_files:
            try:
                data = json.loads(p.read_text(encoding="utf-8"))
            except Exception:  # noqa: BLE001
                continue
            for u in (data if isinstance(data, list) else [data]):
                if isinstance(u, dict) and u.get("content"):
                    req.append(str(u["content"]))
        if req:
            kb.add_text(source, "Requirement documents of the project", "\n\n".join(req), "requirements", "requirement")
        kb.set_meta(f"sig:{source}", mark)
    except Exception:  # noqa: BLE001
        pass
    return source
