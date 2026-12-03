"""Phase 11 — KStack orchestration.

The webpage prepares KStack inputs, invokes it (when present), captures logs,
parses errors, collects generated code and records traceability. When KStack is
not installed it produces an exportable package (input + instructions) instead of
faking a run.
"""
from __future__ import annotations

import shutil
import zipfile
from pathlib import Path

from app.core.config import settings
from app.integration import kstack_adapter
from app.models.kstack import KStackRun, KStackStatus
from app.models.project import HistoryEventKind
from app.services import history_service
from app.services.project_service import ProjectService


class KStackService:
    def __init__(
        self,
        project_service: ProjectService | None = None,
        data_dir: Path | None = None,
    ) -> None:
        self.projects = project_service or ProjectService()
        self.data_dir = data_dir or settings.data_dir

    def _dir(self, project_id: str) -> Path:
        d = self.data_dir / project_id / "kstack"
        d.mkdir(parents=True, exist_ok=True)
        return d

    def get(self, project_id: str) -> KStackRun | None:
        path = self._dir(project_id) / "run.json"
        if not path.is_file():
            return None
        import json

        return KStackRun.model_validate(json.loads(path.read_text(encoding="utf-8")))

    def run(self, project_id: str) -> KStackRun:
        project = self.projects.get(project_id)
        work = self._dir(project_id)

        input_path = self.data_dir / project_id / "artifacts" / "kstack_input.xml"
        run = KStackRun(projectId=project_id, inputPath=str(input_path))

        if not input_path.is_file():
            run.status = KStackStatus.ERROR
            run.errors.append("KStack input not found. Generate artifacts (Phase 12) first.")
            return self._save(project_id, run)

        kstack_path = kstack_adapter.locate(project.setup.kstackLocation)

        if not kstack_path:
            # Tool absent -> exportable package + instructions.
            pkg = self._export_package(project_id, work, input_path)
            run.status = KStackStatus.EXPORTED
            run.packagePath = str(pkg)
            run.logs.append("KStack not found; produced exportable package + instructions.")
            return self._save(project_id, run)

        out_dir = work / "generated"
        try:
            result = kstack_adapter.invoke(kstack_path, input_path, out_dir)
        except kstack_adapter.KStackUnavailable as e:
            run.status = KStackStatus.ERROR
            run.errors.append(str(e))
            return self._save(project_id, run)

        run.outputDir = str(out_dir)
        run.logs = result.logs
        run.errors = result.errors
        run.generatedFiles = result.generated
        run.status = KStackStatus.INTEGRATED if result.returncode == 0 and not result.errors else KStackStatus.INVOKED

        history_service.append(
            project, HistoryEventKind.STAGE_CHANGED,
            f"KStack run: {run.status.value}, {len(run.generatedFiles)} file(s).",
        )
        self.projects.store.save(project)
        return self._save(project_id, run)

    def _export_package(self, project_id: str, work: Path, input_path: Path) -> Path:
        staging = work / "package"
        staging.mkdir(parents=True, exist_ok=True)
        shutil.copy(input_path, staging / input_path.name)
        (staging / "README.txt").write_text(
            "KStack input package\n"
            "====================\n\n"
            "KStack was not found on this machine. To generate configuration code:\n"
            "1. Install KStack and note its executable path.\n"
            "2. Set the KStack location in Project > Settings (kstackLocation).\n"
            "3. Run: kstack --input kstack_input.xml --output ./generated\n"
            "4. Re-run KStack integration here to collect and integrate the output.\n",
            encoding="utf-8",
        )
        pkg = work / "kstack_package.zip"
        with zipfile.ZipFile(pkg, "w", zipfile.ZIP_DEFLATED) as z:
            for f in staging.rglob("*"):
                if f.is_file():
                    z.write(f, f.relative_to(staging))
        return pkg

    def _save(self, project_id: str, run: KStackRun) -> KStackRun:
        (self._dir(project_id) / "run.json").write_text(
            run.model_dump_json(indent=2), encoding="utf-8"
        )
        return run
