"""Phase 12 (subset) — Excel requirement workbook export.

Deterministic file generation (no AI). Produces a multi-sheet workbook:
System / Hardware / Software requirement sheets plus a traceability sheet linking
each requirement back to its source statement. Written to a temp path returned
to the API for download.
"""
from __future__ import annotations

import tempfile
from pathlib import Path

from app.models.requirement import ReqGroup, Requirement
from app.store.requirement_store import RequirementStore, store as default_req_store

_HEADERS = [
    "ID", "Title", "Statement", "Type", "Priority", "Safety class",
    "Security", "Verification", "Acceptance criteria", "Source", "Approval",
]


class ExportService:
    def __init__(self, req_store: RequirementStore | None = None) -> None:
        self.reqs = req_store or default_req_store

    def requirement_workbook(self, project_id: str, project_name: str) -> Path:
        import openpyxl
        from openpyxl.styles import Font

        reqs = self.reqs.load(project_id)
        wb = openpyxl.Workbook()
        wb.remove(wb.active)

        for group, sheet_name in (
            (ReqGroup.SYSTEM, "System"),
            (ReqGroup.HARDWARE, "Hardware"),
            (ReqGroup.SOFTWARE, "Software"),
        ):
            ws = wb.create_sheet(sheet_name)
            ws.append(_HEADERS)
            for c in ws[1]:
                c.font = Font(bold=True)
            for r in [x for x in reqs if x.group == group]:
                ws.append(_row(r))
            _autosize(ws)

        # traceability sheet
        tr = wb.create_sheet("Traceability")
        tr.append(["Requirement ID", "Group", "Source statement", "Source refs"])
        for c in tr[1]:
            c.font = Font(bold=True)
        for r in reqs:
            tr.append([r.id, r.group.value, r.sourceStatementId or "", ", ".join(r.source)])
        _autosize(tr)

        # summary sheet first
        summary = wb.create_sheet("Summary", 0)
        summary.append(["Project", project_name])
        summary.append(["Total requirements", len(reqs)])
        summary.append(["System", sum(1 for r in reqs if r.group == ReqGroup.SYSTEM)])
        summary.append(["Hardware", sum(1 for r in reqs if r.group == ReqGroup.HARDWARE)])
        summary.append(["Software", sum(1 for r in reqs if r.group == ReqGroup.SOFTWARE)])
        summary.append(["Approved", sum(1 for r in reqs if r.approvalStatus.value == "approved")])

        out = Path(tempfile.gettempdir()) / f"{project_id}_requirements.xlsx"
        wb.save(out)
        return out


def _row(r: Requirement) -> list:
    return [
        r.id, r.title, r.statement, r.type.value, r.priority.value,
        r.safetyClass, "yes" if r.securityRelevant else "no",
        r.verificationMethod, r.acceptanceCriteria, ", ".join(r.source),
        r.approvalStatus.value,
    ]


def _autosize(ws) -> None:
    for col in ws.columns:
        width = max((len(str(c.value)) for c in col if c.value is not None), default=10)
        ws.column_dimensions[col[0].column_letter].width = min(60, max(12, width + 2))
