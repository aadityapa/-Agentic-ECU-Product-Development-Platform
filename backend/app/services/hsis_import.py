"""Add a board from its HSIS document.

A Hardware-Software Interface Specification in the Karnex layout (Word) holds
the connector tables ("Pin No | Function Description", one per connector) and
the microcontroller pin table ("Pin No | Signal Name | Used As | Function
Description | Direction"). This reads them, works out what every connector pin
is (input, output, bus, supply), counts the channels of each kind and stores
the result as a board next to the built-in ones, so it is offered for every
project from then on. Excel files with the same column heads are read too.

The board data is kept in <data>/_boards/<id>.json together with the document."""
from __future__ import annotations

import json
import re
import threading
from pathlib import Path

from app.core.config import settings

_lock = threading.Lock()
_cache: tuple[float, list[dict]] | None = None
KINDS = ("di", "ai", "wss", "hsOut", "lsOut", "hbridge", "pwmOut", "can", "lin", "ethernet", "flexray", "kline")


class HsisError(ValueError):
    """The document cannot be turned into a board; the message says why."""


# ---------------------------------------------------------------- store
def _dir() -> Path:
    d = Path(settings.data_dir) / "_boards"
    d.mkdir(parents=True, exist_ok=True)
    return d


def custom_boards() -> list[dict]:
    """Boards added from HSIS documents, oldest first."""
    global _cache
    d = Path(settings.data_dir) / "_boards"
    if not d.is_dir():
        return []
    files = sorted(d.glob("*.json"))
    stamp = sum(f.stat().st_mtime for f in files) + len(files) + hash(str(d)) % 1000
    with _lock:
        if _cache and _cache[0] == stamp:
            return _cache[1]
        out = []
        for f in files:
            try:
                b = json.loads(f.read_text(encoding="utf-8"))
                if b.get("id") and b.get("connectors"):
                    out.append(b)
            except Exception:  # noqa: BLE001
                continue
        out.sort(key=lambda b: b.get("addedAt", ""))
        _cache = (stamp, out)
        return out


def custom_board(board_id: str) -> dict | None:
    return next((b for b in custom_boards() if b["id"] == board_id), None)


def save(board: dict, filename: str = "", data: bytes | None = None) -> dict:
    from app.data.karnex_variants import VARIANTS

    if any(v["id"] == board["id"] for v in VARIANTS):
        raise HsisError("A built-in board already has this name. Give the board another name.")
    d = _dir()
    (d / f"{board['id']}.json").write_text(json.dumps(board, indent=1, ensure_ascii=False), encoding="utf-8")
    if data and filename:
        (d / f"{board['id']}{Path(filename).suffix.lower()}").write_bytes(data)
    try:                                            # the assistant knows the new board as well
        from app.services import app_knowledge

        app_knowledge.index_app()
    except Exception:  # noqa: BLE001
        pass
    return board


SCHEMATIC_TYPES = (".pdf", ".net", ".asc", ".xml", ".edif", ".edn", ".sch", ".kicad_sch", ".schdoc", ".dsn", ".zip")


def save_schematic(board_id: str, filename: str, data: bytes) -> str:
    """Keep the board's schematic beside its data (<id>.schematic<ext>); returns the file name as given."""
    ext = Path(filename).suffix.lower()
    if ext not in SCHEMATIC_TYPES:
        raise HsisError(f"A schematic is taken as {', '.join(SCHEMATIC_TYPES)}; {filename} is not one of them.")
    d = _dir()
    for old in d.glob(f"{board_id}.schematic.*"):
        old.replace(d / f"{old.name}.old")          # one schematic per board; the earlier one is kept aside
    (d / f"{board_id}.schematic{ext}").write_bytes(data)
    return Path(filename).name


def schematic_path(board_id: str) -> Path | None:
    if not re.fullmatch(r"[a-z0-9_]{3,60}", board_id or ""):
        return None
    d = Path(settings.data_dir) / "_boards"
    return next((f for f in sorted(d.glob(f"{board_id}.schematic.*")) if not f.name.endswith(".old")), None) if d.is_dir() else None


def delete(board_id: str) -> bool:
    d = Path(settings.data_dir) / "_boards"
    hit = False
    for f in d.glob(f"{board_id}.*") if re.fullmatch(r"[a-z0-9_]{3,60}", board_id or "") else []:
        gone = d / "_removed"
        gone.mkdir(exist_ok=True)
        f.replace(gone / f.name)                    # kept, not destroyed
        hit = True
    return hit


# ---------------------------------------------------------------- what a pin is
_NC = re.compile(r"^(|-+|nc|n/?c|n\.c\.?|not\s*used|not\s*connected|reserved|na|n/a|spare)$", re.I)
_WHEEL = r"(LF|RF|LR|RR|FL|FR|RL)"


def classify(signal: str) -> tuple[str, str]:
    """Connector signal -> (kind, group). The group ties the pins of one
    channel together (CAN0 high and low, both pins of a motor)."""
    from app.data.karnex_variants import _classify

    s = re.sub(r"\s+", " ", signal or "").strip()
    if _NC.match(s):
        return "nc", ""
    kind, group, _ = _classify(s)                   # the names the Karnex boards already use
    if kind != "other":
        return kind, group
    u = s.upper()
    m = re.search(r"CAN\s*[-_]?(\d)?\s*[-_ ]?\(?(H|L|HIGH|LOW)\b", u)
    if m:
        return "can", f"CAN{m.group(1) or 0}"
    if re.search(r"\bK[-_ ]?LINE\b", u):
        return "kline", "K-Line"
    m = re.search(r"\bLIN\s*[-_]?(\d)?\b", u)
    if m and "LINE" not in u:
        return "lin", f"LIN{m.group(1) or 0}"
    if re.search(r"FLEXRAY|\bB[MP]\b", u):
        return "flexray", "FlexRay"
    if re.search(r"ETHERNET|\bETH|100BASE|1000BASE|\bTRX[_ ]?[PN]\b|\bMDI", u):
        return "ethernet", "Ethernet"
    if re.search(r"\b(P|S|A|D)?GND\b|GROUND|\bKL\.?\s?31\b|\bVSS", u):
        return "gnd", "GND"
    if re.search(r"\bIGN|\bKL\.?\s?15\b", u):
        return "ign", "IGN"
    if re.search(r"\bV?BAT|\+B\b|\bB\+|\bKL\.?\s?30\b|\bUBAT|POWER SUPPLY|\bVIN\b", u):
        return "power", "BAT"
    if re.search(r"WSS|WHEEL[\s_-]*SPEED", u):
        w = re.search(_WHEEL + r"\b", u) or re.search(r"(\d+)", u)
        return "wss", f"WSS_{w.group(1)}" if w else "WSS"
    if re.search(r"SENSOR[\s_-]*SUPPLY|\bSUPPLY\b|\b5\s?V\b|\bVREF|\b3V3\b|_V_EXT\b", u):
        return "supply", "SENSOR_SUPPLY"
    m = re.search(r"\bM(\d+)[_ ]?(OUT)?[_ ]?([12AB+\-])?\b", u)
    if m and ("MOTOR" in u or m.group(2) or m.group(3)):
        return "hbridge", f"M{m.group(1)}"
    if re.search(r"H[\s-]*BRIDGE|MOTOR|\b(CW|CCW)\b|_(CW|CCW)_", u):
        return "hbridge", re.sub(r"[_\s]*(CW|CCW|[+\-]|POS|NEG|OUT[12AB]?)([_\s]*CTRL)?$", "", s, flags=re.I) or s
    if "PWM" in u:
        return "pwmOut", s
    if re.search(r"\bLS[_ ]|LOW[\s-]*SIDE|\bLSD", u):
        return "lsOut", s
    if re.search(r"\bAN[_ ]?IN|ANALOG|_ANI\b|\bAI[_ ]?\d|PRESSURE|TEMP|\bNTC|\bPTC|SENSOR|POTENTIOMETER|\bTS_|\bPS_", u):
        return "ai", s
    if re.search(r"\bHS[_ ]|HIGH[\s-]*SIDE|\bHSD|\bOUT[_ ]?\d|VALVE|SOLENOID|RELAY|LAMP|\bLED\b|_CTRL\b|INDICATOR|\bTIL\b|WARNING|BUZZER|HEATER|OUTPUT", u):
        return "hsOut", s
    if re.search(r"\bIP[-_ ]?\d|\bDI[_ ]?\d|\bDIN|SWITCH|\bSW\b|_SW\b|INPUT|_FF\b|STATUS|WAKE", u):
        return "di", s
    return "other", s


def _num(text: str, fallback: int) -> int:
    m = re.findall(r"\d+", text)
    return int(m[-1]) if m else fallback


def _rows(n: int) -> int:
    return 1 if n <= 6 else 2 if n <= 24 else 3 if n <= 36 else 4


def build_connectors(tables: list[tuple[str, list[tuple[str, str]]]]) -> list[dict]:
    """[(connector id, [(pin, signal)])] -> connectors in the form the boards use."""
    seen: dict[str, dict[str, int]] = {}            # kind -> group -> order
    out = []
    for cid, rows in tables:
        blocks: dict[str, list[dict]] = {}
        for pin, signal in rows:
            m = re.fullmatch(r"([A-Za-z]{0,2})\s*[-_]?(\d{1,3})", pin.strip())
            if not m:
                continue
            kind, group = classify(signal)
            order = 0
            if kind in KINDS or kind == "other":
                table = seen.setdefault(kind, {})
                if group not in table:
                    # buses keep their own number (CAN0, CAN1); the rest is counted from 1
                    table[group] = _num(group, len(table)) if kind in ("can", "lin") else len(table) + 1
                order = table[group]
            clean = "" if kind == "nc" else re.sub(r"\s+", " ", signal).strip()
            blocks.setdefault(m.group(1).upper(), []).append(
                {"pin": f"{m.group(1).upper()}{int(m.group(2))}", "signal": clean, "kind": kind, "group": group, "order": order})
        if blocks:
            out.append({"id": cid, "title": f"Connector {cid}",
                        "blocks": [{"prefix": p, "rows": _rows(len(pins)), "pins": pins} for p, pins in blocks.items()]})
    return out


def resources_of(connectors: list[dict]) -> dict[str, int]:
    groups: dict[str, set[str]] = {k: set() for k in KINDS}
    for c in connectors:
        for b in c["blocks"]:
            for p in b["pins"]:
                if p["kind"] in groups:
                    groups[p["kind"]].add(p["group"])
    return {k: len(v) for k, v in groups.items()}


# ---------------------------------------------------------------- reading the document
def _head(cells: list[str]) -> list[str]:
    return [re.sub(r"[^a-z#]", "", c.lower()) for c in cells]


def _is_connector(head: list[str]) -> bool:
    return (len([h for h in head if h]) in (2, 3) and bool(head) and head[0].startswith("pin")
            and any(h.startswith(("function", "signal", "description")) for h in head[1:]))


def _is_mcu(head: list[str]) -> bool:
    return (len(head) >= 4 and head[0].startswith("pin") and any(h.startswith("signal") for h in head)
            and any(h.startswith("usedas") for h in head))


def _tables_docx(data: bytes) -> tuple[str, list[tuple[str, list[list[str]]]], str]:
    import io

    try:
        import docx
        from docx.table import Table
        from docx.text.paragraph import Paragraph
    except Exception as e:  # noqa: BLE001
        raise HsisError("Word files cannot be read on this computer (python-docx is not installed).") from e
    try:
        doc = docx.Document(io.BytesIO(data))
    except Exception as e:  # noqa: BLE001
        raise HsisError("The file is not a readable Word document.") from e
    title, last, text, out = "", "", [], []
    for child in doc.element.body.iterchildren():
        if child.tag.endswith("}p"):
            t = Paragraph(child, doc).text.strip()
            if t:
                text.append(t)
                last = t
                if not title:
                    title = t
        elif child.tag.endswith("}tbl"):
            rows = []
            for r in Table(child, doc).rows:
                cells, prev = [], None
                for c in r.cells:                    # merged cells repeat: keep one
                    if c._tc is prev:
                        continue
                    prev = c._tc
                    cells.append(c.text.strip())
                rows.append(cells)
            out.append((last, rows))
    return title, out, "\n".join(text)


def _tables_xlsx(data: bytes) -> tuple[str, list[tuple[str, list[list[str]]]], str]:
    import io

    try:
        import openpyxl
    except Exception as e:  # noqa: BLE001
        raise HsisError("Excel files cannot be read on this computer (openpyxl is not installed).") from e
    try:
        wb = openpyxl.load_workbook(io.BytesIO(data), read_only=True, data_only=True)
    except Exception as e:  # noqa: BLE001
        raise HsisError("The file is not a readable Excel workbook.") from e
    out = []
    for ws in wb.worksheets:
        rows = [["" if v is None else str(v).strip() for v in r] for r in ws.iter_rows(values_only=True)]
        rows = [r for r in rows if any(r)]
        start = next((i for i, r in enumerate(rows) if r and _head(r)[0].startswith("pin")), None)
        if start is not None:
            out.append((f"Connector Number: {ws.title}", rows[start:]))
    return "", out, ""


_MCU = re.compile(r"\b(S32K\d{2,3}\w*|S32[GRZ]\d\w*|RH850[\w/]*|R7F\w+|TC[234]\d{2}\w*|ATSAM\w+|SAM ?[EDCV]\d{2}\w*|STM32\w+|MPC5\w+|SPC5\w+|CYT\w+|TMS570\w+)", re.I)
_VENDOR = (("NXP", r"^(S32|MPC)"), ("Renesas", r"^(RH850|R7F)"), ("Infineon", r"^(TC\d|CYT)"), ("Microchip", r"^(ATSAM|SAM)"),
           ("ST", r"^(STM32|SPC5)"), ("Texas Instruments", r"^TMS"))


_FREQ = r"(\d+(?:[.,]\d+)?)\s*(MHz|kHz)"
_CLOCK_WORD = r"crystal|xtal|quartz|resonator|oscillat|\bosc\b|main\s*osc|sosc|xosc|clock\s*in|clk_in"


def crystal_of(rows_and_text: list[str]) -> dict | None:
    """The crystal frequency the HSIS states: a frequency next to a crystal/oscillator word in one table
    row or sentence. {"hz", "quote"} or None. A real-time 32.768 kHz crystal is not the main clock."""
    best = None
    for line in rows_and_text:
        if not re.search(_CLOCK_WORD, line, re.I):
            continue
        for m in re.finditer(_FREQ, line, re.I):
            hz = float(m.group(1).replace(",", ".")) * (1e6 if m.group(2).lower() == "mhz" else 1e3)
            if hz < 1e6 or re.search(r"32[.,]768", m.group(0)):
                continue                           # the RTC crystal
            quote = re.sub(r"\s+", " ", line).strip()
            if best is None:
                best = {"hz": hz, "quote": quote[:160]}
    return best


def parse(filename: str, data: bytes, name: str = "", mcu: str = "") -> dict:
    """Read an HSIS document into a board. Raises HsisError with a plain reason."""
    ext = Path(filename or "").suffix.lower()
    if ext == ".docx":
        title, tables, text = _tables_docx(data)
    elif ext in (".xlsx", ".xlsm"):
        title, tables, text = _tables_xlsx(data)
    else:
        raise HsisError("Add the HSIS as a Word (.docx) or Excel (.xlsx) file. PDF and old .doc files cannot be read as tables.")

    conn_tables: list[tuple[str, list[tuple[str, str]]]] = []
    mcu_pins: list[list[str]] = []
    ids_seen: list[str] = []
    for heading, rows in tables:
        if not rows:
            continue
        head = _head(rows[0])
        if _is_mcu(head):
            col = {h: i for i, h in enumerate(head)}
            si = next(i for i, h in enumerate(head) if h.startswith("signal"))
            ui = next(i for i, h in enumerate(head) if h.startswith("usedas"))
            fi = next((i for i, h in enumerate(head) if h.startswith("function")), ui)
            di = next((i for i, h in enumerate(head) if h.startswith("direction")), None)
            del col
            for r in rows[1:]:
                r = r + [""] * (len(head) - len(r))
                if r[0]:
                    mcu_pins.append([r[0], r[si], r[ui], r[fi], r[di] if di is not None else ""])
        elif _is_connector(head) and len(rows) > 3:
            # "Connector Number: X1   Connector X2" names two tables: take them in turn
            found = re.findall(r"\b([A-Z]{1,3}\d{1,2})\b", heading.upper()) if "CONNECTOR" in heading.upper() else []
            cid = next((c for c in found if c not in ids_seen), None) or f"X{len(conn_tables) + 1}"
            while cid in ids_seen:
                cid = f"X{len(ids_seen) + 1}"
            ids_seen.append(cid)
            conn_tables.append((cid, [(r[0], r[1] if len(r) > 1 else "") for r in rows[1:] if r and r[0]]))
    if not conn_tables:
        raise HsisError("No connector table was found. The document needs a table with the columns "
                        "'Pin No' and 'Function Description' for each connector.")
    connectors = build_connectors(conn_tables)
    if not connectors:
        raise HsisError("The connector tables have no readable pin numbers.")
    resources = resources_of(connectors)
    if not any(resources.values()):
        raise HsisError("No input, output or network pin could be recognised in the connector tables.")

    stem = re.sub(r"^[0-9a-f]{8}-", "", Path(filename).stem)
    quoted = re.search(r"[‘'\"“]([^’'\"”]{2,60})[’'\"”]", title or "")
    board_name = (name or (quoted.group(1) if quoted else "") or stem).strip()[:60]
    if not re.search(r"ecu|board|unit|module", board_name, re.I):
        board_name += " ECU"
    found_mcu = mcu.strip() or (m.group(1) if (m := _MCU.search(text)) else "")
    vendor = next((v for v, pat in _VENDOR if re.match(pat, found_mcu, re.I)), "")
    cells = " ".join(" ".join(r) for _, rs in tables for r in rs) + " " + text
    lows = [float(x) for x in re.findall(r"\+B\s*<\s*([\d.]+)", cells)]
    highs = [float(x) for x in re.findall(r"\+B\s*>\s*(?:or\s*)?=?\s*([\d.]+)", cells)]
    supply = f"{min(lows):g}–{max(highs):g} V" if lows and highs and max(highs) > min(lows) else ""

    crystal = crystal_of([" | ".join(r) for _, rs in tables for r in rs] + text.split("\n"))
    pins = [p for c in connectors for b in c["blocks"] for p in b["pins"]]
    unknown = sorted({p["signal"] for p in pins if p["kind"] == "other"})
    per = _peripherals(mcu_pins)
    labels = {"di": "digital inputs", "ai": "analog inputs", "wss": "wheel-speed inputs", "hsOut": "high-side outputs",
              "lsOut": "low-side outputs", "hbridge": "H-bridge outputs", "pwmOut": "PWM outputs", "can": "CAN",
              "lin": "LIN", "ethernet": "Ethernet", "flexray": "FlexRay", "kline": "K-Line"}
    board_id = "hsis_" + (re.sub(r"[^a-z0-9]+", "_", board_name.lower()).strip("_")[:40] or "board")
    return {
        "id": board_id, "name": board_name, "tier": "From HSIS", "costRank": 2, "source": stem,
        "mcu": found_mcu or f"MCU not named in the HSIS ({len(mcu_pins)} pins)" if mcu_pins else found_mcu or "MCU not named in the HSIS",
        "mcuVendor": vendor, "mcuAssumed": not found_mcu, "supply": supply,
        "dedicated": False, "dedicatedReason": "", "targets": [], "pwmDedicated": resources.get("pwmOut", 0) > 0,
        "resources": resources, "features": [],
        "notes": [
            "Read from the HSIS document " + stem + ".",
            "Connectors " + ", ".join(f"{c['id']} ({sum(len(b['pins']) for b in c['blocks'])} pins)" for c in connectors) + ".",
            "; ".join(f"{n} x {labels[k]}" for k, n in resources.items() if n) + ".",
            *([f"{len(unknown)} signals could not be classified: {', '.join(unknown[:8])}{' ...' if len(unknown) > 8 else ''}."] if unknown else []),
            "Pin kinds were worked out from the signal names: check them on the pin step.",
        ],
        "connectors": connectors, "mcuPins": mcu_pins, "peripherals": per, "custom": True, "unknown": unknown,
        # the main crystal, when the HSIS states it (else the wizard asks the engineer)
        **({"crystal": {**crystal, "document": stem}} if crystal else {}),
    }


def _peripherals(mcu_pins: list[list[str]]) -> list[dict]:
    from app.data.peripherals import _COMMON_HELP, _MODULES

    text = " ".join(f"{p[1]} {p[2]} {p[3]}" for p in mcu_pins).upper()
    want = (("spi", "SPI", r"\bSPI|MOSI|MISO|\bSCK\b"), ("i2c", "I2C", r"\bI2C|\bSCL\b|\bSDA\b"),
            ("uart", "UART", r"\bUART|\bLPUART|\bSCI\b"), ("timer", "Timers / PWM", r"\bFTM|\bPWM|\bTIM\d|CAPTURE|\bTAU|\bGTM"),
            ("adc", "ADC", r"\bADC|\bAIN|ANALOG"), ("eeprom", "EEPROM", r"EEPROM"))
    out = []
    for pid, label, pat in want:
        n = len(set(re.findall(pat, text)))
        if n and pid in _COMMON_HELP:
            out.append({"id": pid, "label": label, "instances": "named in the HSIS", "help": _COMMON_HELP[pid],
                        "max": None, "modules": _MODULES.get(pid, [])})
    return out
