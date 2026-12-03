"""Phase 15 — CANoe (or equivalent) simulation generation.

Generates a simulation project structure (network config, restbus nodes, CAPL
skeletons, test cases with requirement traceability). CANoe is Windows/COM only
and not present in this environment, so the service produces an exportable
project package + setup instructions (spec: if the tool is not installed,
generate an exportable package). An adapter seam exists for other tools.
"""
from __future__ import annotations

import zipfile
from pathlib import Path

from app.core.config import settings
from app.core.ids import new_job_id
from app.models.project import HistoryEventKind
from app.models.simulation import SimTestCase, SimulationProject
from app.services import history_service
from app.services.project_service import ProjectService
from app.store.architecture_store import ArchitectureStore, store as default_arch_store
from app.store.requirement_store import RequirementStore, store as default_req_store


class SimulationService:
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
        d = self.data_dir / project_id / "simulation"
        d.mkdir(parents=True, exist_ok=True)
        return d

    def get(self, project_id: str) -> SimulationProject | None:
        import json

        path = self._dir(project_id) / "sim.json"
        if not path.is_file():
            return None
        return SimulationProject.model_validate(json.loads(path.read_text(encoding="utf-8")))

    def generate(self, project_id: str, tool: str = "CANoe") -> SimulationProject:
        project = self.projects.get(project_id)
        arch = self.arch.load(project_id)
        reqs = self.reqs.load(project_id)
        work = self._dir(project_id)
        staging = work / "project"
        staging.mkdir(parents=True, exist_ok=True)

        nodes = [s.name for s in arch.swcs] if arch else ["ECU_UnderTest"]
        # network config
        (staging / "network.cfg").write_text(
            "[Network]\nName=Vehicle\nBaudrate=500000\n"
            + "".join(f"[Node]\nName={n}\n" for n in nodes),
            encoding="utf-8",
        )
        # CAPL skeleton
        (staging / "restbus.can").write_text(
            "/* CAPL restbus simulation (generated skeleton) */\n"
            "on start { write(\"Restbus simulation started\"); }\n",
            encoding="utf-8",
        )

        # requirement-based test cases
        cases: list[SimTestCase] = []
        for i, r in enumerate([r for r in reqs if r.approvalStatus.value == "approved"][:20], start=1):
            cases.append(
                SimTestCase(
                    id=f"SIM-TC-{i:03d}",
                    name=f"Verify {r.title}",
                    requirementIds=[r.id],
                    stimulus="Inject signals per requirement",
                    expected=r.acceptanceCriteria or "Behaviour matches requirement.",
                )
            )
        tc_lines = "\n".join(f"{c.id}\t{c.name}\t{','.join(c.requirementIds)}" for c in cases)
        (staging / "testcases.tsv").write_text("ID\tName\tRequirements\n" + tc_lines, encoding="utf-8")

        (staging / "README.txt").write_text(
            f"{tool} simulation package (generated)\n"
            "=====================================\n\n"
            f"{tool} is not installed in this environment. To run:\n"
            f"1. Open {tool}, create a new configuration.\n"
            "2. Import network.cfg and the DBC/ARXML from the artifacts.\n"
            "3. Add restbus.can as a CAPL node.\n"
            "4. Import testcases.tsv into the test unit.\n",
            encoding="utf-8",
        )

        pkg = work / f"{tool.lower()}_package.zip"
        with zipfile.ZipFile(pkg, "w", zipfile.ZIP_DEFLATED) as z:
            for f in staging.rglob("*"):
                if f.is_file():
                    z.write(f, f.relative_to(staging))

        result = SimulationProject(
            projectId=project_id, tool=tool, toolPresent=False, nodes=nodes,
            files=[str(p.relative_to(staging)) for p in staging.rglob("*") if p.is_file()],
            testCases=cases, packagePath=str(pkg),
        )
        (work / "sim.json").write_text(result.model_dump_json(indent=2), encoding="utf-8")

        history_service.append(
            project, HistoryEventKind.STAGE_CHANGED,
            f"{tool} simulation package generated ({len(cases)} test cases). Job {new_job_id()}.",
        )
        self.projects.store.save(project)  # persist history before advancing
        try:
            self.projects.advance_stage(project_id, "simulation")
        except Exception:
            pass
        return result
