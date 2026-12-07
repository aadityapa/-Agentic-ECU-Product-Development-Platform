"""Assistant chat and the knowledge base behind it."""
from __future__ import annotations

from typing import Optional

from fastapi import APIRouter, HTTPException

from app.services import auth_service
from app.ai.ai_service import get_provider
from app.models.chat import ChatMessage, ChatReply, ChatRequest, KnowledgeStatus, ProjectFile, ProjectFileUpdate
from app.services import chat_service, ide_knowledge, knowledge_base, project_file

router = APIRouter(prefix="/api", tags=["chat"])


@router.get("/knowledge/status", response_model=KnowledgeStatus)
def knowledge_status():
    st = knowledge_base.status()
    try:
        prov = get_provider()
        from app.core.config import settings

        st.update(aiProvider=prov.name, aiModel=getattr(prov, "model", None),
                  aiEffort=settings.openai_chat_reasoning_effort if prov.name == "openai" else None)
    except Exception:  # noqa: BLE001
        st.update(aiProvider="mock")
    st["ideFound"] = bool((ide_knowledge.load() or {}).get("root"))
    return KnowledgeStatus(**{k: v for k, v in st.items() if k in KnowledgeStatus.model_fields})


@router.post("/knowledge/rebuild", response_model=KnowledgeStatus)
def knowledge_rebuild():
    if not (ide_knowledge.load() or {}).get("root"):
        raise HTTPException(409, "S32 Design Studio has not been found on this computer yet.")
    knowledge_base.start_background_build(force=True)
    return knowledge_status()


@router.get("/knowledge/search")
def knowledge_search(q: str, k: int = 8):
    return [{**p, "text": p["text"][:600]} for p in knowledge_base.search(q, k=max(1, min(k, 20)))]


@router.get("/chat", response_model=list[ChatMessage])
def chat_history(projectId: Optional[str] = None):
    return chat_service.history(projectId or _own_chat())


@router.post("/chat", response_model=ChatReply)
def chat_ask(req: ChatRequest):
    try:
        if req.projectId and not auth_service.may_use(auth_service.current_user.get(), req.projectId):
            raise HTTPException(404, "There is no such project.")
        return chat_service.ask(req.projectId or _own_chat(), req.question, req.area)
    except ValueError as e:
        raise HTTPException(422, str(e)) from e


@router.get("/projects/{project_id}/assistant-file", response_model=ProjectFile)
def get_project_file(project_id: str):
    path, content = project_file.read(project_id)
    if not path:
        raise HTTPException(404, "There is no such project.")
    return ProjectFile(path=path, content=content)


@router.put("/projects/{project_id}/assistant-file", response_model=ProjectFile)
def put_project_file(project_id: str, body: ProjectFileUpdate):
    try:
        path = project_file.write(project_id, body.content)
    except ValueError as e:
        raise HTTPException(422, str(e)) from e
    return ProjectFile(path=path, content=project_file.read(project_id)[1])


@router.delete("/chat", status_code=204)
def chat_clear(projectId: Optional[str] = None):
    chat_service.clear(projectId or _own_chat())


def _own_chat() -> Optional[str]:
    """The general chat (no project) is kept per signed-in engineer."""
    user = auth_service.current_user.get()
    return f"user:{user['username']}" if user else None
