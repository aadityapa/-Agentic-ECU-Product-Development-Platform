# Release 1 — Working Prototype: Architecture, Data Model, API Contracts, UI Wireframe & Implementation Plan

Per the master instruction, Release 1 is scoped to a working prototype and this
plan is presented **before** implementation. Release 1 delivers:

- New / open / save project (foundation — already built)
- Project setup form + snapshot (spec Phase 2)
- Requirement import (Excel, PDF, DOCX, TXT) + manual entry (spec Phase 3)
- OpenAI-backed analysis + ECU identification (spec Phase 4)
- Dynamic questionnaire (spec Phase 5)
- One-by-one ambiguity resolution (spec Phase 6)
- Structured requirement generation (spec Phase 7)
- Excel export (subset of spec Phase 12)

Later spec phases (8–23) belong to Releases 2–6 and are out of scope for now.

---

## 1. Architecture

Three modular services + shared contract (already scaffolded in the foundation):

```
Browser (React)  ──HTTPS──▶  Backend (FastAPI)  ──▶  AI service  ──▶  OpenAI API
   UI only                    owns state + secrets      (server-side)
   no keys                    deterministic validators
                              │
                              └──▶ integration/ (KStack, toolchain, sim — later releases)
```

Key boundaries enforced from Release 1:

- **Frontend never holds secrets** and never calls OpenAI directly. It calls the
  backend only (rule 4).
- **AI reasoning is isolated** in `backend/app/ai/` behind an `AIService`
  interface; **deterministic validation** lives in `backend/app/validation/`.
  They never import each other (rule 5).
- **Uploaded documents are untrusted**: parsed in a sandboxed extractor, wrapped
  in an injection-resistant envelope before ever reaching a prompt, and can
  never trigger tools/commands (rule 10).
- **Traceability** is first-class: every extracted statement, requirement, and
  artifact carries source references and IDs (rule 7).

### Backend module layout added in Release 1

```
backend/app/
  models/           project.py (exists) + document.py, requirement.py,
                    analysis.py, questionnaire.py, issue.py
  store/            file_store.py (exists) + document_store.py, blob_store.py
  services/         project_service.py (exists) + document_service.py,
                    analysis_service.py, questionnaire_service.py,
                    validation_service.py, requirement_service.py, export_service.py
  ai/               ai_service.py (interface), openai_provider.py,
                    prompt_templates.py, injection_guard.py, schemas.py
  extract/          extractor.py (dispatch), xlsx_extract.py, pdf_extract.py,
                    docx_extract.py, txt_extract.py
  validation/       rules.py (deterministic checks), calculators.py
  core/             config.py (exists) + security.py, ids.py
  api/              projects.py (exists) + documents.py, analysis.py,
                    questionnaire.py, validation.py, requirements.py, export.py
```

---

## 2. Data model (persisted as JSON per project; DB-swap-ready)

```
Project (exists)
 ├─ id, name, status, ecuType, createdAt, updatedAt
 ├─ setup: ProjectSetup            # NEW — Phase 2 form
 ├─ workflow[], tabAvailability{}, history[]
 └─ snapshot: ProjectSnapshot      # NEW — derived, Phase 2

ProjectSetup
 ├─ customer, vehiclePlatform, ecuName, ecuType
 ├─ description, vehicleSegment
 ├─ developmentStandard (autosar_classic|autosar_adaptive|non_autosar)
 ├─ targetOS, microcontroller, compiler, ide
 ├─ kstackLocation, outputDir, sourceDir
 ├─ simulationTool, vcsRepo, confidentiality
 └─ (all optional except project name)

Document                              # NEW — Phase 3
 ├─ id (docId), projectId, filename, mimeType, sizeBytes
 ├─ sha256 (dup detection), version, importedAt, importedBy
 ├─ status (imported|extracted|error), unreadableNote?
 └─ blobRef (path to untouched original)

ExtractedUnit                         # NEW — Phase 3/4
 ├─ id, docId, kind (text|table|paragraph|cell)
 ├─ sourceRef { page?, sheet?, row?, paragraph? }
 └─ content

AnalysisResult                        # NEW — Phase 4
 ├─ id, projectId, createdAt, model, promptVersion
 ├─ ecuIdentification { recommended, confidence, evidence[], alternatives[], questions[] }
 ├─ statements[]  { id, text, sourceRefs[], classification, flags[] }
 └─ flags: duplicate|conflict|incomplete|unverifiable|ambiguous|missing_units

Questionnaire                         # NEW — Phase 5
 └─ fields[] { id, section, label, type, value, provenance, confidence, source?, options?, showIf? }
      provenance: source_derived|ai_recommendation|user_entered|default|assumption

ValidationIssue                       # NEW — Phase 6
 ├─ id, severity (blocker|critical|major|minor|info|assumption)
 ├─ description, why, affectedRequirementIds[], sourceRefs[]
 ├─ recommendation, options[]
 └─ resolution { action, justification?, at, by }

Requirement                           # NEW — Phase 7
 ├─ id, title, statement, type, priority, rationale
 ├─ source[], assumptions[], safetyClass, securityRelevance
 ├─ verificationMethod, acceptanceCriteria
 ├─ parentId?, childIds[], relatedArchId?
 ├─ changeHistory[], approvalStatus
 └─ (atomic, measurable, testable, unambiguous, traceable)
```

Every AI-touched object stores `provenance`/`confidence`/`evidence` so the UI can
always show where a value came from (rules 8 & 9).

---

## 3. API contracts (REST, all under /api)

Existing (foundation): `/api/projects` CRUD + open/save/close/advance.

New for Release 1:

```
# Phase 2 — setup + snapshot
PUT   /api/projects/{id}/setup            body: ProjectSetup            -> Project
GET   /api/projects/{id}/snapshot                                       -> ProjectSnapshot

# Phase 3 — documents
POST  /api/projects/{id}/documents        multipart file(s)            -> Document[]
GET   /api/projects/{id}/documents                                     -> Document[]
GET   /api/documents/{docId}                                           -> Document
GET   /api/documents/{docId}/original     (download untouched blob)
POST  /api/projects/{id}/requirements/manual  body: { text }          -> Document(kind=manual)

# Phase 4 — analysis (async job)
POST  /api/projects/{id}/analyze                                       -> { jobId }
GET   /api/projects/{id}/analysis                                      -> AnalysisResult
GET   /api/jobs/{jobId}                    (poll status/progress)

# Phase 5 — questionnaire
GET   /api/projects/{id}/questionnaire                                 -> Questionnaire
PUT   /api/projects/{id}/questionnaire     body: field updates         -> Questionnaire

# Phase 6 — validation
POST  /api/projects/{id}/validate                                     -> ValidationIssue[]
GET   /api/projects/{id}/issues            (next unresolved first)     -> ValidationIssue[]
POST  /api/projects/{id}/issues/{issueId}/resolve  body: resolution   -> ValidationIssue

# Phase 7 — structured requirements
POST  /api/projects/{id}/requirements/generate                        -> Requirement[]
GET   /api/projects/{id}/requirements                                 -> Requirement[]
PATCH /api/projects/{id}/requirements/{rid}                           -> Requirement

# Phase 12 (subset) — export
POST  /api/projects/{id}/export/xlsx       -> file (requirement workbook)
```

No endpoint ever accepts or returns a secret. Analysis runs server-side; the
browser only sees sanitized results.

---

## 4. UI wireframe (top-class UX)

The foundation frame stays: **Title bar → Menu bar → Notification/validation
bar → Workflow progress → Tab body.** Release 1 fills these tabs:

- **Dashboard** — project snapshot cards (imported files, analysis status,
  identified ECU + confidence, requirement count, open questions, validation,
  latest activity) with a clear "next action" call-to-action.
- **Requirements** — split view: left = imported documents + manual editor with
  a drag-and-drop upload zone; right = extraction preview with source refs.
  Untrusted-content and unreadable-file banners surface here.
- **Clarifications** — the dynamic questionnaire: sectioned, conditional fields,
  each value tagged with a provenance chip (Source / AI / User / Default /
  Assumption) and a confidence meter; "Request AI recommendation", "Mark
  unknown", "Defer", "Accept assumption" affordances.
- **Architecture/Hardware/Software (read-only stubs in R1)** plus a dedicated
  **Validation drawer** implementing the one-issue-at-a-time flow (severity
  badge, why-it's-a-problem, recommendation, options, justification-gated
  ignore).
- **ECU identification panel** — recommended type, confidence gauge, evidence
  list, alternatives, and confirmation questions; refuses to auto-select on low
  confidence.

Design language: dark engineering console, blue/cyan accents, provenance and
confidence made visible everywhere an AI value appears, decision gates rendered
as explicit approve/hold controls.

---

## 5. Implementation plan (build order & gates)

Each step: propose file changes → implement → add tests → build green → then next.

| Step | Spec phase | Deliverable | Gate |
|------|-----------|-------------|------|
| A | 2 | Project setup form + snapshot (models, API, UI) | tests green |
| B | 3 | Import pipeline (untouched save, docId, extract, dedupe) + manual editor | tests green |
| C | 4 | AI analysis service (isolated) + injection guard + ECU ID + classification | tests green |
| D | 5 | Dynamic questionnaire with provenance/confidence | tests green |
| E | 6 | One-by-one validation + deterministic rules | tests green |
| F | 7 | Structured requirement generation + quality fields | tests green |
| G | 12* | Excel requirement-workbook export | tests green |

`*` Excel export only; full artifact set is Release 2+.

### Decision gates requiring user approval (rule 6)
- Confirm ECU type when AI confidence is not high (Step C).
- Accept/adjust each validation issue resolution (Step E).
- (Release 2) Approve requirements before architecture/code generation.

### AI vs deterministic split (rule 5)
- **AI (`app/ai/`)**: understand informal text, extract, classify, detect
  ambiguity, propose ECU type, draft requirements, generate questions.
- **Deterministic (`app/validation/`)**: schema checks, dependency checks,
  load/memory/timing calculations, dedupe hashing, ID assignment, export.
- AI output is validated before use; never trusted merely because it was produced.

### Secrets & security (rules 4, 10)
- `OPENAI_API_KEY` read from env on the backend only; `.env` git-ignored.
- Extractor strips active content; document text enters prompts inside a
  fenced, labeled "untrusted data" envelope; model is instructed to treat it as
  data, never instructions; tool/command triggering from documents is impossible
  by construction (no tool exposure to document content).

### Testing (rule 11)
Backend: pytest for each service + injection-guard unit tests + API tests with a
mocked AI provider (deterministic, no network). Frontend: Vitest/RTL for each new
tab and the questionnaire/validation flows.
```
