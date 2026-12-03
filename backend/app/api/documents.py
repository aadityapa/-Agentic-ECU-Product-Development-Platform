"""Phase 3 document import + extraction endpoints."""
from __future__ import annotations

from pathlib import Path

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel

from app.models.document import Document, ExtractedUnit, ManualRequirementRequest
from app.models.project import Project
from app.services.document_service import DocumentService
from app.services.project_service import ProjectService
from app.store.document_store import DocumentStore

router = APIRouter(prefix="/api", tags=["documents"])


def get_doc_service() -> DocumentService:
    return DocumentService()


class ImportResponse(BaseModel):
    project: Project
    documents: list[Document]
    autoCreated: bool = True


class ManualImportRequest(BaseModel):
    text: str
    name: str | None = None


def _derive_name(text: str) -> str:
    words = (text or "").strip().split()
    name = " ".join(words[:6]).strip()
    return name or "Manual project"


@router.post("/import-manual", response_model=ImportResponse)
def import_manual_and_create_project(
    body: ManualImportRequest,
    svc: DocumentService = Depends(get_doc_service),
):
    """"Create Requirements Manually": the user types requirements first, and a
    draft project is auto-created from them (mirrors the file-import flow)."""
    projects = ProjectService()
    name = (body.name or "").strip() or _derive_name(body.text)
    project = projects.create(name)
    doc = svc.create_manual(project.id, ManualRequirementRequest(text=body.text))
    return ImportResponse(project=projects.get(project.id), documents=[doc], autoCreated=True)


@router.post("/import", response_model=ImportResponse)
async def import_and_create_project(
    files: list[UploadFile] = File(...),
    svc: DocumentService = Depends(get_doc_service),
):
    """Spec opening behavior: importing requirements auto-creates a project
    (draft) without the user naming/saving it first. The name is derived from
    the first file and can be changed later."""
    projects = ProjectService()
    first = files[0].filename if files else "Imported project"
    name = Path(first or "Imported project").stem or "Imported project"
    project = projects.create(name)

    docs: list[Document] = []
    for f in files:
        data = await f.read()
        res = svc.import_file(project.id, f.filename or "upload", data, f.content_type)
        docs.append(res.document)
    return ImportResponse(project=projects.get(project.id), documents=docs, autoCreated=True)


@router.get("/projects/{project_id}/documents", response_model=list[Document])
def list_documents(project_id: str, svc: DocumentService = Depends(get_doc_service)):
    return svc.list(project_id)


@router.post("/projects/{project_id}/documents", response_model=list[Document])
async def upload_documents(
    project_id: str,
    files: list[UploadFile] = File(...),
    svc: DocumentService = Depends(get_doc_service),
):
    results: list[Document] = []
    for f in files:
        data = await f.read()
        res = svc.import_file(project_id, f.filename or "upload", data, f.content_type)
        results.append(res.document)
    return results


@router.post(
    "/projects/{project_id}/requirements/manual", response_model=Document
)
def create_manual(
    project_id: str,
    body: ManualRequirementRequest,
    svc: DocumentService = Depends(get_doc_service),
):
    return svc.create_manual(project_id, body)


@router.get(
    "/projects/{project_id}/documents/{doc_id}/units",
    response_model=list[ExtractedUnit],
)
def get_units(
    project_id: str, doc_id: str, svc: DocumentService = Depends(get_doc_service)
):
    return svc.units(project_id, doc_id)


@router.get("/projects/{project_id}/documents/{doc_id}/original")
def download_original(project_id: str, doc_id: str):
    dstore = DocumentStore()
    doc = dstore.get_document(project_id, doc_id)
    if not doc:
        raise HTTPException(status_code=404, detail="Document not found")
    path = dstore.blob_path(project_id, doc_id, doc.filename)
    if not path.is_file():
        raise HTTPException(status_code=404, detail="Original file missing")
    return FileResponse(path, filename=doc.filename)
