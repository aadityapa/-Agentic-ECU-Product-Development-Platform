"""Deterministic ID helpers used across services.

IDs are human-legible with a stable prefix so traceability links read clearly
(e.g. DOC-3f2a, REQ-SYS-0001). Uniqueness comes from a uuid4 suffix or a
zero-padded counter, depending on the object.
"""
from __future__ import annotations

import uuid


def new_doc_id() -> str:
    return f"DOC-{uuid.uuid4().hex[:8]}"


def new_unit_id() -> str:
    return f"UNIT-{uuid.uuid4().hex[:8]}"


def new_statement_id() -> str:
    return f"STM-{uuid.uuid4().hex[:8]}"


def new_issue_id() -> str:
    return f"ISS-{uuid.uuid4().hex[:8]}"


def new_analysis_id() -> str:
    return f"AN-{uuid.uuid4().hex[:8]}"


def new_job_id() -> str:
    return f"JOB-{uuid.uuid4().hex[:8]}"


REQ_PREFIX = {
    "system": "REQ-SYS",
    "hardware": "REQ-HW",
    "software": "REQ-SW",
}


def req_id(group: str, index: int) -> str:
    prefix = REQ_PREFIX.get(group, "REQ")
    return f"{prefix}-{index:04d}"
