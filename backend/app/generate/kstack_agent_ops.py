"""The configuration AI Studio wrote for K-Stack, as operations for the KStack Local Agent.

AI Studio writes the hardware side of a K-Stack project itself (Port from the pin map, Dio, Adc and
the other MCAL modules from the HSIS and the peripheral settings). Through the agent the project is
made by K-Stack's own engine on the engineer's PC, so the same configuration is replayed there:
every container of those modules becomes an "insert" (refused by K-Stack when it is already there,
which is fine) and every value a "set" or "ref". K-Stack checks each one as its own fields do.

The communication and diagnostic modules are left out: K-Stack builds them from the databases.
"""
from __future__ import annotations

import xml.etree.ElementTree as ET
from pathlib import Path

# modules whose content comes from the hardware setup, in the order they depend on each other
HARDWARE = ("Mcu", "Port", "Dio", "Gpt", "Wdg", "Adc", "Pwm", "Icu", "Ocu", "Spi", "I2c", "Uart", "Fls", "Eep", "IoHwAb")
MAX_OPS = 6000


def _text(el, tag: str) -> str:
    return (el.findtext(tag) or "").strip()


def _walk(c, parent: str, ops: list[dict]) -> None:
    name = _text(c, "ShortName")
    if not name:
        return
    path = f"{parent}/{name}"
    kind = _text(c, "DefinitionPath").rstrip("/").split("/")[-1]
    if kind and kind != name.split("/")[-1] or (kind and (_text(c, "IsList").lower() == "true")):
        ops.append({"op": "insert", "parent": parent, "type": kind, "name": name})
    for p in c.findall("./Params/ParamDto"):
        value = p.findtext("Value")
        if value is not None and value.strip() != "":
            ops.append({"op": "set", "path": path, "name": _text(p, "Name"), "value": value.strip()})
    for r in c.findall("./Refs/RefDto"):
        target = _text(r, "Target")
        if target:
            ops.append({"op": "ref", "path": path, "name": _text(r, "Name"), "target": target})
    for s in c.findall("./Subs/ContainerDto"):
        _walk(s, path, ops)


def ops_from_config(cfg_dir: Path, modules: list[str] | None = None) -> dict:
    """{"modules": [...], "operations": [...], "truncated": bool} for the hardware modules found in cfg_dir."""
    ops: list[dict] = []
    done: list[str] = []
    for mod in HARDWARE:
        f = cfg_dir / f"{mod}.xml"
        if (modules is not None and mod not in modules) or not f.is_file():
            continue
        try:
            root = ET.fromstring(f.read_text(encoding="utf-8-sig"))
        except (ET.ParseError, OSError):
            continue
        before = len(ops)
        for c in root.findall("./Containers/ContainerDto"):
            _walk(c, mod, ops)
        if len(ops) > before:
            done.append(mod)
    return {"modules": done, "operations": ops[:MAX_OPS], "truncated": len(ops) > MAX_OPS}
