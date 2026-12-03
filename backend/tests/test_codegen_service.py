"""Phase 13 — source-code generation + protected-region tests."""
from __future__ import annotations

from pathlib import Path

import pytest

from app.ai.mock_provider import MockProvider
from app.generate import codegen
from app.models.document import ManualRequirementRequest
from app.models.requirement import ApproveRequest
from app.services.analysis_service import AnalysisService
from app.services.architecture_service import ArchitectureService
from app.services.codegen_service import CodegenService
from app.services.document_service import DocumentService
from app.services.project_service import ProjectService
from app.services.questionnaire_service import QuestionnaireService
from app.services.requirement_service import RequirementService
from app.store.analysis_store import AnalysisStore
from app.store.architecture_store import ArchitectureStore
from app.store.document_store import DocumentStore
from app.store.file_store import FileStore
from app.store.questionnaire_store import QuestionnaireStore
from app.store.requirement_store import RequirementStore


def test_merge_preserves_user_region():
    template = "void f(void)\n{\n  /* USER CODE BEGIN f */\n  \n  /* USER CODE END f */\n}\n"
    edited = "void f(void)\n{\n  /* USER CODE BEGIN f */\n  do_real_work();\n  /* USER CODE END f */\n}\n"
    merged, preserved = codegen.merge_user_regions(template, edited)
    assert preserved == 1
    assert "do_real_work();" in merged


@pytest.fixture()
def ready(tmp_path):
    data = tmp_path / "data"
    projects = ProjectService(store=FileStore(data_dir=data))
    docs = DocumentService(doc_store=DocumentStore(data_dir=data))
    astore = AnalysisStore(data_dir=data)
    analysis = AnalysisService(provider=MockProvider(), doc_store=DocumentStore(data_dir=data),
                               analysis_store=astore, project_service=projects)
    rstore = RequirementStore(data_dir=data)
    reqs = RequirementService(req_store=rstore, analysis_store=astore, project_service=projects)
    qstore = QuestionnaireStore(data_dir=data)
    qsvc = QuestionnaireService(q_store=qstore, analysis_store=astore)
    archstore = ArchitectureStore(data_dir=data)
    arch = ArchitectureService(arch_store=archstore, req_store=rstore, q_store=qstore,
                               analysis_store=astore, project_service=projects)
    cg = CodegenService(arch_store=archstore, project_service=projects, data_dir=data, req_store=rstore)

    p = projects.create("Cluster")
    docs.create_manual(p.id, ManualRequirementRequest(text="Cluster shows speed over CAN."))
    analysis.analyze(p.id)
    qsvc.generate(p.id)
    reqs.generate(p.id)
    reqs.approve(p.id, ApproveRequest())
    arch.generate(p.id)
    return p, cg


def test_generate_emits_headers_and_sources(ready):
    p, cg = ready
    result = cg.generate(p.id)
    kinds = {f.kind.value for f in result.files}
    assert "header" in kinds and "source" in kinds and "test" in kinds
    assert result.productionReady is False  # never claimed on generation


def test_generated_source_references_requirements(ready):
    p, cg = ready
    result = cg.generate(p.id)
    src = next(f for f in result.files if f.path.endswith(".c") and "main" not in f.path)
    full = Path(result.codeRoot) / src.path
    assert "Traceability" in full.read_text(encoding="utf-8")


def test_regeneration_preserves_user_code(ready):
    p, cg = ready
    result = cg.generate(p.id)
    # write user code into a runnable region of a .c file
    src = next(f for f in result.files if f.path.endswith(".c") and "main" not in f.path)
    full = Path(result.codeRoot) / src.path
    text = full.read_text(encoding="utf-8")
    marker_open = text.index("USER CODE BEGIN")
    injected = text[: text.index("\n", marker_open) + 1] + "  my_custom_call();\n" + text[text.index("\n", marker_open) + 1 :]
    full.write_text(injected, encoding="utf-8")

    result2 = cg.generate(p.id)
    assert full.read_text(encoding="utf-8").count("my_custom_call();") == 1
    assert result2.preservedFiles >= 1
