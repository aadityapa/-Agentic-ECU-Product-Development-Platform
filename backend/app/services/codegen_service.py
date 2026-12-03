"""Phase 13 — source-code generation.

Generates SWC skeletons, unit-test skeletons and a main loop from the approved
architecture. On regeneration, user code inside protected regions is preserved
(rule 8). Generated code references requirement/architecture IDs. Completion of
generation never implies production readiness.
"""
from __future__ import annotations

from pathlib import Path

from app.core.config import settings
from app.generate import codegen
from app.models.codegen import CodeGenResult, FileKind, GeneratedFile
from app.models.project import HistoryEventKind
from app.services import approval, history_service
from app.services.project_service import ProjectService
from app.store.architecture_store import ArchitectureStore, store as default_arch_store
from app.store.requirement_store import RequirementStore, store as default_req_store


class NoArchitecture(Exception):
    pass


class CodegenService:
    def __init__(
        self,
        arch_store: ArchitectureStore | None = None,
        project_service: ProjectService | None = None,
        data_dir: Path | None = None,
        req_store: RequirementStore | None = None,
    ) -> None:
        self.arch = arch_store or default_arch_store
        self.projects = project_service or ProjectService()
        self.data_dir = data_dir or settings.data_dir
        self.reqs = req_store or default_req_store

    def _root(self, project_id: str) -> Path:
        d = self.data_dir / project_id / "code"
        d.mkdir(parents=True, exist_ok=True)
        return d

    def get(self, project_id: str) -> CodeGenResult | None:
        import json

        manifest = self._root(project_id) / "manifest.json"
        if not manifest.is_file():
            return None
        return CodeGenResult.model_validate(json.loads(manifest.read_text(encoding="utf-8")))

    def generate(self, project_id: str) -> CodeGenResult:
        approval.require_gate_open(project_id, self.reqs)  # requirements approved
        arch = self.arch.load(project_id)
        if not arch:
            raise NoArchitecture("Generate and approve the architecture first.")

        root = self._root(project_id)
        (root / "src").mkdir(exist_ok=True)
        (root / "test").mkdir(exist_ok=True)
        files: list[GeneratedFile] = []
        preserved_files = 0

        for swc in arch.swcs:
            files.append(self._emit(root, f"src/{swc.name}.h", FileKind.HEADER,
                                    codegen.swc_header(swc), swc.requirementIds))
            f, pres = self._emit_merge(root, f"src/{swc.name}.c", FileKind.SOURCE,
                                       codegen.swc_source(swc), swc.requirementIds)
            files.append(f)
            preserved_files += pres
            f2, pres2 = self._emit_merge(root, f"test/test_{swc.name}.c", FileKind.TEST,
                                         codegen.swc_test(swc), swc.requirementIds)
            files.append(f2)
            preserved_files += pres2

        fm, presm = self._emit_merge(root, "src/main.c", FileKind.SOURCE,
                                     codegen.main_c(arch.swcs), [])
        files.append(fm)
        preserved_files += presm

        result = CodeGenResult(
            projectId=project_id,
            codeRoot=str(root),
            files=files,
            preservedFiles=preserved_files,
            productionReady=False,
        )
        (root / "manifest.json").write_text(result.model_dump_json(indent=2), encoding="utf-8")

        project = self.projects.get(project_id)
        history_service.append(
            project, HistoryEventKind.STAGE_CHANGED,
            f"Generated {len(files)} source file(s); preserved user code in {preserved_files}.",
        )
        self.projects.store.save(project)  # persist history before advancing
        try:
            self.projects.advance_stage(project_id, "code")
        except Exception:
            pass
        return result

    def _emit(self, root: Path, rel: str, kind: FileKind, text: str, reqs: list[str]) -> GeneratedFile:
        path = root / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding="utf-8")
        return GeneratedFile(
            path=rel, kind=kind, requirementIds=reqs,
            protectedRegions=text.count("USER CODE BEGIN"),
            sizeBytes=len(text.encode()),
        )

    def _emit_merge(self, root: Path, rel: str, kind: FileKind, text: str, reqs: list[str]):
        path = root / rel
        preserved = 0
        if path.is_file():
            old = path.read_text(encoding="utf-8")
            text, preserved = codegen.merge_user_regions(text, old)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding="utf-8")
        gf = GeneratedFile(
            path=rel, kind=kind, requirementIds=reqs,
            protectedRegions=text.count("USER CODE BEGIN"),
            preserved=preserved > 0, sizeBytes=len(text.encode()),
        )
        return gf, (1 if preserved > 0 else 0)
