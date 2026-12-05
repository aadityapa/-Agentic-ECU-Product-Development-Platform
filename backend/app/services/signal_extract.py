"""Named input and output signals from requirement documents.

Two sources:
- tables (Excel sheets, CSV, Word tables) with a column that names the signal
  and columns for its type, connector pin, MCU pin or load. A load-connection
  sheet is read row by row; nothing is guessed that the sheet states.
- the AI, which lists the signals a written specification mentions.

Each signal gets a kind (digital input, high-side output, ...), the device on
it ("Solenoid valve", "Lamp"), and where the sheet says so the connector and
MCU pin it should go to. The set-up wizard proposes a board pin for each and
the engineer confirms or corrects it."""
from __future__ import annotations

import csv
import io
import re
from pathlib import Path

from app.models.ecu_select import RequirementSignal

IO_KINDS = ("di", "ai", "wss", "hsOut", "lsOut", "hbridge", "pwmOut", "can", "lin", "ethernet", "flexray", "kline")
# what can be wired to a channel of each kind (the same lists as the wizard's)
OPTIONS = {
    "di": ["Active high", "Active low"],
    "ai": ["Voltage sensor", "Resistive sensor", "Ratiometric sensor"],
    "hsOut": ["Lamp", "Relay", "Solenoid valve", "Heater", "Other load"],
    "lsOut": ["Relay", "Solenoid valve", "LED", "Other load"],
    "hbridge": ["DC motor", "Linear actuator"],
    "pwmOut": ["Proportional valve", "Dimmed lamp", "Fan"],
}
MAX_SIGNALS = 1500        # an HSIS alone names several hundred; a cut list gives wrong counts


# ---------------------------------------------------------------- what a signal is
_TYPE_RULES: list[tuple[str, str]] = [
    ("wss", r"wheel[\s_-]*speed|\bWSS\b|frequency\s+in|freq(uency)?\s*input|hall"),
    ("hbridge", r"h[\s_-]*bridge|\bmotor\b|\bHB\b|full[\s-]*bridge"),
    ("pwmOut", r"\bPWM\b(?!\s*in)|analog(ue)?\s+out|proportional"),
    ("lsOut", r"low[\s_-]*side|\bLSD?\b|\bLS[_ ]?OUT|sink"),
    ("hsOut", r"high[\s_-]*side|\bHSD?\b|\bHS[_ ]?OUT|\bsource\b"),
    ("ai", r"analog(ue)?\s*(in|input)?|\bAI\b|\bADC\b|\bANI\b|\bAN[_ ]?IN"),
    ("di", r"digital\s*(in|input)?|\bDI\b|\bDIN\b|discrete|switch\s+input|\bbinary\s+in"),
    ("can", r"\bCAN\b"), ("lin", r"\bLIN\b"), ("ethernet", r"ethernet|\bETH\b"),
    ("flexray", r"flexray"), ("kline", r"k[\s_-]*line"),
]
_OUT_WORDS = r"output|\bout\b|\bDO\b|driver|actuat|drive"
# supply, ground and unused pins, also numbered or suffixed: GND_2, GND-2, GND1, BAT_IN, IGN_IN, VSS
_SKIP = re.compile(r"^((p|a|s|d)?gnd|ground|vss[a-z]?|vbat|bat(tery)?|\+?b\+?|kl\.?\s?(15|30|31)|ign(ition)?|vcc|vdd[a-z]?|vref[hl]?|"
                   r"5\s?v|3v3|supply|power|nc|n/?c|not\s*used|spare|reserved|-+)([\s_-]*(in|input|out|\d{1,2}))*$", re.I)
# the return wire of a sensor is not a second sensor: "WSS_RF Common", "APS1_RTN"
# lines that stay on the board (between the MCU and a transceiver, memory or debugger) and supply rails
_BOARD = re.compile(r"^(tx|rx)[_-]?(can|lin|uart|eth)\d*$|^(can|lin|uart|spi|i2c|lpuart|lpspi|lpi2c)\d*[_-](tx|rx|en|stb|scl|sda|sck|clk|miso|mosi|cs|nss)\w*$|"
                    r"(^|_)(scl|sda|sck|miso|mosi|swdio|swclk|swd|jtag|tck|tms|tdi|tdo|xtal|extal|nreset|reset)(_|$)|^dbg_|"
                    r"^(v?bat|ign|kl\s?\d\d)([\s_(]|$)|\(\+ve\)|[\s_](s|a|p|d)?gnd$|_v_ext$|sensor\s+supply", re.I)
_RETURN = re.compile(r"[\s_-](common|com|return|rtn|ret|gnd|ground|minus|neg|-)$", re.I)
_MCU_PORT = re.compile(r"^(PT[A-E]\d{1,2}|P\d{1,2}[._]\d{1,2}|P[A-K]\d{1,2}|ADC\d?_?(SE)?\d+[a-z]?|FTM\d_CH\d|AN\d{1,3}|A?VSS[A-Z]?|A?VDD[A-Z]?|VREF[HL]|"
                       r"GPIO\d*|E?XTAL|(LP)?(I2C|SPI|UART)\d[_-]\w+|CAN\d[_-][TR]X|TIM\d+_CH\d)$", re.I)


def kind_of(name: str, type_text: str = "", device: str = "", direction: str = "") -> str:
    """Kind from the type column first, then from the name and device."""
    t = type_text.strip()
    d = direction.strip()
    # a direction cell that states the type ("Analog Input", "Digital Input", "Power Input") is the type
    if re.search(r"power|supply|ground", d, re.I):
        return "supply"
    if re.search(r"analog(ue)?\s*in", d, re.I):
        return "ai"
    if re.search(r"digital\s*in", d, re.I) and not re.search(_TYPE_RULES[0][1], f"{name} {t}", re.I):
        return "di"
    if t:
        for kind, pat in _TYPE_RULES:
            if re.search(pat, t, re.I):
                if kind == "di" and re.search(_OUT_WORDS, t, re.I):
                    return "hsOut"                     # "digital output"
                return kind
        if re.search(r"^\s*(input|in)\s*$", t, re.I):
            return "di"
        if re.search(r"^\s*(output|out)\s*$", t, re.I):
            return "hsOut"
    from app.services.hsis_import import classify

    kind, _ = classify(f"{name} {device}".strip())
    if kind in IO_KINDS:
        return kind
    text = f"{name} {device}"
    if re.search(r"sensor|temperature|pressure|level|position|potentiometer|NTC|voltage\s+sens", text, re.I):
        return "ai"
    if re.search(r"switch|button|pedal\s+switch|contact|request|wake", text, re.I):
        return "di"
    if re.search(r"valve|solenoid|lamp|light|relay|heater|horn|buzzer|indicator|led", text, re.I):
        return "lsOut" if re.search(r"low[\s_-]*side", type_text, re.I) else "hsOut"
    if direction.lower().startswith("in"):
        return "di"
    if direction.lower().startswith("out"):
        return "hsOut"
    return "other"


def option_of(kind: str, text: str) -> str:
    """What is wired to the channel, as one of the wizard's choices."""
    t = text.lower()
    rules = {
        "di": [("Active low", r"active[\s-]*low|to ground|gnd[\s-]*switch|pull[\s-]*up")],
        "ai": [("Resistive sensor", r"ntc|ptc|resistive|thermistor|temperature|potentiometer"),
               ("Ratiometric sensor", r"ratiometric|pressure|position|hall|5\s?v\s+sensor")],
        "hsOut": [("Solenoid valve", r"valve|solenoid"), ("Relay", r"relay"), ("Heater", r"heat"),
                  ("Lamp", r"lamp|light|bulb|indicator|led")],
        "lsOut": [("Solenoid valve", r"valve|solenoid"), ("Relay", r"relay"), ("LED", r"\bled\b|lamp|light")],
        "hbridge": [("Linear actuator", r"actuator|linear|flap")],
        "pwmOut": [("Fan", r"fan|blower"), ("Dimmed lamp", r"lamp|light|dimm"), ("Proportional valve", r"valve")],
    }
    for value, pat in rules.get(kind, []):
        if re.search(pat, t):
            return value
    opts = OPTIONS.get(kind, [])
    if kind == "hsOut" and opts:
        return "Other load"
    if kind == "lsOut" and opts:
        return "Other load"
    return opts[0] if opts else ""


def _slug(s: str) -> str:
    return re.sub(r"[^a-z0-9]+", "", s.lower())


# ---------------------------------------------------------------- tables
_COLS = {
    "name": r"signal|net|^name$|pin\s*name|function|description|load\s*name|i/?o\s*name|channel\s*name",
    "type": r"\btype\b|i/?o\s*type|kind|category|interface|driver|channel\s*type|^i/?o$|signal\s*type",
    "pin": r"connector|conn\.?\s*pin|harness|\bpin\b|pin\s*no|cavity|terminal",
    "mcu": r"mcu|µc|\buc\b|micro|controller|\bport\b|pad|\bgpio\b",
    "direction": r"direction|\bdir\b|in\s*/\s*out",
    "device": r"\bload\b|device|component|sensor|actuator|consumer|connected\s*to|part",
    "current": r"current|\bamp|\(a\)|rating|power|watt",
}


# columns that state the requirement of a signal (read when the table has them; never needed to find it)
_SPEC = {
    "min": r"^min\b|^minimum",
    "max": r"^max\b|^maximum",
    "resolution": r"resolution|\blsb\b",
    "unit": r"^unit",
    "sampling": r"sampl|debounce|filter",
    "init": r"^init|initial|default|start-?up|safe\s*state",
    "description": r"description|comment|remark",
}


def _spec_cols(row: list[str], taken: dict[str, int]) -> dict[str, int]:
    cells = [re.sub(r"\s+", " ", c or "").strip().lower() for c in row]
    out: dict[str, int] = {}
    for key, pat in _SPEC.items():
        for i, c in enumerate(cells):
            if c and i not in taken.values() and i not in out.values() and len(c) <= 40 and re.search(pat, c):
                out[key] = i
                break
    return out


def _header(row: list[str]) -> dict[str, int] | None:
    cells = [re.sub(r"\s+", " ", c or "").strip().lower() for c in row]
    if sum(1 for c in cells if c) < 2:
        return None
    col: dict[str, int] = {}
    # the more specific heads first, so "MCU pin" is not taken as the connector pin
    for key in ("mcu", "current", "direction", "type", "device", "pin", "name"):
        for i, c in enumerate(cells):
            if not c or i in col.values() or len(c) > 40:
                continue
            if key == "pin" and re.search(r"name|signal|mcu|µc|micro", c):
                continue
            if re.search(_COLS[key], c):
                col[key] = i
                break
    if "name" not in col:
        # "Function Description" on HSIS-like sheets, or a first text column next to a pin column
        if "device" in col and ("pin" in col or "type" in col):
            col["name"] = col.pop("device")
        else:
            return None
    if not ({"type", "pin", "mcu", "device", "direction"} & col.keys()):
        return None
    return col


_TABLES: dict[tuple, list] = {}


def tables_of(name: str, data: bytes) -> list[tuple[str, list[list[str]]]]:
    """(where, rows) for every table in an Excel, CSV or Word file. One analysis asks for the
    tables of a file several times (signals, applications, networks, overview): they are read once."""
    import zlib

    key = (Path(name).suffix.lower(), len(data), zlib.crc32(data))
    if key not in _TABLES:
        if len(_TABLES) > 64:
            _TABLES.clear()
        _TABLES[key] = _tables_of(name, data)
    return _TABLES[key]


def _tables_of(name: str, data: bytes) -> list[tuple[str, list[list[str]]]]:
    ext = Path(name).suffix.lower()
    out: list[tuple[str, list[list[str]]]] = []
    try:
        if ext in (".xlsx", ".xlsm"):
            import openpyxl

            wb = openpyxl.load_workbook(io.BytesIO(data), read_only=True, data_only=True)
            try:
                for ws in wb.worksheets:
                    rows = [["" if v is None else str(v).strip() for v in r] for r in ws.iter_rows(values_only=True)]
                    out.append((f"sheet {ws.title}", rows[:3000]))
            finally:
                wb.close()
        elif ext in (".csv", ".tsv"):
            text = data.decode("utf-8-sig", errors="replace")
            dialect = csv.Sniffer().sniff(text[:4000], delimiters=",;\t") if text.strip() else csv.excel
            out.append(("table", [[c.strip() for c in r] for r in csv.reader(io.StringIO(text), dialect)][:3000]))
        elif ext == ".docx":
            import docx

            doc = docx.Document(io.BytesIO(data))
            for i, t in enumerate(doc.tables, start=1):
                rows = []
                for r in t.rows:
                    cells, prev = [], None
                    for c in r.cells:
                        if c._tc is prev:          # merged cells repeat
                            continue
                        prev = c._tc
                        cells.append(c.text.strip())
                    rows.append(cells)
                out.append((f"table {i}", rows))
    except Exception:  # noqa: BLE001  (an unreadable file is reported by the text reader)
        return []
    return out


def from_tables(name: str, data: bytes) -> list[RequirementSignal]:
    signals: list[RequirementSignal] = []
    mcu_side: list[RequirementSignal] = []
    for where, rows in tables_of(name, data):
        col = None
        for hi, row in enumerate(rows[:15]):          # the head row is near the top
            col = _header(row)
            if col:
                break
        if not col:
            continue
        spec_col = _spec_cols(rows[hi], col)
        found: list[RequirementSignal] = []
        for ri, row in enumerate(rows[hi + 1:], start=hi + 2):
            cell = lambda k: (row[col[k]] if k in col and col[k] < len(row) else "").strip()  # noqa: E731
            nm = re.sub(r"\s+", " ", cell("name"))
            if not nm or _SKIP.match(nm) or _RETURN.search(nm) or _BOARD.search(nm) or len(nm) > 120:
                continue
            device, typ, direction = cell("device"), cell("type"), cell("direction")
            kind = kind_of(nm, typ, device, direction)
            if kind in ("nc", "power", "gnd", "ign", "supply"):
                continue
            # a general-purpose pin that the table says is an input is a digital input
            if kind not in IO_KINDS and re.match(r"\s*in(put)?\b", direction, re.I) and re.search(r"gpio|digital|\bdi\b|switch", f"{typ} {device}", re.I):
                kind = "di"
            cur = cell("current")
            # the type is shown as the kind already; current and direction are what is left to tell
            details = "; ".join(x for x in (f"{cur} A" if cur and not re.search(r"[a-z]", cur, re.I) else cur,
                                             direction if direction.lower() not in typ.lower() else "") if x)
            found.append(RequirementSignal(
                id="", name=nm, kind=kind if kind in IO_KINDS else "other", device=device,
                option=option_of(kind, f"{nm} {device} {typ}"), details=details[:160],
                pin=cell("pin")[:30], mcuPin=cell("mcu")[:40], direction=direction[:12],
                document=name, quote=f"{where}, row {ri}", source="table",
                spec={k: v[:120] for k, v in ({"type": typ, **{key: (row[i] if i < len(row) else "").strip()
                                                              for key, i in spec_col.items()}}).items() if v and v != "-"}))
        # a list where hardly any row has an input or output type (a list of ECUs, parts, documents)
        # is not a signal table: taking it would raise one "type not clear" question per row
        unknown = sum(1 for s in found if s.kind == "other")
        if len(found) >= 8 and unknown / len(found) >= 0.75:
            continue
        # the pin table of the microcontroller lists the same signals a second time, at the MCU side
        body = [r for r in rows[hi + 1:] if not any(re.fullmatch(r"(?i)not\s*used|n/?c|-+", c.strip()) for c in r)]
        ports = sum(1 for r in body if any(_MCU_PORT.match(c.strip()) for c in r))
        head_says = any(re.search(r"used as|alt(ernate)?\s*function|mcu\s*(port|function|pin\s*function)|port\s*name", c, re.I) for c in rows[hi])
        suffixed = sum(1 for s in found if re.search(r"_(uc|mcu)$", s.name, re.I))
        is_mcu = len(body) >= 8 and (ports / len(body) >= 0.6 or head_says or suffixed / max(1, len(found)) >= 0.4)
        (mcu_side if is_mcu else signals).extend(found)
    # the MCU pin table counts only when the document has no table of the connector's signals
    return signals if len(signals) >= 5 else signals + mcu_side


# ---------------------------------------------------------------- the AI's list
AI_PROMPT = (
    ' "signals": [{"name": "<signal or load as the document names it>", "kind": "<one of the keys>", '
    '"device": "<what is wired to it: sensor, switch, valve, lamp, motor ...>", "details": "<current, voltage, '
    'active level, frequency if stated>", "pin": "<connector pin if the document names one, else empty>", '
    '"quote": "<sentence it is named in, at most 160 characters>", "document": "<document name>"}]'
)
AI_RULES = (
    "signals: every individual input and output the documents name (sensors, switches, valves, lamps, motors, "
    "relays, network channels), at most 80, in document order. Leave signals out when the documents only give a "
    "total without names."
)


def from_ai(items: object, names: set[str], single: str) -> list[RequirementSignal]:
    out: list[RequirementSignal] = []
    if not isinstance(items, list):
        return out
    for it in items[:100]:
        if not isinstance(it, dict):
            continue
        nm = re.sub(r"\s+", " ", str(it.get("name") or "")).strip()[:120]
        if not nm or _SKIP.match(nm):
            continue
        kind = str(it.get("kind") or "")
        device = str(it.get("device") or "").strip()[:80]
        if kind not in IO_KINDS:
            kind = kind_of(nm, "", device)
        doc = str(it.get("document") or "")
        out.append(RequirementSignal(
            id="", name=nm, kind=kind if kind in IO_KINDS else "other", device=device,
            option=option_of(kind, f"{nm} {device} {it.get('details') or ''}"),
            details=str(it.get("details") or "").strip()[:160], pin=str(it.get("pin") or "").strip()[:30],
            document=doc if doc in names else single, quote=str(it.get("quote") or "").strip()[:200], source="ai"))
    return out


def merge(*lists: list[RequirementSignal]) -> list[RequirementSignal]:
    """One entry per signal name, earlier lists win (tables before the AI). Ids are given here."""
    seen: dict[str, RequirementSignal] = {}
    for lst in lists:
        for s in lst:
            key = _slug(s.name)
            if key and key not in seen:
                seen[key] = s
    out = list(seen.values())[:MAX_SIGNALS]
    for i, s in enumerate(out, start=1):
        s.id = f"s{i}"
    return out
