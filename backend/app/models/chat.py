from __future__ import annotations

from typing import Literal, Optional

from pydantic import BaseModel, Field


class ChatSource(BaseModel):
    n: int
    title: str
    path: str
    kind: str = ""
    cited: bool = False


class ChatMessage(BaseModel):
    role: Literal["user", "assistant"]
    text: str
    at: str = ""
    sources: list[ChatSource] = Field(default_factory=list)
    provider: Optional[str] = None
    model: Optional[str] = None
    effort: Optional[str] = None         # reasoning effort the answer was written with
    fileUpdated: bool = False            # this answer changed the project's assistant file


class ChatRequest(BaseModel):
    projectId: Optional[str] = None
    question: str
    # the project area the engineer has open (e.g. "pcb", "kstack", "testenv"): its stage's baseline is used
    area: Optional[str] = None


class ChatReply(BaseModel):
    message: ChatMessage
    passages: int = 0
    usedProject: bool = False
    error: str = ""
    fileUpdated: bool = False
    filePath: str = ""


class ProjectFile(BaseModel):
    path: str = ""
    name: str = "AI_ASSISTANT.md"
    content: str = ""


class ProjectFileUpdate(BaseModel):
    content: str


class KnowledgeStatus(BaseModel):
    ready: bool = False
    running: bool = False
    files: int = 0
    chunks: int = 0
    root: str = ""
    device: str = ""
    builtAt: str = ""
    complete: bool = True
    pdfSkipped: int = 0
    seconds: float = 0
    progressFiles: int = 0
    progressChunks: int = 0
    sizeBytes: int = 0
    kinds: dict[str, int] = Field(default_factory=dict)
    aiProvider: str = ""
    aiModel: Optional[str] = None
    aiEffort: Optional[str] = None
    appChunks: int = 0
    ideFound: bool = False
