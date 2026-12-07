"""What the IDE Workspace & Build tab keeps per project: <data>/<project>/ide/state.json.

The engineer's choices (IDE, compiler, configuration), the module list edits and providers, the files
added or excluded, include paths and defines, the last licence check and the K-Stack module catalogue
reported by the page. Build logs and history are under <data>/<project>/ide/builds/.
"""
from __future__ import annotations

import json
import threading
from pathlib import Path

_LOCK = threading.Lock()

DEFAULTS: dict = {
    "ide": "",                      # aurix | s32ds | e2studio | mplab | cmake ("" = from the project's platform)
    "toolchain": "",
    "configuration": "Debug",       # Debug | Release
    "copyStatic": False,            # copy static BSW source into the project instead of linking it
    "autoInclude": True,            # every folder with a .h is an include path
    "manualIncludes": [],           # include paths the engineer added
    "defines": [],                  # preprocessor defines (NAME or NAME=VALUE), Debug and Release
    "excluded": [],                 # project-relative paths left out of the build
    "added": [],                    # project-relative folders / files the engineer added
    "knownIncludes": [],            # include paths written at the last update (to see what K-Stack added)
    "writtenDefines": [],           # defines written at the last update (removed ones are taken out again)
    "modules": {"add": [], "remove": [], "providers": {}},
    "catalog": None,                # {at, part, modules: [..], licensed: {..}, projectModules: [..], generator}
    "license": None,                # {checkedAt, lastGoodAt, ok, product: {...}, modules: {name: {...}}}
    "workspaceAt": "",
    "workspaceFrom": "",
}


def ide_dir(data_dir: Path, project_id: str) -> Path:
    d = Path(data_dir) / project_id / "ide"
    d.mkdir(parents=True, exist_ok=True)
    return d


def load(data_dir: Path, project_id: str) -> dict:
    f = Path(data_dir) / project_id / "ide" / "state.json"
    try:
        saved = json.loads(f.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        saved = {}
    out = json.loads(json.dumps(DEFAULTS))
    out.update({k: v for k, v in saved.items() if k in DEFAULTS})
    mods = out["modules"] if isinstance(out["modules"], dict) else {}
    out["modules"] = {"add": list(mods.get("add", [])), "remove": list(mods.get("remove", [])),
                      "providers": dict(mods.get("providers", {}))}
    return out


def save(data_dir: Path, project_id: str, state: dict) -> dict:
    with _LOCK:
        f = ide_dir(data_dir, project_id) / "state.json"
        tmp = f.with_suffix(".tmp")
        tmp.write_text(json.dumps(state, indent=2), encoding="utf-8")
        tmp.replace(f)
    return state


def update(data_dir: Path, project_id: str, **changes) -> dict:
    state = load(data_dir, project_id)
    state.update({k: v for k, v in changes.items() if k in DEFAULTS})
    return save(data_dir, project_id, state)
