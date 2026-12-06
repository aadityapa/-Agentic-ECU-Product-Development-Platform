"""Tier-1 peripheral settings (ADC resolution, PWM frequency, debounce …).

The few values an engineer sets per peripheral are listed in
data/peripheral_profile.json. Each field names the K-Stack module, the
container and the parameter(s) it lives in, so this code only finds and
changes values in the project's own Config/*.xml; it never rewrites a file
from scratch. When K-Stack renames a parameter only the profile changes.

Values are kept in <project>/peripheral_settings.json:
  values   {key: value the engineer chose}
  written  {key: raw text this application last wrote into the XML}
  links    {item key: {module: container ShortName}}   (engineer's choice)
If the XML holds another value than the one we wrote, K-Stack changed it after
us: the K-Stack value is taken over (the last change wins).
"""
from __future__ import annotations

import hashlib
import json
import re
from pathlib import Path

from lxml import etree

from app.core.config import settings

PROFILE_PATH = Path(__file__).resolve().parents[1] / "data" / "peripheral_profile.json"
FILE = "peripheral_settings.json"
MANIFEST = "ai_generated.json"           # same file kstack_hw_project keeps
BOM = b"\xef\xbb\xbf"
UNCONFIRMED_NOTE = ("Added by ECU AI Development Assistant with the AUTOSAR standard name; "
                    "not yet confirmed in this K-Stack version.")


class SettingsError(ValueError):
    pass


# ---------------------------------------------------------------- profile

def profile() -> dict:
    return json.loads(PROFILE_PATH.read_text(encoding="utf-8"))


def family(mcu: str, variant_id: str = "") -> str:
    m = (mcu or "").upper()
    if m.startswith("TC") or "AURIX" in m or variant_id == "high":
        return "AURIX"
    if "S32K" in m or variant_id == "abs":
        return "S32K"
    if "SAM" in m or variant_id == "ccm":
        return "SAM"
    if "RH850" in m or m.startswith("R7F") or variant_id == "low":
        return "RH850"
    return ""


def _fields(group: dict, fam: str) -> list[dict]:
    return [f for f in group["fields"] if not f.get("families") or not fam or fam in f["families"]]


# ---------------------------------------------------------------- XML files

def _sha(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def _norm(s: str) -> str:
    return re.sub(r"[^a-z0-9]", "", (s or "").lower())


def _fmt(x: float) -> str:
    """Plain decimal text (no exponent), as K-Stack writes its numbers."""
    x = float(x)
    if x == int(x) and abs(x) < 1e15:
        return str(int(x))
    s = f"{x:.12f}".rstrip("0").rstrip(".")
    return s if float(s) != 0 or x == 0 else f"{x:.9g}"


def _num(x: float):
    return int(x) if float(x) == int(x) else x


class ModuleFile:
    """One K-Stack Config/<Module>.xml, changed in place."""

    def __init__(self, cfg: Path, module: str, manifest: dict):
        self.module, self.path = module, cfg / f"{module}.xml"
        self.root = None
        self.owned = False
        self.changed = self.grew = False
        self.error = ""
        if not self.path.is_file():
            return
        raw = self.path.read_bytes()
        self.bom = raw.startswith(BOM)
        self.owned = manifest.get(module) == _sha(raw.decode("utf-8", errors="replace"))
        try:
            parser = etree.XMLParser(resolve_entities=False, no_network=True, huge_tree=False)
            self.root = etree.fromstring(raw[3:] if self.bom else raw, parser)
        except etree.XMLSyntaxError as e:
            self.error = f"{module}.xml could not be read ({e})."

    @property
    def ok(self) -> bool:
        return self.root is not None

    def containers(self, kind: str) -> list:
        out = []
        for e in self.root.iter("ContainerDto"):
            dp = (e.findtext("DefinitionPath") or "").strip()
            sn = (e.findtext("ShortName") or "").strip()
            if dp:
                if dp.rsplit("/", 1)[-1] == kind:
                    out.append(e)
            elif sn == kind or (sn.startswith(kind) and sn[len(kind):len(kind) + 1] in ("_",) + tuple("0123456789")):
                out.append(e)
        return out

    @staticmethod
    def _kind_of(e) -> str:
        dp = (e.findtext("DefinitionPath") or "").strip()
        return dp.rsplit("/", 1)[-1] if dp else (e.findtext("ShortName") or "").strip().split("_")[0]

    def container_named(self, kind: str, short: str):
        return next((c for c in self.containers(kind) if c.findtext("ShortName") == short), None)

    @staticmethod
    def param(container, names: list[str]):
        ps = container.find("Params")
        for name in names:
            for p in (ps if ps is not None else []):
                if p.findtext("Name") == name:
                    return p
        return None

    # -- growing the file (new containers / parameters), indented like K-Stack
    @staticmethod
    def _indent(el) -> str:
        return "  " * len(list(el.iterancestors()))

    def _append(self, parent, child) -> None:
        ind = self._indent(parent)
        if len(parent):
            parent[-1].tail = "\n" + ind + "  "
        else:
            parent.text = "\n" + ind + "  "
        child.tail = "\n" + ind
        parent.append(child)
        self.changed = self.grew = True

    @staticmethod
    def _fragment(xml: str, level: int):
        """Parse a new element and indent it for its place (level = depth in the file)."""
        el = etree.fromstring(xml)

        def ind(e, lv):
            if len(e):
                e.text = "\n" + "  " * (lv + 1)
                for c in e:
                    ind(c, lv + 1)
                    c.tail = "\n" + "  " * (lv + 1)
                e[-1].tail = "\n" + "  " * lv
        ind(el, level)
        return el

    def add_param(self, container, name: str, kind: int, meta: str, label: str, literals: list[str] | None,
                  note: str = ""):
        ps = container.find("Params")
        if ps is None:
            ps = etree.SubElement(container, "Params")
        lit = "".join(f"<string>{x}</string>" for x in (literals or []))
        xml = (f"<ParamDto><Name>{name}</Name><Kind>{kind}</Kind><Value></Value><Meta>{meta}</Meta>"
               + (f"<EnumLiterals>{lit}</EnumLiterals>" if lit else "<EnumLiterals/>")
               + f"<Required>false</Required><Label>{label}</Label>"
               + (f"<Description>{note}</Description>" if note else "") + "</ParamDto>")
        el = self._fragment(xml, len(list(ps.iterancestors())) + 1)
        self._append(ps, el)
        return el

    def _subs(self, container):
        subs = container.find("Subs")
        if subs is None:
            subs = etree.SubElement(container, "Subs")
        return subs

    def add_container(self, parent_kind: str, short: str, path: str, label: str, note: str):
        """A new list entry under its parent. A parent the file does not have yet (GptChannelConfigSet in a
        Gpt.xml that only has its general part) is added first, with its AUTOSAR definition, so the entry
        sits where K-Stack expects it and the agent can create it there."""
        parent = None
        if parent_kind:
            found = self.containers(parent_kind)
            if found:
                parent = self._subs(found[0])
            else:
                parts = [p for p in (path or "").split("/") if p]
                chain = parts[parts.index(self.module) + 1:-1] if self.module in parts else [parent_kind]
                where = self.root.find("Containers")
                for i, kind in enumerate(chain):
                    have = next((c for c in where.findall("ContainerDto") if self._kind_of(c) == kind), None)
                    if have is None:
                        dp = "/AUTOSAR/EcucDefs/" + "/".join([self.module] + chain[:i + 1])
                        xml = (f"<ContainerDto><ShortName>{kind}</ShortName><DefinitionPath>{dp}</DefinitionPath>"
                               "<IsList>false</IsList><LowerMult>0</LowerMult><UpperMult>1</UpperMult>"
                               "<Params/><Refs/><Subs/></ContainerDto>")
                        have = self._fragment(xml, len(list(where.iterancestors())) + 1)
                        self._append(where, have)
                    where = self._subs(have)
                parent = where
        if parent is None:
            parent = self.root.find("Containers")
        xml = (f"<ContainerDto><ShortName>{short}</ShortName><DefinitionPath>{path}</DefinitionPath>"
               "<IsList>true</IsList><LowerMult>0</LowerMult><UpperMult>2147483647</UpperMult>"
               f"<Label>{label}</Label><Description>{note}</Description>"
               "<Params/><Refs/><Subs/></ContainerDto>")
        el = self._fragment(xml, len(list(parent.iterancestors())) + 1)
        self._append(parent, el)
        return el

    def save(self, manifest: dict) -> None:
        if not self.changed:
            return
        body = etree.tostring(self.root, encoding="unicode")
        text = '<?xml version="1.0" encoding="utf-8"?>\n' + body + "\n"
        data = text.encode("utf-8")
        self.path.write_bytes((BOM + data) if self.bom else data)
        if self.owned:            # still ours: kstack_hw_project may keep updating it
            manifest[self.module] = _sha(data.decode("utf-8"))
        self.changed = False


def _literals(p) -> list[str]:
    el = p.find("EnumLiterals") if p is not None else None
    return [x.text or "" for x in el] if el is not None else []


def _fits(literal: str, match: str) -> bool:
    lit, m = (literal or "").upper(), (match or "").upper()
    if not m:
        return False
    if m.isdigit():
        return bool(re.search(rf"(?<!\d){m}(?!\d)", lit))
    return lit == m or lit.endswith("_" + m) or lit.startswith(m + "_") or f"_{m}_" in lit


# ------------------------------------------------------------- conversion

def to_raw(field: dict, value, p) -> str:
    """The engineer's value → the text written into <Value>."""
    conv = field.get("convert")
    if field["type"] == "choice":
        ch = next((c for c in field["choices"] if c["value"] == str(value)), None)
        if ch is None:
            raise SettingsError(f"{field['label']}: '{value}' is not one of the choices.")
        lits = _literals(p)
        if lits:
            hit = next((x for x in lits if _fits(x, ch["match"])), None)
            if hit is None:
                raise SettingsError(f"{field['label']}: K-Stack offers {', '.join(lits)}; none means '{ch['label']}'.")
            return hit
        return ch.get("literal") or ch["value"]
    if field["type"] == "text":
        return str(value or "")
    v = float(value)
    if conv == "hzToPeriodS":
        return _fmt(1.0 / v)
    if conv == "percentTo0x8000":
        return str(int(round(v * 0x8000 / 100.0)))
    if conv == "msToS":
        return _fmt(v / 1000.0)
    kind = (p.findtext("Kind") if p is not None else "") or ""
    return str(int(round(v))) if kind == "1" else _fmt(v)


def from_raw(field: dict, raw: str | None):
    """Text in the XML → the value shown to the engineer (None: not readable)."""
    if raw is None:
        return None
    raw = raw.strip()
    if field["type"] == "choice":
        for c in field["choices"]:
            if raw == c["value"] or raw == c.get("literal") or _fits(raw, c["match"]):
                return c["value"]
        return None
    if field["type"] == "text":
        return raw
    try:
        v = float(raw)
    except ValueError:
        return None
    conv = field.get("convert")
    if conv == "hzToPeriodS":
        return _num(round(1.0 / v, 3)) if v else None
    if conv == "percentTo0x8000":
        return _num(round(v * 100.0 / 0x8000, 2))
    if conv == "msToS":
        return _num(round(v * 1000.0, 3))
    return _num(v)


def check(field: dict, value) -> None:
    if field["type"] == "number":
        try:
            v = float(value)
        except (TypeError, ValueError):
            raise SettingsError(f"{field['label']}: enter a number.") from None
        lo, hi = field.get("min"), field.get("max")
        if (lo is not None and v < lo) or (hi is not None and v > hi):
            raise SettingsError(f"{field['label']}: {value} is outside {lo}…{hi} {field.get('unit', '')}".strip() + ".")
        if field.get("convert") == "hzToPeriodS" and v <= 0:
            raise SettingsError(f"{field['label']} must be above 0.")
    elif field["type"] == "choice" and str(value) not in {c["value"] for c in field["choices"]}:
        raise SettingsError(f"{field['label']}: '{value}' is not one of the choices.")


# ------------------------------------------------------------- the project

def _project_dir(project_id: str, base: Path | None = None) -> Path:
    if not re.fullmatch(r"[A-Za-z0-9_.-]+", project_id or "") or project_id in (".", ".."):
        raise SettingsError("Unknown project.")
    return Path(base or settings.data_dir) / project_id


def load(project_id: str, base: Path | None = None) -> dict:
    p = _project_dir(project_id, base) / FILE
    try:
        data = json.loads(p.read_text(encoding="utf-8")) if p.is_file() else {}
    except (OSError, ValueError):
        data = {}
    for k in ("values", "written", "links"):
        data.setdefault(k, {})
    return data


def _store(project_id: str, data: dict, base: Path | None = None) -> None:
    d = _project_dir(project_id, base)
    d.mkdir(parents=True, exist_ok=True)
    (d / FILE).write_text(json.dumps(data, indent=2, ensure_ascii=False), encoding="utf-8")


def _signals(plan, kinds: list[str]) -> list[dict]:
    out: dict[tuple, dict] = {}
    for r in plan or []:
        if not r.used or r.role != "channel" or r.kind not in kinds:
            continue
        key = (r.kind, r.channel)
        s = out.setdefault(key, {"id": f"{r.kind}{r.channel}", "label": r.label or r.signal,
                                 "kind": r.kind, "pins": [], "mux": [], "activeLow": False})
        if re.search(r"active[\s_-]*low", f"{r.function} {r.description}", re.I):
            s["activeLow"] = True
        s["pins"].append(r.mcuPin)
        if r.muxSignal:
            s["mux"].append(r.muxSignal)
    return list(out.values())


def _tokens(mux: list[str]) -> list[str]:
    out = []
    for m in mux:
        out.append(_norm(m.replace("/AIN[", "_AIN").replace("]", "")))
    return [t for t in dict.fromkeys(out) if len(t) >= 2]


def _auto_match(containers: list, sig: dict, taken: set[str]):
    """The container for one signal: named after it, else carrying its MCU channel."""
    label = _norm(sig["label"])
    free = [c for c in containers if c.findtext("ShortName") not in taken]
    for c in free:
        sn = (c.findtext("ShortName") or "")
        if label and (_norm(sn) == label or _norm(sn).endswith(label) and sn.lower().endswith("_" + sig["label"].lower())):
            return c
    toks = _tokens(sig.get("mux", []))
    for c in free:
        hay = [_norm(c.findtext("ShortName")), _norm(c.findtext("Badge"))]
        idp = c.find("Params")
        if idp is not None:
            hay += [_norm(p.findtext("Value")) for p in idp if (p.findtext("Name") or "").endswith("ChannelId")]
        for t in toks:
            if any(h == t or h.endswith(t) and not h[:-len(t)][-1:].isdigit() for h in hay if h):
                return c
    return None


class Context:
    def __init__(self, project_id: str, ws, sel, plan):
        self.project_id, self.sel, self.plan = project_id, sel, plan or []
        self.kstack = Path(ws.kstack) if ws and getattr(ws, "kstack", "") else None
        self.cfg = self.kstack / "Config" if self.kstack else None
        self.fam = family(getattr(sel, "mcu", ""), getattr(sel, "variantId", "")) if sel else ""
        self.manifest: dict = {}
        if self.kstack and (self.kstack / MANIFEST).is_file():
            try:
                self.manifest = json.loads((self.kstack / MANIFEST).read_text(encoding="utf-8"))
            except ValueError:
                self.manifest = {}
        self.files: dict[str, ModuleFile] = {}

    def file(self, module: str) -> ModuleFile | None:
        if not self.cfg or not self.cfg.is_dir():
            return None
        if module not in self.files:
            self.files[module] = ModuleFile(self.cfg, module, self.manifest)
        f = self.files[module]
        return f if f.ok else None

    def save(self) -> list[str]:
        done = []
        for f in self.files.values():
            if f.changed:
                f.save(self.manifest)
                done.append(f.module)
        if done and self.kstack:
            (self.kstack / MANIFEST).write_text(json.dumps(self.manifest, indent=2), encoding="utf-8")
        return done


def _items(ctx: Context, group: dict, data: dict) -> list[dict]:
    """[{id, label, detail, sig?}] the group's values are set for."""
    scope = group["scope"]
    if scope == "signal":
        sigs = _signals(ctx.plan, group["kinds"])
        return [{"id": s["id"], "label": s["label"], "detail": ", ".join(s["pins"]), "sig": s, "n": len(sigs)}
                for s in sigs]
    if scope == "adcUnit":
        ai = _signals(ctx.plan, ["ai"])
        if not ai:
            return []
        f = ctx.file("Adc")
        units = [c.findtext("ShortName") for c in f.containers("AdcHwUnit")] if f else []
        used = set()
        for s in ai:
            for m in s["mux"]:
                hit = re.search(r"(TMADC\d+|ADC\d+)", m.upper())
                if hit:
                    used.add(hit.group(1))
        mine = [u for u in units if any(_norm(u).endswith(_norm(x)) for x in used)]
        names = mine or units or sorted(used) or ["ADC0"]
        return [{"id": n, "label": n.replace("AdcHwUnit_", ""), "detail": ""} for n in names]
    if scope == "spiDevice":
        f = ctx.file("Spi")
        devs = [c.findtext("ShortName") for c in f.containers("SpiExternalDevice")] if f else []
        if devs:
            return [{"id": d, "label": d.replace("SpiExternalDevice_", ""), "detail": ""} for d in devs]
        uses_spi = any(r.used and re.search(r"(SPI|SSI|SCK|MTSR|MRST|SCLK)", r.muxSignal or "", re.I) for r in ctx.plan)
        uses_spi = uses_spi or any(p.count > 0 and "spi" in (p.id + p.name).lower()
                                   for p in (ctx.sel.hardware.peripherals if ctx.sel else []))
        return [{"id": "SpiExternalDevice_0", "label": "SPI device 0", "detail": ""}] if uses_spi else []
    return [{"id": "main", "label": group["title"], "detail": ""}]


def _resolve(ctx: Context, group: dict, item: dict, module: str, kind: str, data: dict, taken: dict) -> dict:
    """Where an item's values of one module live: {file, container, options, chosen, create}."""
    f = ctx.file(module)
    res = {"file": f, "container": None, "options": [], "chosen": "", "create": None, "module": module}
    create = group.get("create") if group.get("create", {}).get("container") == kind else None
    if f is None:
        return res
    found = f.containers(kind)
    res["options"] = [c.findtext("ShortName") for c in found]
    ikey = f"{group['id']}/{item['id']}"
    link = (data["links"].get(ikey) or {}).get(module, "")
    tk = taken.setdefault(module + kind, set())
    c = None
    if link and link != "-":
        c = f.container_named(kind, link)
    elif link == "-":
        c = None
    elif group["scope"] == "signal":
        c = _auto_match(found, item["sig"], tk)
        free = [x for x in found if x.findtext("ShortName") not in tk]
        if c is None and item.get("n") == 1 and len(free) == 1:
            c = free[0]                     # one signal, one channel: nothing to choose
    elif group["scope"] in ("adcUnit", "spiDevice"):
        c = f.container_named(kind, item["id"])
        if c is None and len(found) == 1:
            c = found[0]
    else:
        c = found[0] if found else None
    if c is not None:
        tk.add(c.findtext("ShortName"))
        res["container"], res["chosen"] = c, c.findtext("ShortName")
    elif link != "-" and create and (f.owned or create.get("always")):
        if create.get("name"):
            short = create["name"]
        elif group["scope"] == "signal":
            short = create["prefix"] + re.sub(r"[^A-Za-z0-9_]", "_", item["label"])
        else:
            short = item["id"] if item["id"].startswith(create["prefix"]) else create["prefix"] + item["id"]
        res["create"] = {**create, "short": short}
        res["chosen"] = short
    return res


def _sync(ctx: Context, data: dict, cells: list[dict]) -> bool:
    """Take over values K-Stack changed after we wrote them."""
    moved = False
    for cell in cells:
        k, raw = cell["key"], cell["raw"]
        f = cell["res"]["file"]
        # a file still ours was (re)written by this application, not by K-Stack
        if raw is None or k not in data["written"] or f is None or f.owned:
            continue
        if raw.strip() != str(data["written"][k]).strip():
            v = from_raw(cell["field"], raw)
            if v is not None:
                data["values"][k], data["written"][k] = v, raw.strip()
                cell["source"] = "kstack"
                moved = True
    return moved


def _cells(ctx: Context, data: dict) -> tuple[list[dict], list[dict]]:
    """(groups for the screen, flat cells) — every field of every item, resolved."""
    prof = profile()
    groups, cells = [], []
    taken: dict = {}
    for g in prof["groups"]:
        fields = _fields(g, ctx.fam)
        items = _items(ctx, g, data)
        if not items:
            continue
        out_items = []
        for it in items:
            links: dict[str, dict] = {}
            values = {}
            for fd in fields:
                t = fd["targets"][0]
                lk = t["module"] + "/" + t["container"]
                if lk not in links:
                    links[lk] = _resolve(ctx, g, it, t["module"], t["container"], data, taken)
                r = links[lk]
                key = f"{g['id']}/{it['id']}/{fd['id']}"
                p = ModuleFile.param(r["container"], t["params"]) if r["container"] is not None else None
                raw = p.findtext("Value") if p is not None else None
                if r["file"] is None:
                    status = "noModule"
                elif r["container"] is None and not r["create"]:
                    status = "noContainer"
                elif p is not None:
                    status = "ok"
                elif r["create"] or r["file"].owned or fd.get("unconfirmed"):
                    status = "add"
                else:
                    status = "noParam"
                default = fd.get("default")
                if fd["id"] == "activeLevel" and (it.get("sig") or {}).get("activeLow"):
                    default = "low"
                cell = {"key": key, "field": fd, "target": t, "res": r, "param": p, "raw": raw,
                        "status": status, "source": "", "created": bool(r["create"]), "default": default}
                cells.append(cell)
                values[fd["id"]] = cell
            out_items.append({"item": it, "links": links, "values": values})
        groups.append({"group": g, "fields": fields, "items": out_items})
    return groups, cells


def _value_of(cell: dict, data: dict):
    k, fd = cell["key"], cell["field"]
    if k in data["values"]:
        return data["values"][k], cell["source"] or "yours"
    v = from_raw(fd, cell["raw"])
    if v is not None:
        return v, "kstack"
    return cell["default"], "default"


def view(project_id: str, ws, sel, plan, base: Path | None = None) -> dict:
    ctx = Context(project_id, ws, sel, plan)
    data = load(project_id, base)
    groups, cells = _cells(ctx, data)
    if _sync(ctx, data, cells):
        _store(project_id, data, base)
    out = []
    for g in groups:
        gd = g["group"]
        items = []
        for it in g["items"]:
            vals = {}
            for fid, cell in it["values"].items():
                v, src = _value_of(cell, data)
                vals[fid] = {"value": v, "source": src, "status": cell["status"],
                             "param": cell["param"].findtext("Name") if cell["param"] is not None
                             else cell["target"]["params"][0],
                             "module": cell["target"]["module"]}
            links = [{"module": r["module"], "kind": k.split("/")[1], "options": r["options"],
                      "chosen": r["chosen"], "create": bool(r["create"]),
                      "linked": (data["links"].get(f"{gd['id']}/{it['item']['id']}") or {}).get(r["module"], "")}
                     for k, r in it["links"].items() if r["file"] is not None]
            items.append({"id": it["item"]["id"], "key": f"{gd['id']}/{it['item']['id']}",
                          "label": it["item"]["label"], "detail": it["item"]["detail"],
                          "values": vals, "links": links})
        out.append({"id": gd["id"], "title": gd["title"], "help": gd.get("help", ""), "scope": gd["scope"],
                    "fields": [{k: f[k] for k in ("id", "label", "type", "unit", "min", "max", "step", "choices",
                                                  "placeholder", "unconfirmed", "help") if k in f}
                               for f in g["fields"]],
                    "items": items})
    notes = []
    if not ctx.cfg or not ctx.cfg.is_dir():
        notes.append("The K-Stack project has not been created yet. Values are kept and written when it is.")
    for f in ctx.files.values():
        if f.error:
            notes.append(f.error)
    return {"family": ctx.fam, "mcu": getattr(sel, "mcu", "") if sel else "", "groups": out, "notes": notes,
            "kstackConfig": str(ctx.cfg) if ctx.cfg else ""}


def save(project_id: str, ws, sel, plan, values: dict, links: dict | None = None,
         base: Path | None = None) -> dict:
    """Store the engineer's values (and container choices), then write them."""
    prof = {f"{g['id']}/{f['id']}": f for g in profile()["groups"] for f in g["fields"]}
    data = load(project_id, base)
    for key, v in (values or {}).items():
        parts = key.split("/")
        if len(parts) != 3 or f"{parts[0]}/{parts[2]}" not in prof:
            raise SettingsError(f"Unknown setting {key}.")
        fd = prof[f"{parts[0]}/{parts[2]}"]
        check(fd, v)
        data["values"][key] = (float(v) if fd["type"] == "number" else str(v))
        if fd["type"] == "number" and float(v) == int(float(v)):
            data["values"][key] = int(float(v))
    for ikey, mods in (links or {}).items():
        cur = data["links"].setdefault(ikey, {})
        for mod, short in (mods or {}).items():
            if short:
                cur[mod] = short
            else:
                cur.pop(mod, None)
    _store(project_id, data, base)
    res = apply(project_id, ws, sel, plan, base)
    res["view"] = view(project_id, ws, sel, plan, base)
    return res


def apply(project_id: str, ws, sel, plan, base: Path | None = None) -> dict:
    """Write the stored values into the K-Stack Config files. Returns notes."""
    ctx = Context(project_id, ws, sel, plan)
    data = load(project_id, base)
    if not ctx.cfg or not ctx.cfg.is_dir():
        return {"written": 0, "files": [], "notes": ["Saved. The values are written when the K-Stack project is created."]}
    groups, cells = _cells(ctx, data)
    _sync(ctx, data, cells)
    notes: list[str] = []
    written = 0
    made: dict[int, object] = {}
    for g in groups:
        for it in g["items"]:
            for cell in it["values"].values():
                k, fd, t, r = cell["key"], cell["field"], cell["target"], cell["res"]
                # created containers get every field; existing ones only what the engineer set
                if k not in data["values"] and not cell["created"]:
                    continue
                f = r["file"]
                where = f"{it['item']['label']}: {fd['label']}"
                if cell["status"] == "noModule":
                    if k in data["values"]:
                        notes.append(f"{where} kept — the project has no {t['module']} module yet.")
                    continue
                if cell["status"] == "noContainer":
                    notes.append(f"{where} kept — no {t['container']} in {t['module']}.xml matches; "
                                 f"choose one in the K-Stack link list or add it in K-Stack.")
                    continue
                if cell["status"] == "noParam":
                    notes.append(f"{where} kept — {t['module']}.xml has no {' / '.join(t['params'])} "
                                 f"in {r['chosen']}. Add the parameter name to peripheral_profile.json if K-Stack renamed it.")
                    continue
                c = r["container"]
                if c is None:
                    cr = r["create"]
                    c = made.get(id(r))
                    if c is None:
                        c = f.add_container(cr["parent"], cr["short"], cr["definitionPath"],
                                            it["item"]["label"], UNCONFIRMED_NOTE)
                        made[id(r)] = c
                        for ex in cr.get("extra", []):
                            if ModuleFile.param(c, [ex["name"]]) is None:
                                val = str(len(f.containers(t["container"])) - 1) if ex["value"] == "$index" else ex["value"]
                                ep = f.add_param(c, ex["name"], ex["kind"], ex.get("meta", ""), ex["label"],
                                                 ex.get("literals"), UNCONFIRMED_NOTE)
                                ep.find("Value").text = val
                        notes.append(f"Added {cr['short']} to {t['module']}.xml (AUTOSAR standard names, unconfirmed).")
                p = cell["param"] if cell["param"] is not None else ModuleFile.param(c, t["params"])
                if p is None:
                    lits = [ch.get("literal") for ch in fd.get("choices", []) if ch.get("literal")]
                    kind = t.get("kind", 2 if fd["type"] == "number" else 5)
                    p = f.add_param(c, t["params"][0], kind,
                                    t.get("meta") or ("enum" if kind == 4 else fd.get("unit", "")), fd["label"], lits or None,
                                    UNCONFIRMED_NOTE if fd.get("unconfirmed") else "")
                value = data["values"].get(k)
                if value is None:
                    value = cell["default"]
                try:
                    raw = to_raw(fd, value, p)
                except (SettingsError, ValueError) as e:
                    notes.append(f"{where}: {e}")
                    continue
                lo, hi = p.findtext("Min"), p.findtext("Max")
                if fd["type"] == "number" and not fd.get("convert"):
                    try:
                        if (lo and float(raw) < float(lo)) or (hi and float(raw) > float(hi)):
                            notes.append(f"{where}: {raw} is outside what K-Stack allows ({lo}…{hi}); not written.")
                            continue
                    except ValueError:
                        pass
                v_el = p.find("Value")
                if v_el is None:
                    v_el = etree.SubElement(p, "Value")
                if (v_el.text or "") != raw:
                    v_el.text = raw
                    f.changed = True
                    written += 1
                data["written"][k] = raw
    files = ctx.save()
    _store(project_id, data, base)
    if files:
        notes.insert(0, f"Settings written into {', '.join(sorted(f + '.xml' for f in files))}.")
    elif not notes:
        notes.append("The K-Stack files already hold these values.")
    return {"written": written, "files": files, "notes": notes}
