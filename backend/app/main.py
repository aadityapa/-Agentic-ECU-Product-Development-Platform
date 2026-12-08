"""FastAPI application entry point (Phase 1: foundation).

Mounts the project lifecycle API and configures CORS for the Vite dev server.
No AI, KStack, or credential handling is wired in this phase.
"""
from __future__ import annotations

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app import __version__
from app.api import (
    agent,
    ai,
    analysis,
    arch_gen,
    architecture,
    artifacts,
    audit,
    build,
    build_env,
    codegen,
    controller,
    delivery,
    dev_env,
    hw_env,
    altium,
    hw_spec,
    documents,
    ecu,
    ecu_select,
    workspace,
    export,
    governance,
    ide,
    inputs,
    kstack,
    kstack_sync,
    project_info,
    hw_design,
    baselines,
    releases,
    reprogramming,
    syseng_stages,
    spec_analysis,
    sw_requirements,
    projects,
    questionnaire,
    requirements,
    simulation,
    suggestions,
    chat,
    testing,
    test_env,
    test_spec,
    test_suites,
    toolchain,
    traceability,
    validation,
)
from app.core.config import settings

app = FastAPI(
    title="ECU AI Development Assistant API",
    version=__version__,
    description="Orchestration backend. Phase 1: project foundation.",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# sign-in: every /api call needs a user, a project only its owner (see api/auth.py)
from app.api import auth as auth_api  # noqa: E402

app.add_middleware(auth_api.AuthGuard)
app.include_router(auth_api.router)
app.include_router(projects.router)
app.include_router(documents.router)
app.include_router(ai.router)
app.include_router(analysis.router)
app.include_router(ecu.router)
app.include_router(ecu_select.router)
app.include_router(workspace.router)
app.include_router(arch_gen.router)
app.include_router(inputs.router)
app.include_router(questionnaire.router)
app.include_router(validation.router)
app.include_router(requirements.router)
app.include_router(architecture.router)
app.include_router(controller.router)
app.include_router(artifacts.router)
app.include_router(kstack.router)
app.include_router(kstack_sync.router)
app.include_router(codegen.router)
app.include_router(toolchain.router)
app.include_router(simulation.router)
app.include_router(build.router)
app.include_router(build_env.router)
app.include_router(testing.router)
app.include_router(test_spec.router)
app.include_router(governance.router)
app.include_router(traceability.router)
app.include_router(audit.router)
app.include_router(delivery.router)
app.include_router(export.router)
app.include_router(suggestions.router)
app.include_router(chat.router)
app.include_router(agent.router)
app.include_router(ide.router)
app.include_router(dev_env.router)
app.include_router(hw_env.router)
app.include_router(altium.router)
app.include_router(hw_spec.router)
app.include_router(test_env.router)
app.include_router(project_info.router)
app.include_router(hw_design.router)
app.include_router(baselines.router)
app.include_router(releases.router)
app.include_router(spec_analysis.router)
app.include_router(sw_requirements.router)
app.include_router(test_suites.router)
app.include_router(reprogramming.router)
app.include_router(syseng_stages.router)


def _provider_selfcheck() -> None:
    """Log loudly at startup if the AI provider is missing expected methods
    (e.g. a corrupted/partial provider file). The guided stages still work via
    the built-in fallback, but this makes a bad file obvious the moment the
    backend boots instead of only when a user clicks the affected step."""
    import logging
    from app.ai.ai_service import get_provider

    log = logging.getLogger("ecu.startup")
    try:
        prov = get_provider()
    except Exception as e:  # noqa: BLE001
        log.error("AI provider could not be initialised: %s", e)
        return
    expected = ("analyze", "expand_ecu", "refine_ecu", "recommend_platform")
    missing = [m for m in expected if not hasattr(prov, m)]
    if missing:
        log.error(
            "AI provider '%s' is MISSING methods %s — those stages will use the "
            "built-in engine. If you expected OpenAI, backend/app/ai/openai_provider.py "
            "may be corrupted; restore it and restart.",
            getattr(prov, "name", "?"), missing,
        )
    else:
        log.info("AI provider '%s' ready — all stages available.", getattr(prov, "name", "?"))


_provider_selfcheck()


@app.on_event("startup")
def _watch_inputs() -> None:
    # keeps K-Stack's input files in step with the project folders; not in tests
    import sys

    if "pytest" not in sys.modules:
        from app.services import input_watcher

        input_watcher.start()
        # read the installed S32 Design Studio once, for the AI and the project files
        from app.services import ide_knowledge

        ide_knowledge.start_background_scan()
        # then read its contents into the searchable knowledge base for the chat
        from app.services import knowledge_base

        knowledge_base.start_background_build()
        # every project has its assistant file (AI_ASSISTANT.md) in its folder
        import threading

        def _files() -> None:
            from pathlib import Path

            from app.services import project_file

            for d in Path(settings.data_dir).glob("*/project.json"):
                try:
                    project_file.ensure(d.parent.name)
                except Exception:  # noqa: BLE001
                    pass

        threading.Thread(target=_files, name="assistant-files", daemon=True).start()


@app.get("/api/health", tags=["meta"])
def health() -> dict:
    return {"status": "ok", "version": __version__, "phase": 1}


# ---- production: the built web pages are served by the backend itself --------
# (ECU_STATIC_DIR is set in the server image; on an engineer's PC Vite serves them)
def _serve_web() -> None:
    import os
    from pathlib import Path

    from fastapi.responses import FileResponse
    from fastapi.staticfiles import StaticFiles

    web = os.environ.get("ECU_STATIC_DIR")
    if not web or not (Path(web) / "index.html").is_file():
        return
    root = Path(web).resolve()
    app.mount("/assets", StaticFiles(directory=root / "assets"), name="assets")

    @app.get("/{path:path}", include_in_schema=False)
    def web_page(path: str):
        if path.startswith("api/"):
            from fastapi import HTTPException

            raise HTTPException(status_code=404, detail="Not found")
        f = (root / path).resolve()
        if path and f.is_file() and root in f.parents:
            return FileResponse(f)
        return FileResponse(root / "index.html", headers={"Cache-Control": "no-cache"})


_serve_web()

