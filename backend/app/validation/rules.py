"""Deterministic validation rules (Phase 6).

These are engineering checks — pure functions over analysis + questionnaire +
project state. No AI here (rule 5): the AI proposes, these rules verify. Each
rule yields ValidationIssues with a stable id so resolutions survive re-runs.
"""
from __future__ import annotations

from typing import Optional

from app.models.analysis import AnalysisResult, RequirementClass, StatementFlag
from app.models.issue import Severity, ValidationIssue, make_issue_id
from app.models.project import Project
from app.models.questionnaire import Questionnaire
from app.validation import calculators

FLAG_SEVERITY = {
    StatementFlag.CONFLICT: Severity.CRITICAL,
    StatementFlag.INCOMPLETE: Severity.CRITICAL,
    StatementFlag.AMBIGUOUS: Severity.MAJOR,
    StatementFlag.MISSING_UNITS: Severity.MAJOR,
    StatementFlag.UNVERIFIABLE: Severity.MAJOR,
    StatementFlag.DUPLICATE: Severity.MINOR,
}

FLAG_WHY = {
    StatementFlag.CONFLICT: "Conflicting requirements cannot both be satisfied.",
    StatementFlag.INCOMPLETE: "An incomplete statement cannot be implemented or tested.",
    StatementFlag.AMBIGUOUS: "Ambiguous wording leads to differing interpretations.",
    StatementFlag.MISSING_UNITS: "A quantity without units/limits is not measurable.",
    StatementFlag.UNVERIFIABLE: "Subjective wording cannot be objectively verified.",
    StatementFlag.DUPLICATE: "Duplicate requirements cause maintenance drift.",
}


def run_all(
    project: Project,
    analysis: Optional[AnalysisResult],
    questionnaire: Optional[Questionnaire],
) -> list[ValidationIssue]:
    issues: list[ValidationIssue] = []
    issues += _requirement_completeness(analysis)
    issues += _ecu_confirmed(project, analysis)
    issues += _communication_consistency(questionnaire)
    issues += _safety_assumption(questionnaire)
    issues += _communication_load(questionnaire, analysis)
    issues += _memory_feasibility(questionnaire)
    issues += _diagnostic_consistency(questionnaire, analysis)
    return issues


def _requirement_completeness(analysis: Optional[AnalysisResult]) -> list[ValidationIssue]:
    if not analysis:
        return [
            ValidationIssue(
                id=make_issue_id("no-analysis", "project"),
                ruleId="no-analysis",
                severity=Severity.BLOCKER,
                description="No analysis has been run.",
                why="Requirements must be analyzed before validation.",
                recommendation="Import requirements and run Analyze.",
                options=["Analyze now"],
            )
        ]
    out: list[ValidationIssue] = []
    for s in analysis.statements:
        for flag in s.flags:
            sev = FLAG_SEVERITY.get(flag, Severity.MINOR)
            out.append(
                ValidationIssue(
                    id=make_issue_id(f"flag-{flag.value}", s.id),
                    ruleId=f"flag-{flag.value}",
                    severity=sev,
                    description=f"{flag.value.replace('_', ' ').title()}: “{s.text[:80]}”",
                    why=FLAG_WHY.get(flag, "Requires attention."),
                    recommendation="Clarify or rewrite the statement to be atomic and measurable.",
                    options=["Accept recommendation", "Modify", "Defer", "Ignore with justification"],
                    affectedStatementIds=[s.id],
                    sourceRefs=s.sourceRefs,
                )
            )
    return out


def _ecu_confirmed(project: Project, analysis: Optional[AnalysisResult]) -> list[ValidationIssue]:
    if not analysis or not analysis.ecuIdentification.recommended:
        return []
    if project.ecuType:
        return []
    return [
        ValidationIssue(
            id=make_issue_id("ecu-unconfirmed", "project"),
            ruleId="ecu-unconfirmed",
            severity=Severity.BLOCKER,
            description="ECU type is not confirmed.",
            why="Downstream architecture and hardware selection depend on the ECU type.",
            recommendation=f"Confirm the ECU type (AI suggests {analysis.ecuIdentification.recommended}).",
            options=["Confirm ECU", "Choose different"],
        )
    ]


def _communication_consistency(q: Optional[Questionnaire]) -> list[ValidationIssue]:
    if not q:
        return []
    by_id = {f.id: f for f in q.fields}
    out: list[ValidationIssue] = []
    if by_id.get("comm.can") and by_id["comm.can"].value is True:
        ch = by_id.get("can.channels")
        if not ch or ch.value in (None, "", 0):
            out.append(
                ValidationIssue(
                    id=make_issue_id("can-channels-missing", "questionnaire"),
                    ruleId="can-channels-missing",
                    severity=Severity.MAJOR,
                    description="CAN is used but the channel count is not set.",
                    why="Communication stack sizing needs the number of CAN channels.",
                    recommendation="Enter the number of CAN channels in Clarifications.",
                    options=["Modify", "Defer", "Ignore with justification"],
                )
            )
    return out


def _field(q: Optional[Questionnaire], fid: str):
    if not q:
        return None
    f = next((x for x in q.fields if x.id == fid), None)
    return f.value if f else None


def _communication_load(q: Optional[Questionnaire], analysis: Optional[AnalysisResult]) -> list[ValidationIssue]:
    """Estimate CAN bus load and flag if the network looks saturated."""
    if not q or not _field(q, "comm.can"):
        return []
    baud = _field(q, "can.baud")
    try:
        baud_kbps = int(baud) if baud else 500
    except (TypeError, ValueError):
        baud_kbps = 500
    # proxy message count = communication-classified statements (min 1)
    msg_count = 1
    if analysis:
        msg_count = max(1, sum(1 for s in analysis.statements
                               if s.classification == RequirementClass.COMMUNICATION))
    load = calculators.can_bus_load_percent(msg_count * 4, 8, 10, baud_kbps)
    if load >= 75:
        return [ValidationIssue(
            id=make_issue_id("can-load", "questionnaire"),
            ruleId="can-load",
            severity=Severity.MAJOR,
            description=f"Estimated CAN bus load is high (~{load}%).",
            why="High bus load risks message latency and lost frames.",
            recommendation="Increase baud rate, reduce message frequency, or split networks.",
            options=["Modify", "Defer", "Ignore with justification"],
        )]
    return []


def _memory_feasibility(q: Optional[Questionnaire]) -> list[ValidationIssue]:
    if not q:
        return []
    out: list[ValidationIssue] = []
    for fid, label in (("mem.flash_kb", "Flash"), ("mem.ram_kb", "RAM")):
        val = _field(q, fid)
        if val in (None, "", 0):
            out.append(ValidationIssue(
                id=make_issue_id("mem-budget", fid),
                ruleId="mem-budget",
                severity=Severity.MINOR,
                description=f"{label} budget is not specified.",
                why="Memory feasibility cannot be checked without a budget.",
                recommendation=f"Enter the {label} budget in Clarifications.",
                options=["Modify", "Defer"],
            ))
    return out


def _diagnostic_consistency(q: Optional[Questionnaire], analysis: Optional[AnalysisResult]) -> list[ValidationIssue]:
    if not q or not _field(q, "diag.uds"):
        return []
    has_diag_req = analysis and any(
        s.classification == RequirementClass.DIAGNOSTIC for s in analysis.statements
    )
    if not has_diag_req:
        return [ValidationIssue(
            id=make_issue_id("diag-inconsistent", "questionnaire"),
            ruleId="diag-inconsistent",
            severity=Severity.MINOR,
            description="UDS diagnostics is enabled but no diagnostic requirements were found.",
            why="Enabling a diagnostic stack without requirements risks unused or under-specified features.",
            recommendation="Add diagnostic requirements or disable UDS.",
            options=["Modify", "Defer", "Ignore with justification"],
        )]
    return []


def _safety_assumption(q: Optional[Questionnaire]) -> list[ValidationIssue]:
    if not q:
        return []
    asil = next((f for f in q.fields if f.id == "safety.asil"), None)
    if asil and asil.provenance.value == "assumption":
        return [
            ValidationIssue(
                id=make_issue_id("asil-assumption", "questionnaire"),
                ruleId="asil-assumption",
                severity=Severity.ASSUMPTION,
                description=f"Target ASIL ({asil.value}) is an assumption.",
                why="Safety classification drives many downstream requirements; it must be confirmed.",
                recommendation="Confirm the ASIL with the safety engineer.",
                options=["Accept recommendation", "Modify", "Defer"],
            )
        ]
    return []
