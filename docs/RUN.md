# Running Phase 1

## Backend (FastAPI)

```bash
cd backend
python -m venv .venv
# Windows:
.venv\Scripts\activate
# macOS/Linux:
source .venv/bin/activate

pip install -e ".[dev]"

# run the API (http://localhost:8000, docs at /docs)
uvicorn app.main:app --reload --port 8000

# run tests
pytest
```

Expected: `pytest` reports all tests passing (project service + API).

## Frontend (React + Vite)

```bash
cd frontend
npm install

# dev server (http://localhost:5173, proxies /api -> :8000)
npm run dev

# type-check + production build
npm run build

# tests
npm test
```

Expected: `npm run build` succeeds and `npm test` reports all suites passing
(EmptyWorkspace, TitleBar, tabRegistry, TabHost gating, MenuBar, ProjectSetupForm,
Dashboard).

## Test coverage by step

Backend (pytest):
- Foundation: `test_project_service`, `test_projects_api`
- Step A: `test_setup_snapshot`, `test_setup_snapshot_api`
- Step B: `test_document_service`
- Step C: `test_analysis_service`, `test_injection_guard`
- Step D: `test_questionnaire_service`
- Step E: `test_validation_service`, `test_calculators`
- Step F: `test_requirement_service`
- Step G: `test_export_service`

Frontend (vitest): `EmptyWorkspace`, `TitleBar`, `tabRegistry`, `TabHost`,
`MenuBar`, `ProjectSetupForm`, `Dashboard`, `Requirements`, `AnalysisPanel`,
`Clarifications`, `ValidationDrawer`, `RequirementsReview`.

Extra backend deps used in Release 1 (already in pyproject): `python-multipart`
(uploads), `openpyxl` (xlsx read/write), `pypdf`, `python-docx`. `openai` is
optional — install it only when wiring the real provider.

## Manual smoke (Phase 1 definition of done)

1. Start backend, then frontend.
2. Open http://localhost:5173 — blank workspace with the four actions.
3. Click **Create New Project**, enter a name, Create.
4. Title bar shows the name, status **Draft**, ECU type **Not identified**.
5. Tab strip shows **Dashboard, Requirements, Settings** only — all later tabs
   hidden until their phase/stage unlocks.
6. **File** and **Project** menus list every specified item; project-scoped
   items are disabled before a project is open.

Only when both suites are green and the smoke passes does Phase 2 begin.
