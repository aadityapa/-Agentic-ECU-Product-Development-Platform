"""Test specification and test scripts per feature (wizard step "Tests" and the project's Testing tab)."""
from __future__ import annotations

from fastapi import APIRouter, HTTPException
from fastapi.responses import Response
from pydantic import BaseModel, Field

from app.generate import test_spec

router = APIRouter(prefix="/api", tags=["test-spec"])

_MAX = 400          # features per request


class TestSpecRequest(BaseModel):
    """What the wizard knows before the project is created."""
    features: list[dict] = Field(default_factory=list, max_length=_MAX)     # name, document, inputs/outputs [{name, via, info}], states, transitions
    signals: list[dict] = Field(default_factory=list, max_length=4000)      # finalized H/W signals (RequirementSignal)
    pins: list[dict] = Field(default_factory=list, max_length=4000)         # pin mapping (PinSetup)
    networks: list[dict] = Field(default_factory=list, max_length=200)      # network scan (NetworkDoc): message of a signal
    edits: dict[str, dict] = Field(default_factory=dict)                     # the tester's edits of V&V's baseline (project only)


_TYPES = {"xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "zip": "application/zip",
          "py": "text/x-python", "capl": "text/plain"}


def _spec(body: TestSpecRequest) -> dict:
    return test_spec.specification(body.features, body.signals, body.pins, body.networks, body.edits or None)


def _file(spec: dict, kind: str, code: str, name: str) -> Response:
    if kind not in _TYPES:
        raise HTTPException(422, "kind is one of xlsx, zip, py, capl.")
    feat = next((f for f in spec["features"] if f["code"] == code), None) if code else None
    if code and feat is None:
        raise HTTPException(404, f"No feature TS_{code}.")
    stem = "".join(c if c.isalnum() or c in "-_" else "_" for c in (name or "project"))[:60] or "project"
    if kind == "zip":
        data, fname = test_spec.bundle(spec), f"{stem}_tests.zip"
    elif kind == "xlsx":
        data, fname = test_spec.xlsx(spec, [code] if code else None), (f"TS_{code}.xlsx" if code else f"{stem}_test_specification.xlsx")
    else:
        if feat is None:
            raise HTTPException(422, "A script is per feature: give code.")
        s = feat["scripts"][kind]
        data, fname = s["text"].encode("utf-8"), s["file"]
    return Response(data, media_type=_TYPES[kind], headers={"Content-Disposition": f'attachment; filename="{fname}"'})


@router.post("/test-spec")
def build(body: TestSpecRequest):
    """Per feature: its tests (preconditions, actions, expected results, pass criteria, requirement)
    and its Python and CAPL scripts."""
    return _spec(body)


@router.post("/test-spec/download")
def download(body: TestSpecRequest, kind: str = "zip", code: str = "", name: str = ""):
    return _file(_spec(body), kind, code, name)


def _project_request(project_id: str) -> tuple[TestSpecRequest, str]:
    from app.services import app_blocks
    from app.services.ecu_select_service import EcuSelectService
    from app.services.project_service import ProjectService
    from app.store.file_store import ProjectNotFound

    try:
        project = ProjectService().get(project_id)
    except ProjectNotFound:
        raise HTTPException(404, "Unknown project.")
    # V&V works on its System Engineering baseline when it has one (frozen signals, pins and features), else the draft
    from app.services.baseline_service import BaselineService
    bs = BaselineService()
    got = bs.stage_selection(project_id, "vv")
    edits: dict[str, dict] = {}
    if got and got[0] is not None:
        from app.services import test_catalogue
        edits = test_catalogue.edits_for(project_id, got[2])
        sel, _, bid = got
        hw = sel.hardware
        frozen = bs.applications_for(project_id, bid, hw)
        apps = frozen.applications if frozen is not None else []
    else:
        sel = EcuSelectService().get(project_id)
        hw = sel.hardware if sel else None
        apps = app_blocks.view(project_id, hw, ecu_name=sel.ecuName if sel else "").applications
    return TestSpecRequest(features=[a.model_dump() for a in apps],
                           signals=[s.model_dump() for s in (hw.signals if hw else [])],
                           pins=[p.model_dump() for p in (hw.pins if hw else [])], edits=edits), getattr(project, "name", "") or project_id


@router.get("/projects/{project_id}/test-spec")
def project_spec(project_id: str):
    """The same, from what the project keeps (its features, finalized H/W signals and pin mapping)."""
    body, _ = _project_request(project_id)
    return _spec(body)


@router.get("/projects/{project_id}/test-spec/download")
def project_download(project_id: str, kind: str = "zip", code: str = ""):
    body, name = _project_request(project_id)
    return _file(_spec(body), kind, code, name)
