"""Phase 3 models — imported documents and extracted content.

Originals are stored untouched; every extracted unit keeps a precise source
reference (page/sheet/row/paragraph) so traceability survives to the artifact.
"""
from __future__ import annotations

from enum import Enum
from typing import Optional

from pydantic import BaseModel, Field

from app.models.project import utcnow_iso


class DocumentStatus(str, Enum):
    IMPORTED = "imported"
    EXTRACTED = "extracted"
    ERROR = "error"


class DocumentKind(str, Enum):
    FILE = "file"
    MANUAL = "manual"


class SourceRef(BaseModel):
    """Where an extracted unit came from. All optional; set what applies."""
    page: Optional[int] = None
    sheet: Optional[str] = None
    row: Optional[int] = None
    paragraph: Optional[int] = None


class ExtractedUnit(BaseModel):
    id: str
    docId: str
    kind: str  # text | table | paragraph | cell | row
    sourceRef: SourceRef = Field(default_factory=SourceRef)
    content: str


class Document(BaseModel):
    id: str
    projectId: str
    filename: str
    kind: DocumentKind = DocumentKind.FILE
    mimeType: Optional[str] = None
    sizeBytes: int = 0
    sha256: str = ""
    version: int = 1
    importedAt: str = Field(default_factory=utcnow_iso)
    importedBy: Optional[str] = None
    status: DocumentStatus = DocumentStatus.IMPORTED
    unreadableNote: Optional[str] = None
    unitCount: int = 0


class ManualRequirementRequest(BaseModel):
    text: str = Field(min_length=1)
    title: Optional[str] = None
