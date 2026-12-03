"""Searchable knowledge base of what is on this computer.

The contents of the installed S32 Design Studio (SDK driver APIs, examples,
linker and start-up files, documentation, help pages inside the plug-ins) are
read once, cut into passages and stored in a local SQLite full-text index
(projects/_ide/knowledge.db). The chatbot and the other AI steps look passages
up here and send only the few relevant ones with a question: a model behind an
API key cannot be trained, but it can be handed the right pages every time.

Nothing is uploaded when the index is built. Only the passages picked for a
question travel with that question to the AI provider.
"""
from __future__ import annotations

import hashlib
import html
import os
import re
import sqlite3
import threading
import time
import zipfile
from pathlib import Path

from app.core.config import settings

SCHEMA = 3
_TEXT_EXT = {".h", ".c", ".txt", ".md", ".ld", ".s", ".htm", ".html", ".xml", ".dox", ".mk", ".cmake"}
_DOC_EXT = {".pdf"}
# build_tools holds the compilers with six copies of the GCC/glibc manuals: they
# would fill the index before the SDK is reached, and the model knows GCC anyway
_SKIP_DIRS = {"jre", "p2", ".git", "configuration", "features", "msys32", "dropins", ".metadata", "build_tools"}
# read first, so the SDK and the examples are in even when a limit stops the reading
_FIRST = ("S32DS/software", "S32DS/examples", "Release_Notes", "eclipse/plugins")
_SKIP_PARTS = ("/arm-none-eabi/", "/lib/gcc/", "/share/locale/", "/node_modules/", "/site-packages/")
_MAX_FILE = 700_000
_MAX_CHUNKS = 160_000
_MAX_SECONDS = 20 * 60
_CHUNK = 1400
_PDF_PAGES = 400
_lock = threading.Lock()
_state: dict = {"running": False, "files": 0, "chunks": 0, "message": "", "startedAt": 0.0}

_STOP = set("""a an and are as at be by can could do does for from has have how i in into is it its me my of on or
our should that the their then there these this to use used using was what when where which why will with would you
your please need want get set tell show give make about""".split())


def _dir() -> Path:
    d = Path(settings.data_dir) / "_ide"
    d.mkdir(parents=True, exist_ok=True)
    return d


def db_path() -> Path:
    return _dir() / "knowledge.db"


def _connect() -> sqlite3.Connection:
    con = sqlite3.connect(str(db_path()), timeout=30)
    con.execute("PRAGMA journal_mode=WAL")
    return con


def _create(con: sqlite3.Connection) -> bool:
    """Create the tables. Returns True when full-text search (FTS5) is there."""
    con.execute("CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT)")
    try:
        con.execute("CREATE VIRTUAL TABLE IF NOT EXISTS passages USING fts5("
                    "title, body, path UNINDEXED, source UNINDEXED, kind UNINDEXED, tokenize='unicode61')")
        return True
    except sqlite3.OperationalError:
        con.execute("CREATE TABLE IF NOT EXISTS passages (title TEXT, body TEXT, path TEXT, source TEXT, kind TEXT)")
        return False


def _is_fts(con: sqlite3.Connection) -> bool:
    row = con.execute("SELECT sql FROM sqlite_master WHERE name='passages'").fetchone()
    return bool(row and row[0] and "fts5" in row[0].lower())


# ---------------------------------------------------------------- reading
def _strip_html(text: str) -> str:
    text = re.sub(r"(?is)<(script|style|head)\b.*?</\1>", " ", text)
    text = re.sub(r"(?i)<(br|/p|/div|/li|/tr|/h\d)\s*/?>", "\n", text)
    text = re.sub(r"<[^>]+>", " ", text)
    text = html.unescape(text)
    return re.sub(r"[ \t\r\f]+", " ", re.sub(r"\n\s*\n+", "\n\n", text)).strip()


def _pdf_text(path: Path) -> str:
    try:
        from pypdf import PdfReader
    except Exception:  # noqa: BLE001
        return ""
    try:
        reader = PdfReader(str(path))
        out = []
        for i, page in enumerate(reader.pages):
            if i >= _PDF_PAGES:
                break
            out.append(page.extract_text() or "")
        return "\n\n".join(out)
    except Exception:  # noqa: BLE001
        return ""


def chunks_of(text: str, size: int = _CHUNK) -> list[str]:
    """Cut text into passages at blank lines, never in the middle of a line."""
    text = text.replace("\r\n", "\n").replace("\r", "\n")
    out: list[str] = []
    cur = ""
    for block in re.split(r"\n\s*\n", text):
        block = block.strip("\n")
        if not block.strip():
            continue
        while len(block) > size:                    # a very long block: cut at line ends
            cut = block.rfind("\n", 0, size)
            cut = cut if cut > size // 3 else size
            if cur:
                out.append(cur)
                cur = ""
            out.append(block[:cut])
            block = block[cut:].lstrip("\n")
        if len(cur) + len(block) + 2 > size and cur:
            out.append(cur)
            cur = block
        else:
            cur = (cur + "\n\n" + block) if cur else block
    if cur:
        out.append(cur)
    return [c for c in out if len(c.strip()) > 40]


def _kind(rel: str) -> str:
    low = rel.lower()
    if low.endswith((".htm", ".html", ".pdf", ".md", ".txt", ".dox")):
        return "example" if "/examples/" in low else "doc"
    if "/examples/" in low:
        return "example"
    if low.endswith(".h"):
        return "api"
    if low.endswith((".ld", ".s")):
        return "startup"
    return "source"


def _other_device(rel: str, device: str, devices: set[str]) -> bool:
    """True for a file that belongs to a different MCU than the project's
    (examples/S32K116/..., doc/html_S32K148/...)."""
    others = [d for d in devices if d != device]
    if not others:
        return False
    found = re.findall(r"(?<![A-Za-z0-9])(" + "|".join(map(re.escape, sorted(others, key=len, reverse=True)))
                       + r")(?![A-Za-z0-9])", rel)
    return bool(found) and not re.search(r"(?<![A-Za-z0-9])" + re.escape(device) + r"(?![A-Za-z0-9])", rel)


def _wanted(rel: str, name: str, ext: str) -> bool:
    low = rel.lower()
    if any(p in low for p in _SKIP_PARTS):
        return False
    if ext in _DOC_EXT:
        return True
    if ext not in _TEXT_EXT:
        return False
    if ext == ".xml":
        return name in ("plugin.xml",) or "/examples/" in low
    if ext == ".c":                                # driver and example code, not the compiler's own sources
        return "/examples/" in low or "/platform/" in low or "/rtos/" in low or "/middleware/" in low
    if ext == ".s":
        return "startup" in name.lower()
    if ext == ".h":
        return "/software/" in low or "/examples/" in low
    return True


_seen: set[bytes] = set()                 # passages already stored in this build (same text in many examples)


def _add(con: sqlite3.Connection, title: str, text: str, rel: str, source: str, kind: str) -> int:
    n = 0
    for i, c in enumerate(chunks_of(text)):
        if source == "s32ds":
            h = hashlib.blake2b(c.encode("utf-8", "replace"), digest_size=10).digest()
            if h in _seen:
                continue
            _seen.add(h)
        con.execute("INSERT INTO passages (title, body, path, source, kind) VALUES (?,?,?,?,?)",
                    (title if i == 0 else f"{title} (part {i + 1})", c, rel, source, kind))
        n += 1
    return n


def _index_jar(con: sqlite3.Connection, jar: Path, rel: str, deadline: float) -> tuple[int, int]:
    """Help pages (HTML) inside a documentation plug-in."""
    files = chunks = 0
    try:
        with zipfile.ZipFile(jar) as z:
            for info in z.infolist():
                if time.time() > deadline or files > 4000:
                    break
                low = info.filename.lower()
                if not low.endswith((".htm", ".html")) or info.file_size > _MAX_FILE or info.file_size < 200:
                    continue
                text = _strip_html(z.read(info).decode("utf-8", errors="replace"))
                if len(text) < 80:
                    continue
                title = Path(info.filename).stem.replace("_", " ")
                chunks += _add(con, title, text, f"{rel}!/{info.filename}", "s32ds", "doc")
                files += 1
    except Exception:  # noqa: BLE001
        pass
    return files, chunks


def build(root: str | Path, device: str = "S32K144", devices: list[str] | None = None) -> dict:
    """Read the installation into the index. Replaces what was there for S32DS."""
    root = Path(root)
    known = {d for d in (devices or []) if re.match(r"[A-Z]+\d", d)}
    started = time.time()
    deadline = started + _MAX_SECONDS
    with _lock:
        _state.update(running=True, files=0, chunks=0, message="Reading S32 Design Studio", startedAt=started)
        con = _connect()
        try:
            _create(con)
            con.execute("DELETE FROM passages WHERE source='s32ds'")
            files = chunks = skipped_pdf = 0
            complete = True
            _seen.clear()
            first = [root / f for f in _FIRST if (root / f).is_dir()]

            def walk():
                for start in first:
                    yield from os.walk(start)
                for cur, dirs, names in os.walk(root):
                    dirs[:] = [d for d in dirs if Path(cur) / d not in first]
                    yield cur, dirs, names

            for cur, dirs, names in walk():
                dirs[:] = sorted(d for d in dirs if d.lower() not in _SKIP_DIRS)
                if time.time() > deadline or chunks >= _MAX_CHUNKS:
                    complete = False
                    break
                for name in names:
                    p = Path(cur) / name
                    rel = str(p.relative_to(root)).replace("\\", "/")
                    ext = p.suffix.lower()
                    if ext == ".jar":
                        # the IDE's own help, not the Java and plug-in development manuals of Eclipse
                        if (re.search(r"(doc|help|userguide|manual)", name, re.I)
                                and re.search(r"(nxp|s32|freescale|pemicro|cdt|embsys|segger|gnu)", name, re.I)):
                            f, c = _index_jar(con, p, rel, deadline)
                            files += f
                            chunks += c
                        continue
                    if not _wanted(rel, name, ext) or _other_device(rel, device, known):
                        continue
                    try:
                        size = p.stat().st_size
                    except OSError:
                        continue
                    if ext in _DOC_EXT:
                        if size > 40_000_000:
                            continue
                        text = _pdf_text(p)
                        if not text.strip():
                            skipped_pdf += 1
                            continue
                    else:
                        if size > _MAX_FILE or size < 60:
                            continue
                        try:
                            text = p.read_bytes().decode("utf-8", errors="replace")
                        except OSError:
                            continue
                        if ext in (".htm", ".html"):
                            text = _strip_html(text)
                    chunks += _add(con, name, text, rel, "s32ds", _kind(rel))
                    files += 1
                    if files % 200 == 0:
                        con.commit()
                        _state.update(files=files, chunks=chunks)
            for k, v in (("schema", str(SCHEMA)), ("root", str(root)), ("device", device), ("files", str(files)),
                         ("chunks", str(chunks)), ("complete", "1" if complete else "0"),
                         ("pdfSkipped", str(skipped_pdf)), ("builtAt", time.strftime("%Y-%m-%dT%H:%M:%S")),
                         ("seconds", f"{time.time() - started:.1f}")):
                con.execute("INSERT OR REPLACE INTO meta (k, v) VALUES (?,?)", (k, v))
            con.commit()
        finally:
            con.close()
            _seen.clear()
            _state.update(running=False, message="")
    try:                                           # give the space of the replaced passages back
        con = sqlite3.connect(str(db_path()), timeout=30)
        con.execute("PRAGMA wal_checkpoint(TRUNCATE)")
        con.execute("VACUUM")
        con.close()
    except sqlite3.Error:
        pass
    return status()


def get_meta(key: str) -> str:
    if not db_path().is_file():
        return ""
    con = _connect()
    try:
        _create(con)
        row = con.execute("SELECT v FROM meta WHERE k=?", (key,)).fetchone()
        return row[0] if row else ""
    finally:
        con.close()


def set_meta(key: str, value: str) -> None:
    con = _connect()
    try:
        _create(con)
        con.execute("INSERT OR REPLACE INTO meta (k, v) VALUES (?,?)", (key, value))
        con.commit()
    finally:
        con.close()


def clear_source(source: str) -> None:
    con = _connect()
    try:
        _create(con)
        con.execute("DELETE FROM passages WHERE source=?", (source,))
        con.commit()
    finally:
        con.close()


def add_text(source: str, title: str, text: str, path: str = "", kind: str = "note") -> int:
    """Store a text of the application's own (a project note, a pin map)."""
    con = _connect()
    try:
        _create(con)
        con.execute("DELETE FROM passages WHERE source=? AND path=?", (source, path or title))
        n = _add(con, title, text, path or title, source, kind)
        con.commit()
        return n
    finally:
        con.close()


def status() -> dict:
    out = {"ready": False, "running": bool(_state["running"]), "files": 0, "chunks": 0, "root": "", "device": "",
           "builtAt": "", "complete": True, "pdfSkipped": 0, "seconds": 0.0, "progressFiles": _state["files"],
           "progressChunks": _state["chunks"], "sizeBytes": 0, "kinds": {}, "appChunks": 0}
    p = db_path()
    if not p.is_file():
        return out
    try:
        con = _connect()
        try:
            meta = dict(con.execute("SELECT k, v FROM meta WHERE k NOT LIKE 'sig:%'").fetchall())
            if not _state["running"]:
                out["kinds"] = dict(con.execute("SELECT kind, COUNT(*) FROM passages GROUP BY kind").fetchall())
        finally:
            con.close()
    except sqlite3.Error:
        return out
    out.update(ready=bool(meta.get("chunks")) and int(meta.get("chunks", "0")) > 0,
               files=int(meta.get("files", "0")), chunks=int(meta.get("chunks", "0")), root=meta.get("root", ""),
               device=meta.get("device", ""), builtAt=meta.get("builtAt", ""),
               complete=meta.get("complete", "1") == "1", pdfSkipped=int(meta.get("pdfSkipped", "0")),
               seconds=float(meta.get("seconds", "0") or 0), sizeBytes=p.stat().st_size,
               schema=int(meta.get("schema", "0") or 0), appChunks=int(meta.get("appChunks", "0") or 0))
    return out


# ---------------------------------------------------------------- search
def terms_of(question: str) -> list[str]:
    seen: list[str] = []
    for raw in re.findall(r"[A-Za-z][A-Za-z0-9_]{1,}|\d{3,}", question):
        for t in [raw] + (raw.split("_") if "_" in raw else []):
            t = t.lower()
            if len(t) >= 2 and t not in _STOP and t not in seen:
                seen.append(t)
    return seen[:24]


# what an engineer says -> what the S32K SDK and K-Stack call it
_ALSO = {
    "can": ["flexcan"], "spi": ["lpspi"], "i2c": ["lpi2c"], "uart": ["lpuart"], "serial": ["lpuart"],
    "lin": ["lpuart", "lin"], "pwm": ["ftm"], "timer": ["lpit", "lptmr", "ftm"], "watchdog": ["wdog"],
    "adc": ["adc"], "eeprom": ["flash", "ftfc"], "gpio": ["pins"], "pin": ["pins", "port"],
    "clock": ["clock", "scg"], "interrupt": ["interrupt", "nvic"], "sleep": ["power", "smc"],
    "dma": ["edma"], "rtos": ["freertos"], "debug": ["debug", "pemicro"], "flashing": ["flash", "debug"],
    "bootloader": ["bootloader", "rchw"], "crc": ["crc"], "rtc": ["rtc"],
}


def search(question: str, k: int = 8, per_file: int = 2, sources: list[str] | None = None) -> list[dict]:
    """The passages that best match the question, best first. `sources`
    limits the search (s32ds, app, project:<id>)."""
    terms = terms_of(question)
    for t in list(terms):
        for extra in _ALSO.get(t, []):
            if extra not in terms:
                terms.append(extra)
    if not terms or not db_path().is_file():
        return []
    try:
        con = _connect()
    except sqlite3.Error:
        return []
    try:
        rows: list[tuple] = []
        if _is_fts(con):
            # identifiers such as LPSPI_DRV_MasterInit are stored as separate words
            parts = []
            for t in terms:
                words = [w for w in t.split("_") if w]
                if len(words) > 1:
                    parts.append('"' + " ".join(words) + '"')
                elif len(t) >= 4:
                    parts.append(f'"{t}"*')
                else:
                    parts.append(f'"{t}"')
            q = " OR ".join(parts)
            try:
                where, args = "", []
                if sources:
                    where = " AND source IN (" + ",".join("?" for _ in sources) + ")"
                    args = list(sources)
                rows = con.execute(
                    "SELECT title, body, path, source, kind, bm25(passages, 4.0, 1.0) AS score "
                    f"FROM passages WHERE passages MATCH ?{where} ORDER BY score LIMIT ?",  # noqa: S608
                    (q, *args, k * 6)).fetchall()
            except sqlite3.OperationalError:
                rows = []
        else:
            like = " OR ".join("body LIKE ?" for _ in terms[:6])
            found = con.execute(f"SELECT title, body, path, source, kind FROM passages WHERE {like} LIMIT 400",  # noqa: S608
                                [f"%{t}%" for t in terms[:6]]).fetchall()
            if sources:
                found = [r for r in found if r[3] in sources]
            scored = [(*r, -sum(r[1].lower().count(t) for t in terms)) for r in found]
            rows = sorted(scored, key=lambda r: r[5])[: k * 6]
    finally:
        con.close()
    out: list[dict] = []
    per: dict[str, int] = {}
    for title, body, path, source, kind, score in rows:
        if per.get(path, 0) >= per_file:
            continue
        per[path] = per.get(path, 0) + 1
        out.append({"title": title, "text": body, "path": path, "source": source, "kind": kind,
                    "score": round(-float(score), 3)})
        if len(out) >= k:
            break
    return out


# ---------------------------------------------------------------- start-up
def start_background_build(force: bool = False) -> bool:
    """Build the index in the background when S32DS was scanned and the index
    is missing, old or for another installation. Returns True when started."""
    if os.environ.get("ECU_IDE_SCAN", "1") == "0" and not force:
        return False
    if _state["running"]:
        return False
    from app.services import ide_knowledge

    def work() -> None:
        try:
            from app.services import app_knowledge

            app_knowledge.ensure_app()             # boards, catalogue, K-Stack notes: quick, always there
            prof = None
            for _ in range(60):                    # the installation scan may still be running
                prof = ide_knowledge.load()
                if prof and prof.get("root"):
                    break
                time.sleep(5)
            if not prof or not prof.get("root") or not Path(prof["root"]).is_dir():
                return
            st = status()
            if (not force and st["ready"] and st["root"] == str(Path(prof["root"])) and st.get("schema") == SCHEMA
                    and st["complete"]):
                return
            build(prof["root"], "S32K144", prof.get("devices") or [])
        except Exception:  # noqa: BLE001
            _state.update(running=False, message="")

    threading.Thread(target=work, name="knowledge-base", daemon=True).start()
    return True
