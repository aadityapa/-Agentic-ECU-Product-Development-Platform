"""Project files of the IDE project (phase 4): the tree with where each file comes from, adding, moving
and excluding files, and the include paths / defines / exclusions written to .cproject, .project and
CMakeLists.txt.

Origins: template (the IDE template: Libraries, linker script, project files), kstack (K-Stack's
generated configuration), rte, static (static BSW source), swc, pinplan (include/io_map.h), custom
(drivers made for modules outside K-Stack), user (src/app and the engineer's other files), added (files
and folders the engineer added here). Excluded files keep their origin and are marked.

Only src/app and folders the engineer added may be moved or renamed; gen/ (K-Stack's GenFolder), the
template's libraries and the static BSW are protected.
"""
from __future__ import annotations

import os
import re
from pathlib import Path, PurePosixPath

BUILD_DIRS = {"build", "debug", "release", ".metadata", ".settings", ".git", ".vscode", "__pycache__", "nbproject/private"}
TEMPLATE_DIRS = ("Libraries", "Configurations", "Lcf", "Project_Settings", "SDK")
TEMPLATE_FILES = {".project", ".cproject", "CMakeLists.txt", "README.txt", "README.md", "Makefile", "project.mk"}
MAX_NODES = 4000


class FileOpError(ValueError):
    pass


def is_build_dir(name: str, configs: list[str] | None = None) -> bool:
    low = name.lower()
    return low in BUILD_DIRS or name in (configs or []) or low.startswith("tricore ") or low.startswith("arm ")


def configurations(proj: Path) -> list[str]:
    """Build configuration names in .cproject (their output folders carry the same name)."""
    try:
        text = (proj / ".cproject").read_text(encoding="utf-8", errors="replace")
    except OSError:
        return []
    return list(dict.fromkeys(re.findall(r'<configuration [^>]*?name="([^"]+)"', text)))


def _under(rel: str, prefixes) -> bool:
    return any(rel == p or rel.startswith(p.rstrip("/") + "/") for p in prefixes if p)


def origin(rel: str, gen_rel: str, added: list[str]) -> str:
    p = PurePosixPath(rel)
    if _under(rel, added):
        return "added"
    if rel == "include/io_map.h":
        return "pinplan"
    if gen_rel and _under(rel, [gen_rel]):
        rest = rel[len(gen_rel):].lstrip("/")
        return "rte" if rest.lower().startswith("rte") else "kstack"
    if _under(rel, ["bsw/static"]):
        return "static"
    if _under(rel, ["bsw/gen"]):
        return "kstack"
    if _under(rel, ["swc"]):
        return "swc"
    if _under(rel, ["rte"]):
        return "rte"
    if _under(rel, ["src/app"]):
        return "user"
    if p.parts and p.parts[0] == "drivers" and len(p.parts) > 1 and re.match(r"(wrap|cdd)_", p.parts[1]):
        return "custom"
    if p.parts and p.parts[0] in TEMPLATE_DIRS:
        return "template"
    if len(p.parts) == 1 and (p.name in TEMPLATE_FILES or p.suffix.lower() in (".lsl", ".ld", ".launch")):
        return "template"
    return "user"


def movable(rel: str, added: list[str]) -> bool:
    return _under(rel, ["src/app"]) or _under(rel, added)


def protected(rel: str, gen_rel: str) -> bool:
    o = origin(rel, gen_rel, [])
    return o in ("kstack", "rte", "static", "template") and not _under(rel, ["src/app"])


def _safe(proj: Path, rel: str) -> tuple[Path, str]:
    rel = (rel or "").replace("\\", "/").strip("/")
    if not rel or ".." in PurePosixPath(rel).parts or re.match(r"^[A-Za-z]:", rel):
        raise FileOpError(f"Not a path inside the project: {rel or '(empty)'}")
    full = (proj / rel).resolve()
    if proj.resolve() not in full.parents and full != proj.resolve():
        raise FileOpError(f"Not a path inside the project: {rel}")
    return full, rel


def tree(proj: Path, gen_rel: str, state: dict, links: dict[str, str] | None = None,
         kstack_root: str = "") -> dict:
    """{nodes: [{path, name, type, origin, excluded, protected, movable, depth, linked}], truncated}."""
    nodes: list[dict] = []
    added, excluded = state.get("added", []), state.get("excluded", [])
    configs = configurations(proj)
    truncated = False
    if not proj.is_dir():
        return {"nodes": [], "truncated": False, "root": str(proj)}

    def walk(folder: Path, depth: int) -> None:
        nonlocal truncated
        try:
            entries = sorted(os.scandir(folder), key=lambda e: (not e.is_dir(), e.name.lower()))
        except OSError:
            return
        for e in entries:
            if len(nodes) >= MAX_NODES:
                truncated = True
                return
            rel = Path(e.path).relative_to(proj).as_posix()
            if e.is_dir() and (is_build_dir(e.name, configs) or rel.lower() in BUILD_DIRS):
                continue
            nodes.append({"path": rel, "name": e.name, "type": "dir" if e.is_dir() else "file",
                          "origin": origin(rel, gen_rel, added), "excluded": _under(rel, excluded),
                          "protected": protected(rel, gen_rel), "movable": movable(rel, added),
                          "depth": depth, "linked": False})
            if e.is_dir():
                walk(Path(e.path), depth + 1)
    walk(proj, 0)
    for rel, target in sorted((links or {}).items()):
        if (proj / rel).exists():
            continue
        real = Path(kstack_root) / target.split("/", 1)[1] if kstack_root and "/" in target else None
        nodes.append({"path": rel, "name": rel.rsplit("/", 1)[-1], "type": "dir", "origin": "static",
                      "excluded": _under(rel, excluded), "protected": True, "movable": False,
                      "depth": rel.count("/"), "linked": True,
                      "target": "${KSTACK_ROOT}/" + target.split("/", 1)[1] if "/" in target else target,
                      "files": sum(1 for _ in real.rglob("*.[ch]")) if real and real.is_dir() else 0})
    return {"nodes": nodes, "truncated": truncated, "root": str(proj)}


# ---------------------------------------------------------------- operations
def add_files(proj: Path, folder: str, files: list[tuple[str, bytes]], gen_rel: str, state: dict,
              overwrite: bool = False) -> dict:
    """Write uploaded files under `folder` (a file name may carry sub-folders, as a dropped folder does)."""
    folder = (folder or "src/app").replace("\\", "/").strip("/")
    _base, folder = _safe(proj, folder)
    if protected(folder, gen_rel):
        raise FileOpError(f"{folder} is generated or part of the template: add files to src/app or a folder of yours.")
    written, skipped = [], []
    for name, data in files:
        target, rel = _safe(proj, f"{folder}/{name}")
        if target.exists() and not overwrite:
            skipped.append(rel)
            continue
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)
        written.append(rel)
    if written and not _under(folder, ["src/app"]) and not _under(folder, state["added"]):
        state["added"].append(folder)
    return {"written": written, "skipped": skipped}


def new_folder(proj: Path, parent: str, name: str, gen_rel: str, state: dict) -> str:
    if not re.fullmatch(r"[A-Za-z0-9_.\- ]{1,80}", name or "") or name in (".", ".."):
        raise FileOpError("A folder name uses letters, digits, '_', '-', '.' and spaces.")
    rel = f"{parent.strip('/')}/{name}" if parent and parent.strip("/") else name
    full, rel = _safe(proj, rel)
    if protected(rel, gen_rel):
        raise FileOpError(f"{parent or 'This folder'} is protected: new folders go under src/app or a folder of yours.")
    if full.exists():
        raise FileOpError(f"{rel} already exists.")
    full.mkdir(parents=True)
    if not _under(rel, ["src/app"]) and not _under(rel, state["added"]):
        state["added"].append(rel)
    return rel


def move(proj: Path, src: str, dst: str, gen_rel: str, state: dict) -> str:
    s, src = _safe(proj, src)
    d, dst = _safe(proj, dst)
    if not s.exists():
        raise FileOpError(f"{src} does not exist.")
    if not movable(src, state["added"]):
        raise FileOpError(f"{src} cannot be moved: only src/app and folders you added can be moved or renamed.")
    if protected(dst, gen_rel) or _under(dst, ["bsw", "gen"]):
        raise FileOpError(f"{dst} is inside a protected folder.")
    if d.exists():
        raise FileOpError(f"{dst} already exists.")
    d.parent.mkdir(parents=True, exist_ok=True)
    s.rename(d)

    def follow(paths: list[str]) -> list[str]:
        return [dst + p[len(src):] if _under(p, [src]) else p for p in paths]
    was_added = _under(src, state["added"])
    state["added"] = follow(state["added"])
    if was_added is False and not _under(dst, ["src/app"]) and not _under(dst, state["added"]):
        state["added"].append(dst)
    state["excluded"] = follow(state["excluded"])
    state["manualIncludes"] = follow(state.get("manualIncludes", []))
    return dst


def exclude(proj: Path, rel: str, on: bool, state: dict) -> list[str]:
    _full, rel = _safe(proj, rel)
    ex = [p for p in state["excluded"] if p != rel]
    if on:
        ex.append(rel)
    state["excluded"] = sorted(ex)
    return state["excluded"]


# ---------------------------------------------------------------- include paths
def header_dirs(proj: Path, state: dict, links: dict[str, str] | None = None, kstack_root: str = "") -> tuple[list[str], dict[str, list[str]]]:
    """(folders holding a .h, header name -> folders when the same name is in more than one)."""
    configs = configurations(proj)
    excluded = state.get("excluded", [])
    dirs: set[str] = set()
    names: dict[str, list[str]] = {}

    def scan(root: Path, prefix: str) -> None:
        for folder, sub, files in os.walk(root):
            sub[:] = [d for d in sub if not is_build_dir(d, configs)]
            rel = Path(folder).relative_to(root).as_posix()
            rel = prefix if rel == "." else (f"{prefix}/{rel}" if prefix else rel)
            if excluded and _under(rel or ".", excluded):
                continue
            hs = [f for f in files if f.lower().endswith(".h")]
            if hs:
                dirs.add(rel or ".")
                for h in hs:
                    names.setdefault(h.lower(), []).append(rel or ".")
    if proj.is_dir():
        scan(proj, "")
    for rel, target in (links or {}).items():
        if kstack_root and "/" in target and not (proj / rel).exists():
            real = Path(kstack_root) / target.split("/", 1)[1]
            if real.is_dir():
                scan(real, rel)
    dups = {n: sorted(v) for n, v in names.items() if len(v) > 1}
    return sorted(dirs), dups


def include_view(proj: Path, state: dict, gen_rel: str, links: dict[str, str] | None = None, kstack_root: str = "") -> dict:
    auto, dups = header_dirs(proj, state, links, kstack_root) if state.get("autoInclude", True) else ([], {})
    known = set(state.get("knownIncludes") or [])
    manual = list(state.get("manualIncludes", []))
    rows = [{"path": d, "kind": "auto", "new": bool(known) and d not in known,
             "origin": origin(d, gen_rel, state.get("added", [])) if d != "." else "user"} for d in auto]
    rows += [{"path": m, "kind": "manual", "new": False, "origin": "user"} for m in manual if m not in auto]
    pending = [r["path"] for r in rows if r["new"]]
    kstack_new = [p for p in pending if gen_rel and _under(p, [gen_rel])]
    return {"paths": rows, "pending": pending, "kstackNew": kstack_new, "duplicates": dups,
            "defines": state.get("defines", []), "autoInclude": state.get("autoInclude", True),
            "inSync": not pending}


def all_includes(proj: Path, state: dict, links: dict[str, str] | None = None, kstack_root: str = "") -> list[str]:
    auto = header_dirs(proj, state, links, kstack_root)[0] if state.get("autoInclude", True) else []
    return list(dict.fromkeys([*auto, *state.get("manualIncludes", [])]))


_WS = re.compile(r'"?\$\{workspace_loc:/(?:\$\{ProjName\}|[^}/]+)/?([^}]*)\}"?')


def _value(rel: str) -> str:
    rel = "" if rel == "." else rel
    return f'&quot;${{workspace_loc:/${{ProjName}}/{rel}}}&quot;'


def write_cproject(text: str, includes: list[str], defines: list[str], excluded: list[str],
                   previous_includes: list[str], previous_defines: list[str]) -> str:
    """Include paths and defines of every configuration (Debug and Release, every compiler), and the
    files left out of the build. Values the engineer or the template put there are kept, except the
    project paths whose folder this update no longer has."""
    prev_inc, prev_def = set(previous_includes or []), set(previous_defines or [])

    def fix_option(m: re.Match) -> str:
        head, body, tail = m.group(1), m.group(2), m.group(3)
        kind = re.search(r'valueType="(\w+)"', head).group(1)
        vals = re.findall(r'<listOptionValue[^>]*value="([^"]*)"[^>]*/>', body)
        indent = re.search(r"\n(\s*)<listOptionValue", body)
        pad = indent.group(1) if indent else "\t" * 10
        keep: list[str] = []
        if kind == "includePath":
            ours = set(includes)
            for v in vals:
                w = _WS.fullmatch(v.replace("&quot;", '"'))
                rel = (w.group(1).strip("/") or ".") if w else None
                if rel is None or (rel not in prev_inc and rel not in ours):
                    keep.append(v)            # the template's or the engineer's own (kept even if gone)
            new = keep + [_value(i) for i in includes]
        else:
            keep = [v for v in vals if v not in prev_def and v not in defines]
            new = keep + list(defines)
        items = "".join(f'\n{pad}<listOptionValue builtIn="false" value="{v}"/>' for v in dict.fromkeys(new))
        close_pad = re.search(r"\n(\s*)$", body)
        return head + items + ("\n" + close_pad.group(1) if close_pad else "\n") + tail

    text = re.sub(r'(<option\b[^>]*valueType="(?:includePath|definedSymbols)"[^>]*>)(.*?)(</option>)',
                  fix_option, text, flags=re.S)
    # an option written empty (<option .../>) gets its values too
    def fill_empty(m: re.Match) -> str:
        kind = m.group(2)
        vals = [_value(i) for i in includes] if kind == "includePath" else list(defines)
        if not vals:
            return m.group(0)
        return (m.group(1) + ">" + "".join(f'<listOptionValue builtIn="false" value="{v}"/>' for v in vals) + "</option>")
    text = re.sub(r'(<option\b[^>]*valueType="(includePath|definedSymbols)"[^>]*?)\s*/>', fill_empty, text)
    excl = "|".join(excluded)

    def fix_entry(m: re.Match) -> str:
        tag = re.sub(r'\s+excluding="[^"]*"', "", m.group(0))
        return tag.replace("<entry ", f'<entry excluding="{excl}" ', 1) if excl else tag
    return re.sub(r'<entry\b[^>]*kind="sourcePath"[^>]*name=""[^>]*/>', fix_entry, text)


def write_project(text: str, links: dict[str, str], kstack_root: str) -> str:
    """Eclipse linked folders bsw/static/<Module> -> KSTACK_ROOT/... and the KSTACK_ROOT path variable."""
    others = re.findall(r"<link>.*?</link>", text, flags=re.S)
    others = [o for o in others if not re.search(r"<name>bsw/static/", o)]
    ours = [f"\t\t<link>\n\t\t\t<name>{rel}</name>\n\t\t\t<type>2</type>\n\t\t\t<locationURI>{target}</locationURI>\n\t\t</link>"
            for rel, target in sorted(links.items())]
    block = "\t<linkedResources>\n" + "\n".join([*(f"\t\t{o.strip()}" for o in others), *ours]) + "\n\t</linkedResources>\n" \
        if (others or ours) else ""
    text = re.sub(r"\s*<linkedResources>.*?</linkedResources>\n?", "\n", text, flags=re.S)
    if block:
        text = text.replace("</projectDescription>", block + "</projectDescription>")
    vars_ = re.findall(r"<variable>.*?</variable>", text, flags=re.S)
    vars_ = [v for v in vars_ if "<name>KSTACK_ROOT</name>" not in v]
    if kstack_root and links:
        uri = "file:/" + kstack_root.replace("\\", "/").lstrip("/")
        vars_.append(f"<variable>\n\t\t\t<name>KSTACK_ROOT</name>\n\t\t\t<value>{uri}</value>\n\t\t</variable>")
    text = re.sub(r"\s*<variableList>.*?</variableList>\n?", "\n", text, flags=re.S)
    if vars_:
        vl = "\t<variableList>\n" + "\n".join(f"\t\t{v.strip()}" for v in vars_) + "\n\t</variableList>\n"
        text = text.replace("</projectDescription>", vl + "</projectDescription>")
    return re.sub(r"\n{3,}", "\n\n", text)


CMAKE_BEGIN = "# >>> KARNEX AI Studio: include paths, defines and excluded files (rewritten on every update) >>>"
CMAKE_END = "# <<< KARNEX AI Studio <<<"
CMAKE_OURS = "# CMakeLists.txt written by KARNEX AI Studio."


def _cmake_path(rel: str, links: dict[str, str]) -> str:
    for lrel, target in links.items():
        if _under(rel, [lrel]) and "/" in target:
            return "${KSTACK_ROOT}/" + target.split("/", 1)[1] + rel[len(lrel):]
    return "${CMAKE_CURRENT_SOURCE_DIR}" + ("" if rel == "." else "/" + rel)


def cmake_block(includes: list[str], defines: list[str], excluded: list[str], links: dict[str, str],
                kstack_root: str) -> str:
    q = lambda s: '"' + s.replace('"', '\\"') + '"'  # noqa: E731
    lines = [CMAKE_BEGIN]
    if links:
        lines.append(f'set(KSTACK_ROOT {q(kstack_root.replace(chr(92), "/"))} CACHE PATH "K-Stack install folder")')
    lines.append("set(KARNEX_INCLUDE_DIRS")
    lines += [f"  {q(_cmake_path(i, links))}" for i in includes]
    lines.append(")")
    lines.append("set(KARNEX_DEFINES")
    lines += [f"  {q(d)}" for d in defines]
    lines.append(")")
    lines.append("set(KARNEX_STATIC_DIRS")
    lines += [f"  {q('${KSTACK_ROOT}/' + t.split('/', 1)[1])}" for _r, t in sorted(links.items()) if "/" in t]
    lines.append(")")
    lines.append("set(KARNEX_EXCLUDED")
    lines += [f"  {q('${CMAKE_CURRENT_SOURCE_DIR}/' + e)}" for e in excluded]
    lines.append(")")
    lines.append(CMAKE_END)
    return "\n".join(lines) + "\n"


def cmake_full(name: str, block: str, source_dirs: list[str]) -> str:
    dirs = " ".join(f'"${{CMAKE_CURRENT_SOURCE_DIR}}/{d}"' for d in source_dirs)
    return (f"{CMAKE_OURS} Your own settings go in project.cmake (included at the end, never overwritten).\n"
            "cmake_minimum_required(VERSION 3.20)\n"
            f"project({name} C ASM)\n\n{block}\n"
            "set(KARNEX_SOURCES)\n"
            f"foreach(dir {dirs} ${{KARNEX_STATIC_DIRS}})\n"
            "  if(EXISTS \"${dir}\")\n"
            "    file(GLOB_RECURSE found \"${dir}/*.c\")\n"
            "    list(APPEND KARNEX_SOURCES ${found})\n"
            "  endif()\n"
            "endforeach()\n"
            "foreach(ex ${KARNEX_EXCLUDED})\n"
            "  list(FILTER KARNEX_SOURCES EXCLUDE REGEX \"^${ex}\")\n"
            "endforeach()\n"
            f"add_executable({name}.elf ${{KARNEX_SOURCES}})\n"
            f"target_include_directories({name}.elf PRIVATE ${{KARNEX_INCLUDE_DIRS}})\n"
            f"target_compile_definitions({name}.elf PRIVATE ${{KARNEX_DEFINES}})\n"
            "include(${CMAKE_CURRENT_SOURCE_DIR}/project.cmake OPTIONAL)\n")


def write_cmake(path: Path, name: str, block: str, source_dirs: list[str]) -> str:
    """Rewrites a CMakeLists.txt this application wrote; in one of the engineer's only the marked block."""
    old = path.read_text(encoding="utf-8", errors="replace") if path.is_file() else ""
    ours = not old or old.startswith(CMAKE_OURS) or "file(GLOB_RECURSE BSW_SRC src/bsw/*.c)" in old
    if ours:
        text = cmake_full(name, block, source_dirs)
    elif CMAKE_BEGIN in old and CMAKE_END in old:
        text = re.sub(re.escape(CMAKE_BEGIN) + r".*?" + re.escape(CMAKE_END) + r"\n?", lambda _m: block, old, flags=re.S)
    else:
        text = old.rstrip("\n") + "\n\n" + block
    path.write_text(text, encoding="utf-8")
    return "rewritten" if ours else "block"


def write_all(proj: Path, name: str, state: dict, links: dict[str, str], kstack_root: str,
              source_dirs: list[str]) -> dict:
    """Write include paths, defines, exclusions and links into the project files; remember what was written."""
    includes = all_includes(proj, state, links, kstack_root)
    defines = [d for d in state.get("defines", []) if d]
    written = []
    cp = proj / ".cproject"
    if cp.is_file():
        text = cp.read_text(encoding="utf-8", errors="replace")
        new = write_cproject(text, includes, defines, state.get("excluded", []),
                             state.get("knownIncludes", []), state.get("writtenDefines", []))
        if new != text:
            cp.write_text(new, encoding="utf-8")
            written.append(".cproject")
    pp = proj / ".project"
    if pp.is_file():
        text = pp.read_text(encoding="utf-8", errors="replace")
        new = write_project(text, links, kstack_root)
        if new != text:
            pp.write_text(new, encoding="utf-8")
            written.append(".project")
    write_cmake(proj / "CMakeLists.txt", name, cmake_block(includes, defines, state.get("excluded", []), links, kstack_root),
                source_dirs)
    written.append("CMakeLists.txt")
    state["knownIncludes"] = includes
    state["writtenDefines"] = defines
    return {"written": written, "includes": includes}
