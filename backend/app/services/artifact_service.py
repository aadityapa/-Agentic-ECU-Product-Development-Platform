"""Phase 12 — ARXML / XML / JSON + matrices generation and validation.

Deterministic generation (no AI). Produces the machine-readable project model,
AUTOSAR ARXML, KStack XML input, and a matrices workbook, then validates each
against structural rules (well-formedness, unique IDs, referential integrity).
"""
from __future__ import annotations

import json
import xml.etree.ElementTree as ET
from pathlib import Path

from app.core.config import settings
from app.generate.arxml import build_arxml
from app.models.artifact import (
    Artifact,
    ArtifactKind,
    ArtifactSet,
    ArtifactValidation,
)
from app.models.project import HistoryEventKind
from app.services import history_service
from app.services.project_service import ProjectService
from app.store.architecture_store import ArchitectureStore, store as default_arch_store
from app.store.requirement_store import RequirementStore, store as default_req_store


class ArtifactService:
    def __init__(
        self,
        arch_store: ArchitectureStore | None = None,
        req_store: RequirementStore | None = None,
        project_service: ProjectService | None = None,
        data_dir: Path | None = None,
    ) -> None:
        self.arch = arch_store or default_arch_store
        self.reqs = req_store or default_req_store
        self.projects = project_service or ProjectService()
        self.data_dir = data_dir or settings.data_dir

    def _dir(self, project_id: str) -> Path:
        d = self.data_dir / project_id / "artifacts"
        d.mkdir(parents=True, exist_ok=True)
        return d

    def get(self, project_id: str) -> ArtifactSet | None:
        manifest = self._dir(project_id) / "manifest.json"
        if not manifest.is_file():
            return None
        return ArtifactSet.model_validate(json.loads(manifest.read_text(encoding="utf-8")))

    def generate(self, project_id: str) -> ArtifactSet:
        project = self.projects.get(project_id)
        arch = self.arch.load(project_id)
        reqs = self.reqs.load(project_id)
        out = self._dir(project_id)
        artifacts: list[Artifact] = []

        # 1. JSON project model
        model = {
            "project": project.model_dump(),
            "requirements": [r.model_dump() for r in reqs],
            "architecture": arch.model_dump() if arch else None,
        }
        p_json = out / "project_model.json"
        p_json.write_text(json.dumps(model, indent=2), encoding="utf-8")
        artifacts.append(_artifact("project_model.json", ArtifactKind.JSON,
                                   "Machine-readable project model", p_json, _validate_json(p_json)))

        # 2. ARXML
        if arch:
            arxml = build_arxml(project.name, arch)
            p_arxml = out / f"{_safe(project.name)}.arxml"
            p_arxml.write_text(arxml, encoding="utf-8")
            artifacts.append(_artifact(p_arxml.name, ArtifactKind.ARXML,
                                       "AUTOSAR software-component composition", p_arxml,
                                       _validate_arxml(p_arxml, arch, reqs)))

            # 3. KStack XML input
            kstack = _kstack_xml(arch)
            p_k = out / "kstack_input.xml"
            p_k.write_text(kstack, encoding="utf-8")
            artifacts.append(_artifact("kstack_input.xml", ArtifactKind.XML,
                                       "KStack module configuration input", p_k,
                                       _validate_xml(p_k)))

        # 4. Matrices workbook
        try:
            p_x = self._matrices(project_id, out, arch, reqs)
            artifacts.append(_artifact("matrices.xlsx", ArtifactKind.XLSX,
                                       "Interface / communication / IO / traceability matrices",
                                       p_x, ArtifactValidation()))
        except Exception as e:  # pragma: no cover
            pass

        result = ArtifactSet(projectId=project_id, artifacts=artifacts)
        (out / "manifest.json").write_text(result.model_dump_json(indent=2), encoding="utf-8")

        history_service.append(
            project, HistoryEventKind.STAGE_CHANGED,
            f"Generated {len(artifacts)} artifact(s); all valid={result.all_valid}.",
        )
        self.projects.store.save(project)  # persist history before advancing
        try:
            self.projects.advance_stage(project_id, "configuration")
        except Exception:
            pass
        return result

    def _matrices(self, project_id, out: Path, arch, reqs) -> Path:
        import openpyxl
        from openpyxl.styles import Font

        wb = openpyxl.Workbook()
        wb.remove(wb.active)

        tr = wb.create_sheet("Traceability")
        tr.append(["Requirement", "Group", "Approval", "SWC", "Source"])
        for c in tr[1]:
            c.font = Font(bold=True)
        swc_by_req: dict[str, list[str]] = {}
        if arch:
            for s in arch.swcs:
                for rid in s.requirementIds:
                    swc_by_req.setdefault(rid, []).append(s.name)
        for r in reqs:
            tr.append([r.id, r.group.value, r.approvalStatus.value,
                       ", ".join(swc_by_req.get(r.id, [])), ", ".join(r.source)])

        iface = wb.create_sheet("Interfaces")
        iface.append(["SWC", "Provided", "Required"])
        for c in iface[1]:
            c.font = Font(bold=True)
        if arch:
            for s in arch.swcs:
                iface.append([s.name, ", ".join(s.providedInterfaces), ", ".join(s.requiredInterfaces)])

        comm = wb.create_sheet("Communication")
        comm.append(["Module", "Category", "Rationale"])
        for c in comm[1]:
            c.font = Font(bold=True)
        if arch:
            for m in arch.bsw:
                if m.category == "Communication":
                    comm.append([m.name, m.category, m.rationale])

        p = out / "matrices.xlsx"
        wb.save(p)
        return p


# ---------- helpers ----------

def _artifact(name, kind, desc, path: Path, validation) -> Artifact:
    return Artifact(
        name=name, kind=kind, description=desc, path=str(path),
        sizeBytes=path.stat().st_size if path.is_file() else 0, validation=validation,
    )


def _kstack_xml(arch) -> str:
    lines = ['<?xml version="1.0" encoding="UTF-8"?>', "<KStackConfig>", "  <Modules>"]
    for m in list(arch.bsw) + list(arch.mcal):
        lines.append(f'    <Module name="{m.name}" category="{m.category}"/>')
    lines += ["  </Modules>", "</KStackConfig>"]
    return "\n".join(lines)


def _safe(name: str) -> str:
    return "".join(c if c.isalnum() or c in "-_" else "_" for c in name) or "project"


def _validate_json(path: Path) -> ArtifactValidation:
    try:
        json.loads(path.read_text(encoding="utf-8"))
        return ArtifactValidation(valid=True)
    except json.JSONDecodeError as e:
        return ArtifactValidation(valid=False, issues=[f"Invalid JSON: {e}"])


def _validate_xml(path: Path) -> ArtifactValidation:
    try:
        ET.parse(path)
        return ArtifactValidation(valid=True)
    except ET.ParseError as e:
        return ArtifactValidation(valid=False, issues=[f"Malformed XML: {e}"])


def _validate_arxml(path: Path, arch, reqs) -> ArtifactValidation:
    issues: list[str] = []
    try:
        tree = ET.parse(path)
    except ET.ParseError as e:
        return ArtifactValidation(valid=False, issues=[f"Malformed ARXML: {e}"])
    # unique SHORT-NAMEs
    names = [el.text for el in tree.iter() if el.tag.endswith("SHORT-NAME")]
    dupes = {n for n in names if names.count(n) > 1}
    if dupes:
        issues.append(f"Duplicate SHORT-NAME(s): {', '.join(sorted(dupes))}")
    # referential: every SWC requirement id must exist
    req_ids = {r.id for r in reqs}
    for s in arch.swcs:
        for rid in s.requirementIds:
            if rid not in req_ids:
                issues.append(f"SWC {s.name} references unknown requirement {rid}")
    return ArtifactValidation(valid=not issues, issues=issues)
