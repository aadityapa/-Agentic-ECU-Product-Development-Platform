"""Background watcher: keeps every project's K-Stack inputs up to date.

Every few seconds it looks at the input folders of each project that has a
project folder (01_User_Data/dbc, ldf, cdd, other and 02_KStack/Input). When a
file was added, edited or removed there, it syncs that project, so the K-Stack
project always lists the current files. It only compares file times and
sizes, so an idle check costs almost nothing.

Turn it off with ECU_WATCH_INPUTS=0; set the period with ECU_WATCH_SECONDS.
"""
from __future__ import annotations

import logging
import os
import threading
from pathlib import Path

log = logging.getLogger("ecu.inputs")
_started = False


def _projects(data_dir: Path) -> list[str]:
    try:
        return [p.name for p in data_dir.iterdir() if (p / "workspace.json").is_file()]
    except OSError:
        return []


def check_all() -> int:
    """One pass over all projects. Returns how many were synced."""
    from app.services.workspace_service import WorkspaceService

    svc = WorkspaceService()
    n = 0
    for pid in _projects(svc.data_dir):
        try:
            res = svc.sync_if_changed(pid)
        except Exception as e:  # noqa: BLE001 — one bad project must not stop the others
            log.warning("Input sync failed for %s: %s", pid, e)
            continue
        if res and res.any:
            n += 1
            log.info("K-Stack inputs updated for %s: added %s, changed %s, removed %s",
                     pid, res.added, res.changed, res.removed)
    return n


def start() -> None:
    global _started
    if _started or os.environ.get("ECU_WATCH_INPUTS", "1") == "0":
        return
    _started = True
    period = max(2.0, float(os.environ.get("ECU_WATCH_SECONDS", "5") or 5))
    stop = threading.Event()

    def loop() -> None:
        while not stop.wait(period):
            check_all()

    threading.Thread(target=loop, name="kstack-input-watcher", daemon=True).start()
    log.info("Watching project input folders every %.0f s", period)
