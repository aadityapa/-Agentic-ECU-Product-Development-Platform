"""What K-Stack needs repaired around its Sync / Update, learnt on real projects.

* The same message name in two CAN databases (a gateway: the diagnostic frames
  are on the body bus and on the diagnostic bus) makes K-Stack name two
  containers alike, and CanIf, CanTp and Dcm then fail to generate. In the
  copies K-Stack reads (never in the engineer's originals) every repeat gets
  the channel as a suffix.
* After the sync K-Stack leaves a few things it cannot generate from: one
  "CanNmTxPdu" per NM channel under the same name, and the node addresses of
  the LIN transport NSdus unset. ``repair_config`` fixes these in the Config
  files while K-Stack is closed.
"""
from __future__ import annotations

import re
from pathlib import Path

_BO = re.compile(r"^(BO_\s+\d+\s+)(\w+)(\s*:)", re.M)


def db_text(data: bytes) -> tuple[str, bool]:
    """(text, packed) of a CAN database. K-Stack's own .kdbc is the DBC text gzip-compressed: read as it
    is, nothing in it would be found (no node list, no messages, no repeated names)."""
    from app.extract.extractor import unwrap

    plain = unwrap(data)
    return plain.decode("latin-1"), plain is not data


def db_bytes(text: str, packed: bool) -> bytes:
    """The database as K-Stack reads it: compressed again when it came compressed."""
    data = text.encode("latin-1")
    if not packed:
        return data
    import gzip

    return gzip.compress(data, mtime=0)


def unique_messages(files: list[tuple[str, str]]) -> tuple[list[str], list[str]]:
    """[(channel, dbc text)] in channel order -> (texts, notes). A message name that an earlier
    database already has gets "_<channel>" in the later one."""
    seen: set[str] = set()
    out, notes = [], []
    for channel, text in files:
        mine: set[str] = set()
        renamed: list[str] = []

        def sub(m: re.Match) -> str:
            name = m.group(2)
            if name in seen:
                new = f"{name}_{channel}"
                renamed.append(name)
                mine.add(new)
                return f"{m.group(1)}{new}{m.group(3)}"
            mine.add(name)
            return m.group(0)

        out.append(_BO.sub(sub, text))
        seen |= mine
        if renamed:
            notes.append(f"{len(renamed)} message(s) on {channel} have the same name as on an earlier channel "
                         f"(for example {renamed[0]}): in K-Stack's copy they are named …_{channel}.")
    return out, notes


def unique_copies(input_dir: Path, channel_of: dict[str, str]) -> tuple[dict[str, Path], list[str]]:
    """{file name: path K-Stack shall read} for the .dbc files whose message names had to be made
    unique. The copies go to Input/_kstack: the files in Input itself stay as the engineer has them
    (they are kept in step with 01_User_Data, so they must not be changed here)."""
    paths = sorted((input_dir / n for n in channel_of if n.lower().endswith((".dbc", ".kdbc")) and (input_dir / n).is_file()),
                   key=lambda p: (channel_of[p.name], p.name))
    out_dir = input_dir / "_kstack"
    if len(paths) < 2:
        return {}, []
    read = [db_text(p.read_bytes()) for p in paths]                     # bytes: line ends stay as they are
    texts = [t for t, _ in read]
    new, notes = unique_messages([(channel_of[p.name], t) for p, t in zip(paths, texts)])
    out: dict[str, Path] = {}
    for p, old, t, (_, packed) in zip(paths, texts, new, read):
        if t == old:
            continue
        out_dir.mkdir(parents=True, exist_ok=True)
        target = out_dir / p.name
        data = db_bytes(t, packed)
        if not target.is_file() or target.read_bytes() != data:
            target.write_bytes(data)
        out[p.name] = target
    return out, notes


def _first_nad(ldf_text: str) -> str:
    m = re.search(r"configured_NAD\s*=\s*(0x[0-9A-Fa-f]+|\d+)", ldf_text)
    return str(int(m.group(1), 0)) if m else ""


def repair_config(cfg_dir: Path, input_dir: Path | None = None) -> list[str]:
    """Fix what K-Stack's own sync leaves ungenerable. Safe to run again: it only changes what is still wrong."""
    notes: list[str] = []
    nm = cfg_dir / "CanNm.xml"
    if nm.is_file():
        text = nm.read_text(encoding="utf-8")
        parts = re.split(r"(<ShortName>CanNmChannel_\w+</ShortName>)", text)
        names: list[str] = []
        if len(parts) > 3:
            for i in range(1, len(parts), 2):
                ch = re.search(r"CanNmChannel_(\w+)<", parts[i]).group(1)
                if "<ShortName>CanNmTxPdu</ShortName>" in parts[i + 1]:
                    parts[i + 1] = parts[i + 1].replace("<ShortName>CanNmTxPdu</ShortName>", f"<ShortName>CanNmTxPdu_{ch}</ShortName>", 1)
                    names.append(f"CanNmTxPdu_{ch}")
            if len(names) > 1:
                nm.write_text("".join(parts), encoding="utf-8")
                # the references to them, in the order of the channels
                for other in cfg_dir.glob("*.xml"):
                    t = other.read_text(encoding="utf-8")
                    it = iter(names)
                    new = re.sub(r"(CanNmChannel/CanNmTxPdu/)CanNmTxPdu(</Target>)", lambda m: f"{m.group(1)}{next(it, names[-1])}{m.group(2)}", t)
                    if new != t:
                        other.write_text(new, encoding="utf-8")
                notes.append(f"CanNm: the {len(names)} NM transmit PDUs had the same name; each now carries its channel.")
    tp = cfg_dir / "LinTp.xml"
    if tp.is_file():
        text = tp.read_text(encoding="utf-8")
        nad = ""
        for ldf in (sorted(input_dir.glob("*.ldf")) if input_dir and input_dir.is_dir() else []):
            nad = _first_nad(ldf.read_text(encoding="latin-1")) or nad
        if nad:
            pat = re.compile(r"(<Name>(?:Rx|Tx)NodeAddress</Name>\s*<Kind>\d+</Kind>)(?!\s*<Value>)")
            new, n = pat.subn(lambda m: f"{m.group(1)}\n                  <Value>{nad}</Value>", text)
            if n:
                tp.write_text(new, encoding="utf-8")
                notes.append(f"LinTp: {n} node address(es) were not set; set to the NAD {nad} of the first LIN slave in the LDF. Check them.")
    dcm = cfg_dir / "Dcm.xml"
    if dcm.is_file():
        text = dcm.read_text(encoding="utf-8")
        tables = re.findall(r"<ShortName>(DcmDsdServiceTable\w*)</ShortName>\s*<DefinitionPath>/AUTOSAR/EcucDefs/([\w/]+)</DefinitionPath>", text)
        if len(tables) == 1:             # one service table: every protocol dispatches through it
            target = f"./KSTACK/Ecuc/{tables[0][1]}/{tables[0][0]}"
            new, n = re.subn(r"(<Name>DcmDsl_ServiceTabel</Name>\s*<Dest>DcmDsdServiceTable</Dest>\s*)<Target />", lambda m: f"{m.group(1)}<Target>{target}</Target>", text)
            if n:
                dcm.write_text(new, encoding="utf-8")
                notes.append(f"Dcm: {n} protocol(s) had no service table; they now use {tables[0][0]}.")
    return notes
