"""Generate schematic in Altium (Hardware Design → Schematic design; KARNEX 2026-12-08: "Let's implement the Altium design
through script interface hence once user finalize the hardware architecture and design the. Actual schematic can be designed
trough the scriptin Altium designer").

From the approved hardware design (sheets, circuit blocks with their parts, the block-level net list) the studio writes, in
``<project>/06_Hardware/Altium/``:

* ``<name>.PrjPcb``: the Altium project listing one ``.SchDoc`` per sheet (``Sheets/NN_<sheet>.SchDoc``);
* ``KarnexSchematic.pas`` + ``KarnexSchematic.PrjScr``: a DelphiScript that, run inside Altium Designer, opens the project,
  creates the missing sheets, places the components (from the symbol library set in Tool and Environment Setup, else Altium's
  Miscellaneous Devices / Miscellaneous Connectors; a part with no symbol gets a marked placeholder text), sets designator,
  comment (value) and footprint, puts a net label (same sheet) or a port (between sheets) on the pins of each net, saves,
  compiles, and writes ``karnex_components.txt``, ``karnex_netlist.txt``, ``karnex_erc.txt`` and ``karnex_done.txt``;
* ``karnex_plan.json``: what the script places, and the net list it should give (for the read-back).

The studio's net list is per signal (connector ↔ circuit ↔ MCU resource): the generated schematic connects each signal's
connector pin with the input of its circuit (the circuit's first resistor, pin 1). The wiring inside each circuit block, the
MCU pins and parts without a symbol are left to the engineer and listed. A sheet already in the folder is never replaced
without the engineer's choice: "keep" (the script only adds what is missing: it skips designators already on a sheet) or
"restart" (the sheets are moved to ``_backup/<time>/`` first). A ``.PrjPcb`` changed in Altium since the studio wrote it is
kept the same way.

Read back: the files the script wrote are compared with the plan (components placed, nets matched, missing / extra pins,
ERC errors and warnings), and each run is recorded in ``<data>/<project>/altium_runs.json`` (who, when, Altium version,
script hash), the newest first.
"""
from __future__ import annotations

import hashlib
import io
import json
import re
import shutil
import subprocess
import threading
import time
import zipfile
from pathlib import Path

from app.core.config import settings

_LOCK = threading.Lock()
SUBDIR = "Altium"
SCRIPT = "KarnexSchematic.pas"
SCRIPT_PROJECT = "KarnexSchematic.PrjScr"
PLAN = "karnex_plan.json"
OUT_FILES = ("karnex_components.txt", "karnex_netlist.txt", "karnex_erc.txt", "karnex_done.txt", "karnex_run.log")
MISC_DEVICES = "Miscellaneous Devices.IntLib"
MISC_CONNECTORS = "Miscellaneous Connectors.IntLib"

# BOM function -> (designator prefix, library reference in Altium's own libraries ('' = no symbol there), footprint)
_KIND: list[tuple[str, str, str, str]] = [
    (r"^resistor", "R", "Res2", "0603"),
    (r"^capacitor", "C", "Cap", "0603"),
    (r"choke|inductor", "L", "Inductor", "1210"),
    (r"tvs|esd|zener", "D", "D Zener", "SOD-123"),
    (r"diode", "D", "Diode", "SOD-123"),
    (r"crystal", "Y", "XTAL", "HC-49"),
    (r"mosfet", "Q", "", "TO-252"),
    (r"transceiver|switch|basis chip|tracker|^mcu$|controller", "U", "", ""),
]
_STD_FUNCS = ("Resistor", "Capacitor")


class AltiumError(ValueError):
    """Something to do first (409); ``reasons`` = [{text, area}] when the generator is blocked."""

    def __init__(self, text: str, reasons: list[dict] | None = None, code: str = ""):
        super().__init__(text)
        self.reasons = reasons or []
        self.code = code


def _now() -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%S")


def _sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _file_sha(p: Path) -> str:
    try:
        return _sha(p.read_bytes())
    except OSError:
        return ""


def _safe(name: str) -> str:
    return re.sub(r"[^A-Za-z0-9_-]+", "_", name).strip("_") or "sheet"


_ASCII = {"Ω": "Ohm", "µ": "u", "–": "-", "—": "-", "·": "-", "×": "x", "→": "->", "↔": "<->", "≈": "~", "±": "+/-"}


def ascii_text(s: str) -> str:
    """DelphiScript files are read as ANSI: keep the script plain ASCII."""
    s = "".join(_ASCII.get(ch, ch) for ch in str(s))
    return s.encode("ascii", "replace").decode("ascii")


def _pas(s: str) -> str:
    """A Pascal string literal."""
    return "'" + ascii_text(s).replace("'", "''").replace("\r", " ").replace("\n", " ") + "'"


def kind_of(function: str) -> tuple[str, str, str]:
    f = function.lower()
    for rx, prefix, lib, fp in _KIND:
        if re.search(rx, f):
            return prefix, lib, fp
    return "U", "", ""


def _values(text: str) -> tuple[list[str], list[str]]:
    """The resistor and capacitor values a circuit block states, in order: "10 kΩ, series 47 kΩ, 100 nF" -> (10k, 47k), (100n)."""
    res = [m.group(1).replace(",", ".") + (m.group(2) or "")
           for m in re.finditer(r"(\d+(?:[.,]\d+)?)\s*(k|M)?\s*Ω", text)]
    caps = [m.group(1).replace(",", ".") + m.group(2) for m in re.finditer(r"(\d+(?:[.,]\d+)?)\s*([pnµu])F", text)]
    return res, [c.replace("µ", "u") for c in caps]


# ----------------------------------------------------------------------------- the plan
def build_plan(design, project_name: str, symbol_lib: str = "", footprint_lib: str = "") -> dict:
    """What the script places: sheets, components (designator, function, library, value, footprint), nets (name, pins,
    sheet of each pin) and what is left to the engineer."""
    sheet_of_el = {}
    sheets = []
    for s in design.sheets:
        fname = f"{s.no:02d}_{_safe(s.name)}.SchDoc"
        sheets.append({"no": s.no, "name": s.name, "file": f"Sheets/{fname}", "content": s.content})
        for e in s.elements:
            sheet_of_el[e] = fname
    by_name = {s["file"].split("/")[-1]: s for s in sheets}
    first = sheets[0]["file"].split("/")[-1] if sheets else ""

    def sheet_for(group: str) -> str:
        for s in design.sheets:
            if any(e.group == group for e in design.elements if e.id in s.elements):
                return f"{s.no:02d}_{_safe(s.name)}.SchDoc"
        return first

    counters: dict[str, int] = {}
    comps: list[dict] = []

    def add(function: str, sheet: str, group: str, value: str = "", part: str = "", note: str = "") -> dict:
        prefix, lib, fp = kind_of(function)
        counters[prefix] = counters.get(prefix, 0) + 1
        c = {"designator": f"{prefix}{counters[prefix]}", "function": function, "part": part, "value": value,
             "libRef": lib or "", "library": MISC_DEVICES if lib else "", "footprint": fp, "sheet": sheet, "group": group,
             "userLibRef": part.split(" / ")[0].strip() if part and not lib else "", "note": note}
        comps.append(c)
        return c

    # parts that belong to no circuit block, from the BOM
    for b in design.bom:
        if b.function in _STD_FUNCS or any(b.function in c.parts for c in design.circuits):
            continue
        if b.function == "Connector set":
            continue
        grp = "mcu" if b.function in ("MCU", "Crystal for the MCU") else "power"
        for _ in range(max(1, b.qty)):
            add(b.function, sheet_for(grp), grp, part=b.part or "")
    # one row of parts per circuit block
    first_r: dict[str, str] = {}
    sheet_of_circuit: dict[str, str] = {}
    for c in design.circuits:
        sheet = sheet_of_el.get(c.element, first)
        sheet_of_circuit[c.signal] = sheet
        rv, cv = _values(c.values)
        for func, n in c.parts.items():
            for _ in range(n):
                val = (rv.pop(0) if rv else "") if func == "Resistor" else (cv.pop(0) if cv else "") if func == "Capacitor" else ""
                bom = next((b for b in design.bom if b.function == func), None)
                comp = add(func, sheet, c.signal, value=val, part=(bom.part if bom else ""))
                if func == "Resistor" and c.signal not in first_r:
                    first_r[c.signal] = comp["designator"]
    # the harness connector(s): one pin per signal net, 40 pins per header at most
    conn_sheet = sheet_for("connector")
    nets_in = list(design.nets)
    headers: list[dict] = []
    for i in range(0, len(nets_in), 40):
        chunk = nets_in[i:i + 40]
        n = max(2, len(chunk))
        counters["J"] = counters.get("J", 0) + 1
        h = {"designator": f"J{counters['J']}", "function": "Harness connector", "part": "As the HSIS", "value": "",
             "libRef": f"Header {n}", "library": MISC_CONNECTORS, "footprint": f"HDR1X{n}", "sheet": conn_sheet,
             "group": "connector", "userLibRef": "", "note": "Stands in for the HSIS connector: pin order = net list order"}
        comps.append(h)
        headers.append({"header": h, "nets": chunk})
    nets: list[dict] = []
    for h in headers:
        for k, n in enumerate(h["nets"], 1):
            pins = [{"designator": h["header"]["designator"], "pin": str(k), "sheet": conn_sheet}]
            sig = n.net[2:] if n.net.startswith("N_") else n.net
            sig_c = next((c for c in design.circuits if c.signal == sig or _safe(c.signal) == sig), None)
            if sig_c and sig_c.signal in first_r:
                pins.append({"designator": first_r[sig_c.signal], "pin": "1", "sheet": sheet_of_circuit[sig_c.signal]})
            sheets_used = {p["sheet"] for p in pins}
            nets.append({"name": n.net, "pins": pins, "connector": n.connector, "mcu": n.mcu,
                         "style": "port" if len(sheets_used) > 1 else "label"})
    # placement: a row per group on each sheet, 1000 mil apart
    rows: dict[str, dict[str, int]] = {}
    for c in comps:
        r = rows.setdefault(c["sheet"], {})
        if c["group"] not in r:
            r[c["group"]] = len(r)
        col = sum(1 for x in comps if x["sheet"] == c["sheet"] and x["group"] == c["group"] and comps.index(x) < comps.index(c))
        c["x"], c["y"] = 1500 + col * 1000, 10000 - r[c["group"]] * 1200
        c["rowLabel"] = c["group"] if col == 0 else ""
    no_symbol = [c for c in comps if not c["libRef"]]
    manual = ([f"Wiring inside each circuit block ({len(design.circuits)} blocks): parts are placed in a row per block, "
               "not wired to each other."]
              + [f"{n['name']}: MCU side ({n['mcu']}) — connect to the MCU pin by hand." for n in nets if n["mcu"]]
              + [f"{c['designator']} {c['function']}{(' (' + c['part'] + ')') if c['part'] else ''}: no symbol in the libraries — "
                 "a placeholder text marks its place." for c in no_symbol if not symbol_lib])
    return {"project": project_name, "docId": design.docId, "version": design.stages.get("schematic").version if design.stages.get("schematic") else "",
            "sheets": sheets, "components": comps, "nets": nets, "symbolLib": symbol_lib, "footprintLib": footprint_lib,
            "placeholders": [c["designator"] for c in no_symbol], "manual": manual}


def expected_netlist(plan: dict) -> dict[str, set[str]]:
    return {n["name"]: {f"{p['designator']}-{p['pin']}" for p in n["pins"]} for n in plan["nets"]}


# ----------------------------------------------------------------------------- the files
def prjpcb(plan: dict) -> str:
    lines = ["[Design]", "Version=1.0", "HierarchyMode=0", "ChannelRoomNamingStyle=0", "OutputPath=Project Outputs",
             "LogFolderPath=", "ManagedProjectGUID=", ""]
    for i, s in enumerate(plan["sheets"], 1):
        lines += [f"[Document{i}]", "DocumentPath=" + s["file"].replace("/", "\\"), "AnnotationEnabled=1",
                  "AnnotateStartValue=1", "DoLibraryUpdate=1", "DoDatabaseUpdate=1", ""]
    return "\r\n".join(lines) + "\r\n"


def prjscr() -> str:
    return "\r\n".join(["[Design]", "Version=1.0", "", "[Document1]", f"DocumentPath={SCRIPT}", ""]) + "\r\n"


def script(plan: dict, folder: str, project_file: str) -> str:
    """The DelphiScript run inside Altium Designer (Run Script → RunKarnex). Each step is in its own try, and what it did
    goes into karnex_run.log, so one part that cannot be placed never stops the rest."""
    calls: list[str] = []
    for s in plan["sheets"]:
        calls.append(f"  OpenSheet(Folder + {_pas(s['file'].replace('/', chr(92)))});")
        for c in [c for c in plan["components"] if c["sheet"] == s["file"].split("/")[-1]]:
            if c.get("rowLabel"):
                calls.append(f"  PlaceText({c['x'] - 900}, {c['y'] + 450}, {_pas(c['rowLabel'])});")
            calls.append("  PlaceComp({d}, {f}, {ur}, {lr}, {lib}, {v}, {fp}, {x}, {y});".format(
                d=_pas(c["designator"]), f=_pas(c["function"] + ((" " + c["part"]) if c["part"] else "")), ur=_pas(c["userLibRef"]),
                lr=_pas(c["libRef"]), lib=_pas(c["library"]), v=_pas(c["value"]), fp=_pas(c["footprint"]), x=c["x"], y=c["y"]))
        for n in plan["nets"]:
            for p in n["pins"]:
                if p["sheet"] == s["file"].split("/")[-1]:
                    calls.append(f"  NetAtPin({_pas(p['designator'])}, {_pas(p['pin'])}, {_pas(n['name'])}, {_pas(n['style'])});")
        calls.append("  SaveSheet;")
    body = "\n".join(calls)
    return ascii_text(f"""{{ KARNEX AI Studio - Generate schematic in Altium
  Project {plan['project']} - design {plan['docId']} v{plan['version']} - made {_now()}
  Run it in Altium Designer: File > Run Script > {SCRIPT} > RunKarnex (or let the studio start it).
  It adds what is missing: a designator already on a sheet is skipped, so running it again never duplicates parts.
  Wiring inside the circuit blocks, MCU pins and parts without a symbol are for the engineer (see karnex_run.log). }}

var
  Folder, UserSymLib, Log : String;
  LogLines : TStringList;
  Project, SchDoc, CurSheetPath : Variant;

procedure Say(S : String);
begin
  LogLines.Add(S);
end;

function Mils(V : Integer) : Integer;
begin
  Result := MilsToCoord(V);
end;

procedure OpenSheet(Path : String);
var
  Doc : Variant;
begin
  CurSheetPath := Path;
  SchDoc := Nil;
  try
    if not FileExists(Path) then
    begin
      Doc := Client.OpenNewDocument('SCH', Path, '', False);
      if Doc <> Nil then Doc.DoFileSave('SCH');
      if Project <> Nil then Project.DM_AddSourceDocument(Path);
      Say('SHEET new ' + Path);
    end;
    Doc := Client.OpenDocument('SCH', Path);
    if Doc <> Nil then Client.ShowDocument(Doc);
    SchDoc := SchServer.GetSchDocumentByPath(Path);
    if SchDoc = Nil then SchDoc := SchServer.GetCurrentSchDocument;
    if SchDoc = Nil then Say('ERROR sheet not opened ' + Path) else Say('SHEET open ' + Path);
  except
    Say('ERROR sheet ' + Path);
  end;
end;

function FindComp(Designator : String) : Variant;
var
  It, Obj : Variant;
begin
  Result := Nil;
  if SchDoc = Nil then Exit;
  It := SchDoc.SchIterator_Create;
  It.AddFilter_ObjectSet(MkSet(eSchComponent));
  try
    Obj := It.FirstSchObject;
    while Obj <> Nil do
    begin
      if UpperCase(Obj.Designator.Text) = UpperCase(Designator) then
      begin
        Result := Obj;
        Break;
      end;
      Obj := It.NextSchObject;
    end;
  finally
    SchDoc.SchIterator_Destroy(It);
  end;
end;

function CompAt(X, Y : Integer) : Variant;
var
  It, Obj : Variant;
begin
  Result := Nil;
  It := SchDoc.SchIterator_Create;
  It.AddFilter_ObjectSet(MkSet(eSchComponent));
  try
    Obj := It.FirstSchObject;
    while Obj <> Nil do
    begin
      if (Obj.Location.X = Mils(X)) and (Obj.Location.Y = Mils(Y)) then Result := Obj;
      Obj := It.NextSchObject;
    end;
  finally
    SchDoc.SchIterator_Destroy(It);
  end;
end;

procedure PlaceText(X, Y : Integer; Text : String);
var
  L : Variant;
begin
  if SchDoc = Nil then Exit;
  try
    L := SchServer.SchObjectFactory(eLabel, eCreate_Default);
    L.Location := Point(Mils(X), Mils(Y));
    L.Text := Text;
    SchDoc.RegisterSchObjectInContainer(L);
  except
    Say('ERROR text ' + Text);
  end;
end;

procedure PlaceComp(Designator, Func, UserRef, LibRef, LibName, Value, Footprint : String; X, Y : Integer);
var
  Comp, Impl : Variant;
begin
  if SchDoc = Nil then Exit;
  if FindComp(Designator) <> Nil then
  begin
    Say('KEEP ' + Designator + ' already on the sheet');
    Exit;
  end;
  Comp := Nil;
  try
    if (UserSymLib <> '') and (UserRef <> '') then Comp := SchServer.LoadComponentFromLibrary(UserRef, UserSymLib);
    if Comp <> Nil then
    begin
      Comp.MoveToXY(Mils(X), Mils(Y));
      SchDoc.RegisterSchObjectInContainer(Comp);
    end
    else if LibRef <> '' then
    begin
      IntegratedLibraryManager.PlaceLibraryComponent(LibRef, LibName,
        'Orientation=0|Location.X=' + IntToStr(Mils(X)) + '|Location.Y=' + IntToStr(Mils(Y)));
      Comp := CompAt(X, Y);
    end;
  except
    Comp := Nil;
  end;
  if Comp = Nil then
  begin
    PlaceText(X, Y, '!! ' + Designator + ' ' + Func + ': no symbol - place it here');
    Say('PLACEHOLDER ' + Designator + ' ' + Func);
    Exit;
  end;
  try
    Comp.Designator.Text := Designator;
    if Value <> '' then Comp.Comment.Text := Value else Comp.Comment.Text := Func;
    if Footprint <> '' then
    begin
      Impl := Comp.AddSchImplementation;
      Impl.ModelName := Footprint;
      Impl.ModelType := 'PCBLIB';
      Impl.IsCurrent := True;
    end;
    Comp.GraphicallyInvalidate;
    Say('PLACED ' + Designator + ' ' + LibRef + UserRef);
  except
    Say('ERROR set ' + Designator);
  end;
end;

function PinEnd(Pin : Variant) : TLocation;
var
  P : TLocation;
begin
  P := Pin.Location;
  case Pin.Orientation of
    eRotate0   : P.X := P.X + Pin.PinLength;
    eRotate90  : P.Y := P.Y + Pin.PinLength;
    eRotate180 : P.X := P.X - Pin.PinLength;
    eRotate270 : P.Y := P.Y - Pin.PinLength;
  end;
  Result := P;
end;

procedure NetAtPin(Designator, PinNo, Net, Style : String);
var
  Comp, It, Pin, Obj : Variant;
  Done : Boolean;
begin
  Comp := FindComp(Designator);
  if Comp = Nil then
  begin
    Say('NOPIN ' + Designator + '-' + PinNo + ' ' + Net);
    Exit;
  end;
  Done := False;
  It := Comp.SchIterator_Create;
  It.AddFilter_ObjectSet(MkSet(ePin));
  try
    Pin := It.FirstSchObject;
    while (Pin <> Nil) and not Done do
    begin
      if Pin.Designator = PinNo then
      begin
        if Style = 'port' then
        begin
          Obj := SchServer.SchObjectFactory(ePort, eCreate_Default);
          Obj.Name := Net;
          Obj.IOType := ePortBidirectional;
        end
        else
        begin
          Obj := SchServer.SchObjectFactory(eNetLabel, eCreate_Default);
          Obj.Text := Net;
        end;
        Obj.Location := PinEnd(Pin);
        SchDoc.RegisterSchObjectInContainer(Obj);
        Say('NET ' + Net + ' ' + Designator + '-' + PinNo + ' ' + Style);
        Done := True;
      end;
      Pin := It.NextSchObject;
    end;
  finally
    Comp.SchIterator_Destroy(It);
  end;
  if not Done then Say('NOPIN ' + Designator + '-' + PinNo + ' ' + Net);
end;

procedure SaveSheet;
var
  Doc : Variant;
begin
  if SchDoc = Nil then Exit;
  try
    SchDoc.GraphicallyInvalidate;
    Doc := Client.OpenDocument('SCH', CurSheetPath);
    if Doc <> Nil then Doc.DoFileSave('SCH');
  except
    Say('ERROR save ' + CurSheetPath);
  end;
end;

procedure WriteResults;
var
  Flat, Net, V, Comp, Lines : Variant;
  I, J : Integer;
  S : String;
begin
  Lines := TStringList.Create;
  try
    Project.DM_Compile;
    Flat := Project.DM_DocumentFlattened;
    for I := 0 to Flat.DM_ComponentCount - 1 do
    begin
      Comp := Flat.DM_Components(I);
      Lines.Add('COMP' + #9 + Comp.DM_PhysicalDesignator + #9 + Comp.DM_LibraryReference + #9 + Comp.DM_Comment + #9 + Comp.DM_Footprint);
    end;
    Lines.SaveToFile(Folder + 'karnex_components.txt');
    Lines.Clear;
    for I := 0 to Flat.DM_NetCount - 1 do
    begin
      Net := Flat.DM_Nets(I);
      S := 'NET' + #9 + Net.DM_NetName + #9;
      for J := 0 to Net.DM_PinCount - 1 do
        S := S + Net.DM_Pins(J).DM_PartDesignator + '-' + Net.DM_Pins(J).DM_PinNumber + ' ';
      Lines.Add(S);
    end;
    Lines.SaveToFile(Folder + 'karnex_netlist.txt');
    Lines.Clear;
    for I := 0 to Flat.DM_ViolationCount - 1 do
    begin
      V := Flat.DM_Violations(I);
      Lines.Add('ERC' + #9 + IntToStr(V.DM_ErrorLevel) + #9 + V.DM_ErrorKindString + #9 + V.DM_LongDescriptorString);
    end;
    Lines.SaveToFile(Folder + 'karnex_erc.txt');
  except
    Say('ERROR compile / export');
  end;
  Lines.Free;
end;

procedure RunKarnex;
var
  Done : TStringList;
begin
  Folder := {_pas(folder.rstrip(chr(92)) + chr(92))};
  UserSymLib := {_pas(plan['symbolLib'])};
  LogLines := TStringList.Create;
  Say('KARNEX run ' + DateTimeToStr(Now));
  Project := GetWorkspace.DM_OpenProject(Folder + {_pas(project_file)}, True);
  if Project = Nil then Project := GetWorkspace.DM_FocusedProject;
{body}
  if Project <> Nil then WriteResults;
  Done := TStringList.Create;
  Done.Add('done=' + DateTimeToStr(Now));
  Done.SaveToFile(Folder + 'karnex_done.txt');
  Done.Free;
  LogLines.SaveToFile(Folder + 'karnex_run.log');
  LogLines.Free;
  ShowMessage('KARNEX: schematic generated. Go back to AI Studio and press Read back.');
end;
""")


# ----------------------------------------------------------------------------- read back
_LEVELS = {"0": "no report", "1": "warning", "2": "error", "3": "fatal"}


def parse_results(texts: dict[str, str]) -> dict:
    comps, nets, erc = [], {}, []
    for line in (texts.get("karnex_components.txt") or "").splitlines():
        f = line.split("\t")
        if f[0] == "COMP" and len(f) >= 2:
            comps.append({"designator": f[1], "libRef": f[2] if len(f) > 2 else "", "comment": f[3] if len(f) > 3 else "",
                          "footprint": f[4] if len(f) > 4 else ""})
    for line in (texts.get("karnex_netlist.txt") or "").splitlines():
        f = line.split("\t")
        if f[0] == "NET" and len(f) >= 2:
            nets[f[1]] = {p for p in (f[2] if len(f) > 2 else "").split() if p}
    for line in (texts.get("karnex_erc.txt") or "").splitlines():
        f = line.split("\t")
        if f[0] == "ERC" and len(f) >= 4:
            lvl = _LEVELS.get(f[1].strip(), f[1].strip())
            if lvl != "no report":
                erc.append({"level": "error" if lvl in ("error", "fatal") else "warning", "kind": f[2], "text": f[3]})
    log = texts.get("karnex_run.log") or ""
    return {"components": comps, "nets": nets, "erc": erc,
            "placeholders": [ln.split()[1] for ln in log.splitlines() if ln.startswith("PLACEHOLDER ")],
            "noPin": [ln[6:].strip() for ln in log.splitlines() if ln.startswith("NOPIN ")],
            "done": (texts.get("karnex_done.txt") or "").strip()}


def compare(plan: dict, got: dict) -> dict:
    exp = expected_netlist(plan)
    act = got["nets"]
    want = [c["designator"] for c in plan["components"]]
    have = {c["designator"] for c in got["components"]}
    nets = []
    for name, pins in exp.items():
        a = act.get(name)
        if a is None:
            nets.append({"net": name, "state": "missing", "missingPins": sorted(pins), "extraPins": []})
        elif a == pins:
            nets.append({"net": name, "state": "matched", "missingPins": [], "extraPins": []})
        else:
            nets.append({"net": name, "state": "different", "missingPins": sorted(pins - a), "extraPins": sorted(a - pins)})
    extra = sorted(n for n in act if n not in exp and not re.match(r"^(Net|N\$)", n))
    return {"components": {"planned": len(want), "placed": sum(1 for d in want if d in have),
                            "missing": [d for d in want if d not in have], "extra": sorted(have - set(want))},
            "nets": nets, "matched": sum(1 for n in nets if n["state"] == "matched"), "planned": len(nets),
            "extraNets": extra, "erc": got["erc"], "errors": sum(1 for e in got["erc"] if e["level"] == "error"),
            "warnings": sum(1 for e in got["erc"] if e["level"] == "warning"),
            "placeholders": got["placeholders"], "noPin": got["noPin"]}


# ----------------------------------------------------------------------------- the service
class AltiumService:
    def __init__(self, data_dir: Path | None = None, hw_env=None, design_svc=None):
        self.data_dir = Path(data_dir or settings.data_dir)
        if hw_env is None:
            from app.services.hw_env import HwEnvService
            hw_env = HwEnvService(self.data_dir)
        if design_svc is None:
            from app.services.hw_design import HwDesignService
            design_svc = HwDesignService(self.data_dir)
        self.env, self.designs = hw_env, design_svc

    def _runs_file(self, project_id: str) -> Path:
        return self.data_dir / project_id / "altium_runs.json"

    def _state(self, project_id: str) -> dict:
        try:
            r = json.loads(self._runs_file(project_id).read_text(encoding="utf-8"))
        except (OSError, ValueError):
            r = {}
        return {"generated": r.get("generated") or None, "written": dict(r.get("written") or {}), "runs": list(r.get("runs") or [])}

    def _save(self, project_id: str, st: dict) -> None:
        with _LOCK:
            f = self._runs_file(project_id)
            f.parent.mkdir(parents=True, exist_ok=True)
            tmp = f.with_suffix(".tmp")
            tmp.write_text(json.dumps(st, indent=1, ensure_ascii=False), encoding="utf-8")
            tmp.replace(f)

    def _env(self, project_id: str) -> dict:
        return self.env.view(project_id)

    def folder(self, env_view: dict) -> Path | None:
        hw = env_view["settings"].get("hwFolder")
        return Path(hw) / SUBDIR if hw else None

    def gate(self, project_id: str, env_view: dict | None = None) -> dict:
        """Whether the schematic can be generated: approved architecture and circuits, Altium as the EDA tool and found."""
        from app.services.hw_env import hosted
        ev = env_view or self._env(project_id)
        d = self.designs.get(project_id)
        reasons = []
        if not d:
            reasons.append({"text": "No hardware design yet: design it in Hardware architecture.", "area": "hwarch"})
        else:
            for st, area, label in (("arch", "hwarch", "Hardware architecture"), ("circuit", "circuit", "Circuit design")):
                if d.stages.get(st) is None or d.stages[st].status != "approved":
                    reasons.append({"text": f"{label} is not approved yet.", "area": area})
        if ev["settings"]["edaTool"] != "altium":
            reasons.append({"text": "The EDA tool in Tool and Environment Setup is not Altium Designer.", "area": "hwenv"})
        found = next((t for t in (ev.get("scan") or {}).get("tools", []) if t["id"] == "altium"), None)
        on_site = hosted()
        if not on_site and not (found and found["status"] == "found"):
            reasons.append({"text": "Altium Designer was not found on this PC: press Check this PC in Tool and Environment Setup.",
                            "area": "hwenv"})
        if not ev["created"]:
            reasons.append({"text": "The project has no project folder yet.", "area": "devenv"})
        return {"ok": not reasons, "reasons": reasons, "hosted": on_site,
                "altium": {"version": (found or {}).get("version", ""), "path": (found or {}).get("path", ""),
                           "license": (found or {}).get("license")}}

    def view(self, project_id: str) -> dict:
        ev = self._env(project_id)
        g = self.gate(project_id, ev)
        st = self._state(project_id)
        folder = self.folder(ev)
        plan = None
        if folder and (folder / PLAN).is_file():
            try:
                plan = json.loads((folder / PLAN).read_text(encoding="utf-8"))
            except ValueError:
                plan = None
        results = {f: (folder / f).is_file() for f in OUT_FILES} if folder else {}
        summary = None
        if plan:
            summary = {"sheets": [s["name"] for s in plan["sheets"]], "components": len(plan["components"]),
                       "nets": len(plan["nets"]), "placeholders": plan["placeholders"], "manual": plan["manual"]}
        return {"gate": g, "folder": str(folder) if folder else "", "generated": st["generated"], "plan": summary,
                "resultsReady": bool(results.get("karnex_done.txt")), "runs": st["runs"][:20],
                "steps": ["Open Altium Designer (Open in Altium opens the project).",
                          f"File › Run Script…, choose {SCRIPT} in {folder or '06_Hardware/Altium'}, then RunKarnex.",
                          "Wait for the message \"KARNEX: schematic generated\".",
                          "Back in AI Studio: Read back."]}

    def generate(self, project_id: str, mode: str = "", by: str = "") -> dict:
        ev = self._env(project_id)
        g = self.gate(project_id, ev)
        if not g["ok"]:
            raise AltiumError("Generate schematic in Altium is not possible yet.", g["reasons"], "blocked")
        folder = self.folder(ev)
        d = self.designs.get(project_id)
        name = _safe(ev["projectName"])
        plan = build_plan(d, ev["projectName"], ev["settings"].get("symbolLib", ""), ev["settings"].get("footprintLib", ""))
        st = self._state(project_id)
        existing = [s["file"] for s in plan["sheets"] if (folder / s["file"]).is_file()]
        if existing and mode not in ("keep", "restart"):
            raise AltiumError("Sheets already exist in the Altium folder: keep them (the script only adds what is missing) "
                              "or start them again (they are moved to _backup first).", [{"text": f, "area": ""} for f in existing],
                              "sheets_exist")
        steps = []
        folder.mkdir(parents=True, exist_ok=True)
        (folder / "Sheets").mkdir(exist_ok=True)
        stamp = time.strftime("%Y%m%d-%H%M%S")
        backup = folder / "_backup" / stamp
        if mode == "restart" and existing:
            backup.mkdir(parents=True, exist_ok=True)
            for f in existing:
                shutil.move(str(folder / f), str(backup / Path(f).name))
            steps.append(f"Moved {len(existing)} sheet(s) to _backup/{stamp}/.")
        files = {f"{name}.PrjPcb": prjpcb(plan), SCRIPT_PROJECT: prjscr(), SCRIPT: script(plan, str(folder), f"{name}.PrjPcb"),
                 PLAN: json.dumps(plan, indent=1, ensure_ascii=False)}
        for rel, text in files.items():
            p = folder / rel
            data = text.encode("utf-8")
            if rel.endswith(".PrjPcb") and p.exists() and _file_sha(p) != st["written"].get(rel):
                backup.mkdir(parents=True, exist_ok=True)
                shutil.copy2(p, backup / rel)
                if mode != "restart":
                    steps.append(f"Kept {rel} (changed in Altium); a copy is in _backup/{stamp}/.")
                    continue
                steps.append(f"Replaced {rel}; the earlier one is in _backup/{stamp}/.")
            p.write_bytes(data)
            st["written"][rel] = _sha(data)
            steps.append(f"Wrote {SUBDIR}/{rel}.")
        for f in OUT_FILES:                      # results of an earlier run belong to the earlier script
            if (folder / f).is_file():
                (folder / f).unlink()
        st["generated"] = {"at": _now(), "by": (by or "")[:80], "scriptHash": st["written"][SCRIPT],
                           "designVersion": plan["version"], "docId": plan["docId"], "mode": mode or "new"}
        self._save(project_id, st)
        return {**self.view(project_id), "done": steps}

    def _x2(self, project_id: str) -> str:
        g = self.gate(project_id)
        p = g["altium"]["path"]
        if g["hosted"]:
            raise AltiumError("The site runs on a server: download the files and run the script in Altium on your PC.")
        if not p or not Path(p).is_file():
            raise AltiumError("Altium Designer (X2.EXE) was not found on this PC: press Check this PC in Tool and Environment Setup.")
        return p

    def open(self, project_id: str) -> dict:
        x2 = self._x2(project_id)
        ev = self._env(project_id)
        prj = next(self.folder(ev).glob("*.PrjPcb"), None) if self.folder(ev) and self.folder(ev).is_dir() else None
        if not prj:
            raise AltiumError("Generate the files first.")
        subprocess.Popen([x2, str(prj)], close_fds=True)  # noqa: S603 - the program found by Check this PC
        return {"started": True, "command": f'"{x2}" "{prj}"'}

    def run(self, project_id: str) -> dict:
        """Start Altium with its scripting system's RunScript on the generated script (documented command line;
        it returns at once: Read back when Altium shows the KARNEX message)."""
        x2 = self._x2(project_id)
        folder = self.folder(self._env(project_id))
        if not folder or not (folder / SCRIPT).is_file():
            raise AltiumError("Generate the files first.")
        arg = f'-RScriptingSystem:RunScript(ProjectName="{folder / SCRIPT_PROJECT}"|ProcName="{folder / SCRIPT}>RunKarnex")'
        subprocess.Popen([x2, arg], close_fds=True)  # noqa: S603
        return {"started": True, "command": f'"{x2}" {arg}'}

    def download(self, project_id: str) -> bytes:
        folder = self.folder(self._env(project_id))
        if not folder or not (folder / SCRIPT).is_file():
            raise AltiumError("Generate the files first.")
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
            for p in folder.iterdir():
                if p.is_file() and p.name not in OUT_FILES:
                    z.write(p, p.name)
            z.writestr("Sheets/README.txt", "The script creates the sheets here when it runs in Altium.\r\n")
            z.writestr("HOW_TO_RUN.txt", "\r\n".join(self.view(project_id)["steps"]) + "\r\n")
        return buf.getvalue()

    def readback(self, project_id: str, uploads: dict[str, str] | None = None, by: str = "") -> dict:
        ev = self._env(project_id)
        folder = self.folder(ev)
        if not folder or not (folder / PLAN).is_file():
            raise AltiumError("Generate the files first.")
        plan = json.loads((folder / PLAN).read_text(encoding="utf-8"))
        texts = {}
        for f in OUT_FILES:
            if uploads and f in uploads:
                texts[f] = uploads[f]
            elif (folder / f).is_file():
                texts[f] = (folder / f).read_text(encoding="utf-8", errors="replace")
        if not texts.get("karnex_netlist.txt") and not texts.get("karnex_components.txt"):
            raise AltiumError("No results from Altium yet: run the script in Altium first (karnex_netlist.txt is missing).")
        got = parse_results(texts)
        cmp = compare(plan, got)
        st = self._state(project_id)
        g = self.gate(project_id, ev)
        run = {"id": f"ALT-{len(st['runs']) + 1:02d}", "at": _now(), "by": (by or "")[:80], "altiumVersion": g["altium"]["version"],
               "scriptHash": (st["generated"] or {}).get("scriptHash", ""), "designVersion": plan.get("version", ""),
               "source": "upload" if uploads else "folder", "result": cmp}
        st["runs"].insert(0, run)
        st["runs"] = st["runs"][:50]
        self._save(project_id, st)
        return {**self.view(project_id), "readback": run}
