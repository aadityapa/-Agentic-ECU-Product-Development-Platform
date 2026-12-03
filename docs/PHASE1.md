# Phase 1 — Web application foundation

## Goal

Deliver the application **shell**: workspace layout, full menu system, the
complete 21-tab architecture with stage-based gating, and project lifecycle
(create / open / save / close) with status + workflow state. No AI, no KStack,
no engineering logic — those hang off this skeleton in later phases.

## Architecture

Three modular services + a shared contract:

- **frontend/** — React + TypeScript + Vite. UI only. Never imports from
  `integration/` and never holds secrets.
- **backend/** — Python + FastAPI. The only tier that (later) touches
  credentials and the OpenAI API. Owns project state, persisted as local JSON.
- **integration/** — future adapters for KStack, compilers, CANoe. Stubs only
  in Phase 1, kept off the AI path so deterministic engineering stays separable.
- **shared/** — `project.schema.json` is the single source of truth; Pydantic
  models and TypeScript types both mirror it.

## Data model

`Project` carries everything the layout renders: `name`, `status`
(`draft|analyzing|in_progress|validated|error`), `ecuType` (null until known),
an ordered `workflow` of stages (`pending|active|done|blocked`),
`tabAvailability` (derived from workflow), and an append-only `history` log that
seeds traceability.

### Tab gating rule

`dashboard` and `settings` are always visible. Every other tab maps to a
workflow stage and stays hidden until that stage becomes `active` or `done`.
In Phase 1 only `requirements` is unlocked on project creation; the rest render
as gated placeholders. Later phases flip stages on as they complete.

## Files delivered in Phase 1

Backend:
- `app/main.py`, `app/core/config.py`
- `app/models/project.py`
- `app/store/file_store.py`
- `app/services/project_service.py`, `app/services/history_service.py`
- `app/api/projects.py`
- `tests/test_project_service.py`, `tests/test_projects_api.py`

Frontend:
- `src/App.tsx`, `src/main.tsx`, `src/index.css`
- `src/components/TitleBar.tsx`, `WorkflowProgress.tsx`, `NotificationBar.tsx`
- `src/components/MenuBar/{MenuBar,FileMenu,ProjectMenu}.tsx`
- `src/components/Tabs/{tabRegistry.ts,TabHost.tsx}`
- `src/components/EmptyWorkspace.tsx`
- `src/api/projectClient.ts`, `src/state/projectStore.ts`
- `src/components/__tests__/*.test.tsx`

## Definition of done (Phase 1 gate)

1. `backend`: `pytest` green.
2. `frontend`: `npm run build` succeeds and `npm test` green.
3. Manual smoke: launch → Create New Project → workspace renders with
   status `draft`, Requirements tab visible, all later tabs hidden.

Only then does Phase 2 begin.
