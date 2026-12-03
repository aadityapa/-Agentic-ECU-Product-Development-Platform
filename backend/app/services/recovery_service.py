"""Phase 22 — project storage, backup, restore, export/import, recovery.

Everything for a project lives under <data>/<projectId>/. Backups and full
exports are zip snapshots of that tree; restore/import unpack them. Version
listing enumerates available backups for comparison.
"""
from __future__ import annotations

import io
import shutil
import time
import zipfile
from pathlib import Path

from app.core.config import settings


class RecoveryService:
    def __init__(self, data_dir: Path | None = None) -> None:
        self.data_dir = data_dir or settings.data_dir

    def _proj(self, project_id: str) -> Path:
        return self.data_dir / project_id

    def _backups(self, project_id: str) -> Path:
        d = self._proj(project_id) / "backups"
        d.mkdir(parents=True, exist_ok=True)
        return d

    def backup(self, project_id: str) -> str:
        proj = self._proj(project_id)
        if not proj.is_dir():
            raise FileNotFoundError(project_id)
        ts = time.strftime("%Y%m%d-%H%M%S")
        name = f"{project_id}_{ts}.zip"
        path = self._backups(project_id) / name
        self._zip_tree(proj, path, exclude={"backups"})
        return name

    def list_versions(self, project_id: str) -> list[str]:
        return sorted(p.name for p in self._backups(project_id).glob("*.zip"))

    def restore(self, project_id: str, backup_name: str) -> None:
        path = self._backups(project_id) / backup_name
        if not path.is_file():
            raise FileNotFoundError(backup_name)
        proj = self._proj(project_id)
        # keep backups; replace everything else
        for child in proj.iterdir():
            if child.name == "backups":
                continue
            if child.is_dir():
                shutil.rmtree(child)
            else:
                child.unlink()
        with zipfile.ZipFile(path) as z:
            z.extractall(proj)

    def export_project(self, project_id: str) -> bytes:
        proj = self._proj(project_id)
        if not proj.is_dir():
            raise FileNotFoundError(project_id)
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
            for f in proj.rglob("*"):
                if f.is_file() and "backups" not in f.parts:
                    z.write(f, f.relative_to(proj))
        return buf.getvalue()

    def import_project(self, project_id: str, data: bytes) -> None:
        proj = self._proj(project_id)
        proj.mkdir(parents=True, exist_ok=True)
        with zipfile.ZipFile(io.BytesIO(data)) as z:
            z.extractall(proj)

    @staticmethod
    def _zip_tree(root: Path, dest: Path, exclude: set[str]) -> None:
        with zipfile.ZipFile(dest, "w", zipfile.ZIP_DEFLATED) as z:
            for f in root.rglob("*"):
                if f.is_file() and not (set(f.relative_to(root).parts) & exclude):
                    z.write(f, f.relative_to(root))
