"""Phase 23 — final reports and delivery package.

Assembles the complete delivery package: approved requirements, architecture,
artifacts, source code, tests, traceability, governance, build report, accepted
risks/assumptions and a tool-version manifest, plus a human-readable summary.
Never claims production readiness or certification.
"""
from __future__ import annotations

import io
import json
import platform
import zipfile
from pathlib import Path

from app.core.config import settings
from app.services.traceability_service import TraceabilityService
from app.store.architecture_store import ArchitectureStore
from app.store.file_store import FileStore
from app.store.issue_store import IssueStore
from app.store.requirement_store import RequirementStore


class ReportService:
    def __init__(self, data_dir: Path | None = None) -> None:
        self.data_dir = data_dir or settings.data_dir

    def _proj(self, project_id: str) -> Path:
        return self.data_dir / project_id

    def summary(self, project_id: str) -> str:
        project = FileStore(data_dir=self.data_dir).load(project_id)
        reqs = RequirementStore(data_dir=self.data_dir).load(project_id)
        arch = ArchitectureStore(data_dir=self.data_dir).load(project_id)
        issues = IssueStore(data_dir=self.data_dir).load(project_id)
        approved = sum(1 for r in reqs if r.approvalStatus.value == "approved")
        accepted_risks = [
            i for i in issues
            if i.resolution.action.value in ("ignored", "accepted_risk")
        ]
        lines = [
            f"# {project.name} — ECU project summary",
            "",
            f"- ECU type: {project.ecuType or 'not confirmed'}",
            f"- Status: {project.status.value}",
            f"- Requirements: {len(reqs)} ({approved} approved)",
            f"- SWCs: {len(arch.swcs) if arch else 0}, "
            f"BSW: {len(arch.bsw) if arch else 0}, MCAL: {len(arch.mcal) if arch else 0}",
            f"- Accepted risks / assumptions: {len(accepted_risks)}",
            "",
            "## Known limitations",
            "- Generated code is a skeleton and is NOT production-certified.",
            "- Functional safety and cybersecurity are assisted, not certified.",
            "",
            "## Accepted risks",
        ]
        for i in accepted_risks:
            lines.append(f"- [{i.severity.value}] {i.description} — {i.resolution.justification or ''}")
        if not accepted_risks:
            lines.append("- none")
        # every software release with the System Engineering baseline it was built from
        lines += ["", "## Software releases"]
        try:
            from app.services.release_service import ReleaseService
            rels = ReleaseService(self.data_dir).load(project_id)["releases"]
        except Exception:  # noqa: BLE001 - the summary must not fail on releases
            rels = []
        for r in rels:
            m = r.get("baseline") or {}
            lines.append(f"- {r['version']} ({r['id']}, {r['createdAt'][:10]}): {m.get('milestone') or '-'} · {m.get('label', 'No baseline')}"
                         f" · fingerprint {m.get('short') or '-'} · {(r.get('signature') or {}).get('text', '')}")
        if not rels:
            lines.append("- none")
        return "\n".join(lines) + "\n"

    def tool_manifest(self) -> dict:
        import fastapi
        import pydantic

        return {
            "python": platform.python_version(),
            "fastapi": fastapi.__version__,
            "pydantic": pydantic.VERSION,
            "generator": "ECU AI Development Assistant",
            "productionCertified": False,
        }

    def delivery_package(self, project_id: str) -> bytes:
        proj = self._proj(project_id)
        trace = TraceabilityService(data_dir=self.data_dir).matrix(project_id)
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
            # include everything the project produced (except backups/logs)
            for f in proj.rglob("*"):
                if f.is_file() and "backups" not in f.parts:
                    z.writestr(f"project/{f.relative_to(proj)}", f.read_bytes())
            z.writestr("SUMMARY.md", self.summary(project_id))
            z.writestr("traceability.json", trace.model_dump_json(indent=2))
            z.writestr("tool_manifest.json", json.dumps(self.tool_manifest(), indent=2))
            z.writestr("README.txt",
                       "ECU project delivery package.\n"
                       "Contains requirements, architecture, artifacts, source, tests,\n"
                       "traceability and reports. NOT production-certified.\n")
        return buf.getvalue()
