"""What the Test Environment & HIL tab keeps per project: <data>/<project>/testenv/state.json.

The chosen tool, the role of each ECU on the bench (real or simulated), the bus interface and the
channel-to-port choices, the HIL system and the signal-to-HIL-channel mapping, and the manifest of the
files the tab generated (path -> sha256) per tool, so an update never overwrites a file the engineer edited.
"""
from __future__ import annotations

import json
import threading
from pathlib import Path

_LOCK = threading.Lock()

DEFAULTS: dict = {
    "tool": "vehsim",               # vehsim | canoe
    "roles": {},                    # "<bus>|<ecu>" -> real | simulate (not stored = simulate)
    "interface": "",                # bus interface id of the tool ("" = the tool's first)
    "ports": {},                    # channel name (CAN0, LIN0) -> interface port id chosen by hand
    "hil": None,                    # None = not answered, True / False
    "hilSystem": "",                # vt | scalexio | ni | other
    "hilMap": {},                   # signal name -> HIL channel id ("" = left unmapped on purpose)
    "manifest": {},                 # tool -> {relative path: sha256}
    "createdAt": {},                # tool -> time of the last create / update
    "vbs": {},                      # Karnex VBS: project (.kvbs path), folder, sent {key: value}, report, at,
                                    # pending (the plan in flight), bridge {info, hardware, at} (hosted site)
}


def env_dir(data_dir: Path, project_id: str) -> Path:
    d = Path(data_dir) / project_id / "testenv"
    d.mkdir(parents=True, exist_ok=True)
    return d


def load(data_dir: Path, project_id: str) -> dict:
    f = Path(data_dir) / project_id / "testenv" / "state.json"
    try:
        saved = json.loads(f.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        saved = {}
    out = json.loads(json.dumps(DEFAULTS))
    out.update({k: v for k, v in saved.items() if k in DEFAULTS})
    for k in ("roles", "ports", "hilMap", "manifest", "createdAt", "vbs"):
        if not isinstance(out[k], dict):
            out[k] = {}
    return out


def save(data_dir: Path, project_id: str, state: dict) -> dict:
    with _LOCK:
        f = env_dir(data_dir, project_id) / "state.json"
        tmp = f.with_suffix(".tmp")
        tmp.write_text(json.dumps(state, indent=2), encoding="utf-8")
        tmp.replace(f)
    return state
