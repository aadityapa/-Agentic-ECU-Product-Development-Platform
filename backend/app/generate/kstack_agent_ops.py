"""The configuration AI Studio wrote for K-Stack, as operations for the KStack Local Agent.

AI Studio writes the hardware side of a K-Stack project itself (Port from the pin map, Dio, Adc and
the other MCAL modules from the HSIS and the peripheral settings). Through the agent the project is
made by K-Stack's own engine on the engineer's PC, so the same configuration is replayed there.

* Every container that carries something to send becomes an "insert" first, its parents before it
  (K-Stack refuses an insert of what its project already has, which is fine). A container that the
  file holds at the module's top but whose AUTOSAR definition sits deeper (``GptChannel_Main`` is a
  ``Gpt/GptChannelConfigSet/GptChannelConfiguration``) is sent under its real parents.
* Every value becomes a "set", every reference a "ref"; K-Stack checks each one as its own fields do.
* Only AUTOSAR parameters are sent: their names start with the module's name (``GptChannelMode``,
  ``McuInitClock``). Anything else (``Device``, ``Channels``, ``OsTickMs`` …, from older generic
  module files) is listed under "skipped" and not sent.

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


def is_autosar_param(module: str, name: str) -> bool:
    """AUTOSAR parameter names start with their module's name (PortPinId, McuInitClock, IoHwAb…)."""
    return bool(name) and name.startswith(module)


def _defined(c, module: str) -> list[str]:
    """The container's definition below the module: /AUTOSAR/EcucDefs/Gpt/A/B -> [A, B]."""
    parts = [p for p in _text(c, "DefinitionPath").split("/") if p]
    return parts[parts.index(module) + 1:] if module in parts else []


def _walk(c, parent: str, depth: int, module: str, ops: list[dict], skipped: list[str]) -> None:
    name = _text(c, "ShortName")
    if not name:
        return
    defined = _defined(c, module)
    kind = defined[-1] if defined else name.split("_")[0]
    before: list[dict] = []
    if depth == 0 and len(defined) > 1:
        # written at the top of the module, defined deeper: send it under its real (single) parents
        for k in defined[:-1]:
            before.append({"op": "insert", "parent": parent, "type": k, "name": k})
            parent = f"{parent}/{k}"
    path = f"{parent}/{name}"
    mine: list[dict] = []
    for p in c.findall("./Params/ParamDto"):
        value = p.findtext("Value")
        pname = _text(p, "Name")
        if value is None or value.strip() == "":
            continue
        if not is_autosar_param(module, pname):
            skipped.append(f"{path}/{pname}")
            continue
        mine.append({"op": "set", "path": path, "name": pname, "value": value.strip()})
    for r in c.findall("./Refs/RefDto"):
        target = _text(r, "Target")
        if target:
            mine.append({"op": "ref", "path": path, "name": _text(r, "Name"), "target": target})
    for s in c.findall("./Subs/ContainerDto"):
        _walk(s, path, depth + 1, module, mine, skipped)
    if mine:                     # an empty container is left to K-Stack
        ops += before + [{"op": "insert", "parent": parent, "type": kind, "name": name}] + mine


def ops_from_config(cfg_dir: Path, modules: list[str] | None = None) -> dict:
    """{"modules", "operations", "truncated", "skipped"} for the hardware modules found in cfg_dir."""
    ops: list[dict] = []
    skipped: list[str] = []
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
            _walk(c, mod, 0, mod, ops, skipped)
        if len(ops) > before:
            done.append(mod)
    return {"modules": done, "operations": ops[:MAX_OPS], "truncated": len(ops) > MAX_OPS, "skipped": skipped}
