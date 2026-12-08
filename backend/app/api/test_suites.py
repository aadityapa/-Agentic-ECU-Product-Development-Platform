"""Software validation (V&V): approved test cases per baseline (test catalogue) and test suites run on a released
software, with verdicts, evidence and attachments. Access as for every project route (AuthGuard)."""
from __future__ import annotations

from fastapi import APIRouter, File, HTTPException, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from app.services import auth_service as auth
from app.services import test_catalogue as cat
from app.services.test_suites import MAX_ATTACHMENT, MAX_EVIDENCE, SuiteConflict, SuiteError, TestSuiteService
from app.store.file_store import ProjectNotFound, store

router = APIRouter(prefix="/api/projects", tags=["software-validation"])


def _exists(project_id: str) -> None:
    try:
        store.load(project_id)
    except (ProjectNotFound, ValueError):
        raise HTTPException(status_code=404, detail="Project not found") from None


def _who() -> str:
    u = auth.current_user.get()
    return (u or {}).get("name") or (u or {}).get("username") or "local"


def _run(project_id: str, fn, *args, **kwargs):
    _exists(project_id)
    try:
        return fn(*args, **kwargs)
    except SuiteConflict as e:
        raise HTTPException(status_code=409, detail=str(e)) from e
    except (SuiteError, cat.CatalogueError) as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    except PermissionError as e:
        raise HTTPException(status_code=403, detail=str(e)) from e


def _svc() -> TestSuiteService:
    return TestSuiteService()


# ---------------------------------------------------------------------------------------------- test catalogue

class TestIdsBody(BaseModel):
    baselineId: str = Field(default="", max_length=40)
    testIds: list[str] | None = Field(default=None, max_length=5000)    # None: every test case in the right state
    comment: str = Field(default="", max_length=1000)


class ApproveTestsBody(TestIdsBody):
    password: str = Field(default="", max_length=200)
    name: str = Field(default="", max_length=80)        # sign-in off: the approver's name


def _uid() -> str:
    u = auth.current_user.get()
    return (u or {}).get("username") or _who()


@router.get("/{project_id}/test-catalogue")
def catalogue(project_id: str, baseline: str = ""):
    """Every test case of the baseline (default: V&V's baseline) with its state."""
    return _run(project_id, cat.view, project_id, baseline)


@router.post("/{project_id}/test-catalogue/review")
def review_tests(project_id: str, body: TestIdsBody):
    return _run(project_id, cat.review, project_id, body.baselineId, body.testIds, body.comment, _who(), _uid())


@router.post("/{project_id}/test-catalogue/send-back")
def send_back_tests(project_id: str, body: TestIdsBody):
    return _run(project_id, cat.send_back, project_id, body.baselineId, body.testIds or [], body.comment, _who())


@router.post("/{project_id}/test-catalogue/approve")
def approve_tests(project_id: str, body: ApproveTestsBody):
    return _run(project_id, cat.approve, project_id, body.baselineId, body.testIds, auth.current_user.get(), body.password, body.name)


# ---------------------------------------------------------------------------------------------- test suites

class CreateBody(BaseModel):
    name: str = Field(default="", max_length=120)
    baselineId: str = Field(default="", max_length=40)
    releaseId: str = Field(default="", max_length=40)


class ApproveBody(BaseModel):
    password: str = Field(default="", max_length=200)
    name: str = Field(default="", max_length=80)        # sign-in off: the approver's name
    comment: str = Field(default="", max_length=1000)


class CaseBody(BaseModel):
    verdict: str | None = None
    evidence: str | None = Field(default=None, max_length=MAX_EVIDENCE)


@router.get("/{project_id}/test-suites")
def list_suites(project_id: str):
    """The suites (newest first) and what a new one can be made from: approved baselines and the releases."""
    return _run(project_id, _svc().view, project_id)


@router.post("/{project_id}/test-suites")
def create_suite(project_id: str, body: CreateBody):
    return _run(project_id, _svc().create, project_id, body.baselineId, body.releaseId, body.name, _who())


@router.get("/{project_id}/test-suites/{suite_id}")
def get_suite(project_id: str, suite_id: str):
    return _run(project_id, _svc().get, project_id, suite_id)


@router.delete("/{project_id}/test-suites/{suite_id}")
def delete_suite(project_id: str, suite_id: str):
    return _run(project_id, _svc().delete, project_id, suite_id)


@router.post("/{project_id}/test-suites/{suite_id}/approve")
def approve_suite(project_id: str, suite_id: str, body: ApproveBody):
    return _run(project_id, _svc().approve, project_id, suite_id, auth.current_user.get(), body.password, body.name, body.comment)


@router.post("/{project_id}/test-suites/{suite_id}/complete")
def complete_suite(project_id: str, suite_id: str):
    return _run(project_id, _svc().complete, project_id, suite_id, _who())


@router.post("/{project_id}/test-suites/{suite_id}/reopen")
def reopen_suite(project_id: str, suite_id: str):
    return _run(project_id, _svc().reopen, project_id, suite_id, _who())


@router.put("/{project_id}/test-suites/{suite_id}/cases/{test_id}")
def record_case(project_id: str, suite_id: str, test_id: str, body: CaseBody):
    return _run(project_id, _svc().record, project_id, suite_id, test_id, body.verdict, body.evidence, _who())


@router.post("/{project_id}/test-suites/{suite_id}/cases/{test_id}/attachments")
async def add_attachments(project_id: str, suite_id: str, test_id: str, files: list[UploadFile] = File(...)):
    _exists(project_id)
    read = []
    for f in files:
        data = await f.read()
        if len(data) > MAX_ATTACHMENT:
            raise HTTPException(status_code=413, detail=f"{f.filename} is larger than 25 MB.")
        read.append((f.filename or "attachment", data))
    out = None
    for name, data in read:
        out = _run(project_id, _svc().attach, project_id, suite_id, test_id, name, data, _who())
    return out


@router.get("/{project_id}/test-suites/{suite_id}/cases/{test_id}/attachments/{name}")
def get_attachment(project_id: str, suite_id: str, test_id: str, name: str):
    p = _run(project_id, _svc().attachment_path, project_id, suite_id, test_id, name)
    return FileResponse(p, filename=p.name)


@router.delete("/{project_id}/test-suites/{suite_id}/cases/{test_id}/attachments/{name}")
def delete_attachment(project_id: str, suite_id: str, test_id: str, name: str):
    return _run(project_id, _svc().remove_attachment, project_id, suite_id, test_id, name, _who())


class EditTestBody(BaseModel):
    baselineId: str = Field(default="", max_length=40)
    title: str | None = Field(default=None, max_length=300)
    pre: list[str] | None = Field(default=None, max_length=100)
    steps: list[str] | None = Field(default=None, max_length=100)
    expected: list[str] | None = Field(default=None, max_length=100)
    pass_: list[str] | None = Field(default=None, max_length=100, alias="pass")

    model_config = {"populate_by_name": True}


@router.put("/{project_id}/test-catalogue/tests/{test_id}")
def edit_test(project_id: str, test_id: str, body: EditTestBody):
    """The tester's version of a test case, kept per baseline (it moves with the test on a sync)."""
    fields = {"title": body.title, "pre": body.pre, "steps": body.steps, "expected": body.expected, "pass": body.pass_}
    return _run(project_id, cat.edit, project_id, body.baselineId, test_id, fields, _who())


@router.delete("/{project_id}/test-catalogue/tests/{test_id}/edit")
def revert_test(project_id: str, test_id: str, baseline: str = ""):
    """Back to the generated test case."""
    return _run(project_id, cat.revert, project_id, baseline, test_id)


@router.post("/{project_id}/test-catalogue/tests/{test_id}/keep-edit")
def keep_test_edit(project_id: str, test_id: str, baseline: str = ""):
    """The generated test changed under the edit: keep the edit."""
    return _run(project_id, cat.keep_edit, project_id, baseline, test_id, _who())
