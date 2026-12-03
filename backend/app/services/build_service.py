"""Phase 16 — build orchestration.

Drives the build worker, associates diagnostics with generated files, runs
static checks, and records compiler/version and a build report. Gracefully
reports 'skipped' when no toolchain is installed.
"""
from __future__ import annotations

from pathlib import Path

from app.core.config import settings
from app.integration import build_worker
from app.models.build import BuildResult, BuildStatus, Diagnostic
from app.models.project import HistoryEventKind, ProjectStatus
from app.services import history_service
from app.services.project_service import ProjectService


class BuildService:
    def __init__(
        self, project_service: ProjectService | None = None, data_dir: Path | None = None
    ) -> None:
        self.projects = project_service or ProjectService()
        self.data_dir = data_dir or settings.data_dir

    def _code_root(self, project_id: str) -> Path:
        return self.data_dir / project_id / "code"

    def get(self, project_id: str) -> BuildResult | None:
        import json

        path = self._code_root(project_id) / "build.json"
        if not path.is_file():
            return None
        return BuildResult.model_validate(json.loads(path.read_text(encoding="utf-8")))

    def _kstack_sources(self, project_id: str) -> Path | None:
        d = self.data_dir / project_id / "kstack" / "generated"
        return d if d.is_dir() and any(d.rglob("*.c")) else None

    def build(self, project_id: str, kind: str = "base") -> BuildResult:
        kind = "full" if str(kind).lower() == "full" else "base"
        project = self.projects.get(project_id)
        src = self._code_root(project_id) / "src"
        result = BuildResult(projectId=project_id, kind=kind)

        if not src.is_dir():
            result.status = BuildStatus.SKIPPED
            result.logs = ["No generated code to build."]
            return self._finish(project, result)

        # static analysis always runs (no external tool needed)
        result.staticAnalysis = [Diagnostic(**d) for d in build_worker.static_checks(src)]

        compiler = build_worker.find_compiler(project.setup.compiler)
        if not compiler:
            result.status = BuildStatus.SKIPPED
            result.logs = ["No host compiler found; static analysis only."]
            return self._finish(project, result)

        extra: list[Path] = []
        if kind == "full":
            ks = self._kstack_sources(project_id)
            if ks:
                extra = [ks] + [p for p in ks.rglob("*") if p.is_dir()]
                result.kstackSourcesUsed = len(list(ks.rglob("*.c")))
        wr = build_worker.compile_sources(
            compiler, src, self._code_root(project_id) / "build", extra_src_dirs=extra)
        result.compiler = wr.compiler
        result.compilerVersion = wr.version
        result.logs = wr.logs
        result.diagnostics = [Diagnostic(**d) for d in wr.diagnostics]
        if not wr.ran:
            result.status = BuildStatus.SKIPPED
        else:
            errors = [d for d in result.diagnostics if d.severity == "error"]
            result.status = BuildStatus.SUCCESS if wr.returncode == 0 and not errors else BuildStatus.FAILED
        return self._finish(project, result)

    def _finish(self, project, result: BuildResult) -> BuildResult:
        code_root = self._code_root(result.projectId)
        code_root.mkdir(parents=True, exist_ok=True)
        (code_root / "build.json").write_text(
            result.model_dump_json(indent=2), encoding="utf-8"
        )
        history_service.append(
            project, HistoryEventKind.STAGE_CHANGED,
            f"Build {result.status.value}; {len(result.diagnostics)} diagnostic(s), "
            f"{len(result.staticAnalysis)} static finding(s).",
        )
        self.projects.store.save(project)  # persist history before advancing
        try:
            self.projects.advance_stage(result.projectId, "testing")
        except Exception:
            pass
        return result
