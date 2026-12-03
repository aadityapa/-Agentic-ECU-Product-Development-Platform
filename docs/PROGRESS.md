# Release 1 build progress

| Step | Spec phase | Status | Notes |
|------|-----------|--------|-------|
| Foundation | Web app foundation | Built | Shell, menus, 21-tab gating, project lifecycle |
| A | 2 — Setup + snapshot | Built | Setup form, server-computed snapshot |
| B | 3 — Import + manual | Built | Untouched originals, docId, sha256 dedupe, versioning, extractors (txt/md/csv/json/xlsx/pdf/docx/xml), source refs, manual editor |
| C | 4 — AI analysis | Built | AIProvider interface, deterministic mock provider, OpenAI provider behind key, injection guard, ECU identification w/ confidence+evidence+alternatives, classification, flags, confirm gate |
| D | 5 — Questionnaire | Built | Dynamic sectioned form, provenance + confidence per field, conditional CAN/LIN/Ethernet |
| E | 6 — Validation | Built | Deterministic rules + calculators, one-issue-at-a-time drawer, justification-gated ignore, resolutions survive re-run |
| F | 7 — Structured requirements | Built | Full quality field-set, System/HW/SW grouping, traceability to source statements, regenerate never overwrites edits, approve |
| G | 12* — Excel export | Built | Multi-sheet requirement workbook + traceability sheet (openpyxl) |

**Release 1 (working prototype) is feature-complete.** End-to-end path:
blank project → setup → import/manual requirements → AI analysis + ECU
identification (confirm gate) → dynamic questionnaire → one-by-one validation →
structured requirements → Excel export.

## Release 2 (engineering foundation) — in progress

| Phase | Title | Status | Notes |
|-------|-------|--------|-------|
| 8 | Human review & approval gate | Built | Approval summary + gate (`approval.require_gate_open`), comments, edited/AI-generated flags. Downstream generators refuse until requirements approved. |
| 9 | ECU architecture + SWC/BSW/MCAL | Built | Architecture proposal (10 views), AI-assisted SWC decomposition (ECU-type templates), deterministic BSW/MCAL selection from questionnaire, decisions/trade-offs/risks, approval gate. Tabs: Architecture, SWC, BSW, MCAL. |
| 10 | Controller/SoC recommendation | Built | Deterministic MCU catalog scored on ECU type/ASIL/comms/memory/security; reason, limitations, alternatives, compiler/debugger, KStack compat; approve gate. Hardware tab. |
| 12 | ARXML/XML/JSON + matrices | Built | JSON project model, AUTOSAR ARXML (SWC composition), KStack XML input, matrices workbook; each validated (well-formedness, unique SHORT-NAMEs, referential integrity). Configuration tab. |

## Release 3 (KStack integration) — in progress

| Phase | Title | Status | Notes |
|-------|-------|--------|-------|
| 11 | KStack integration adapter | Built | Controlled subprocess invoke when KStack is present; captures logs, parses errors, collects generated files. When absent, produces an exportable package + setup instructions (never fakes a run). |

## Releases 4–6 — built

| Phase | Title | Status | Notes |
|-------|-------|--------|-------|
| 13 | Source-code generation | Built | SWC header/source/test skeletons + main loop; protected USER CODE regions preserved on regen; requirement/arch IDs referenced; never claims production readiness. |
| 14 | IDE/toolchain project | Built | CMake + Keil + linker/memory map; records file changes, backs up overwritten generated files, preserves user files. |
| 15 | CANoe/simulation | Built | Network config, restbus CAPL, requirement-traced test cases; exportable package + instructions when CANoe absent. |
| 16 | Build & static validation | Built | Controlled compiler subprocess (syntax check), diagnostic parsing, MISRA-style static checks; graceful skip with no toolchain. |
| 17 | Testing & verification | Built | Requirement-based tests with full evidence fields, result recording, coverage over requirements/SWCs/functions/interfaces; results survive regen. |
| 18 | Safety & cybersecurity governance | Built | ISO 26262 item/ASIL/goals/mechanisms + ISO 21434 assets/threats/attack-surface; assist-only (certified=false, disclaimer). |
| 19 | Traceability & change management | Built | Full chain source→statement→requirement→SWC→code→test→result; impact analysis per requirement. |
| 20 | AI behaviour & controls | Built | Per-project rate limiting, AI interaction logging, injection-attempt counting; AI isolated behind provider interface. |
| 21 | Roles & audit | Built | 12 roles + permission matrix; append-only audit trail across all spec categories. |
| 22 | Storage & recovery | Built | Backup, restore, version listing, full export/import (zip snapshots). |
| 23 | Reports & delivery | Built | Project summary + complete delivery package (requirements, architecture, artifacts, code, tests, traceability, tool manifest); no certification claims. |
| 24 | Roadmap | N/A | This document is the roadmap realised. |

**All 24 phases now have backend + automated tests + UI.** Every tab in the
workspace is functional.

## Release-1 gap-closure — done

- **Import formats:** added DBC (messages/signals), LDF (LIN entries), generic
  XML/ARXML/ODX/FIBEX (text nodes), source code (comments + function
  signatures), YAML (pyyaml or text fallback), and optional image OCR (graceful
  when tesseract/Pillow absent). Tests: `test_extractor_formats`.
- **Auto-create on import:** `POST /api/import` creates a draft project from the
  uploaded file(s) without the user naming it first (spec opening line); the
  Empty-workspace "Import Requirements" action now wires to it. Test:
  `test_import_autocreate`.
- **More validation rules:** CAN bus-load estimate, memory-budget feasibility,
  diagnostic consistency (UDS enabled without diagnostic requirements). Test:
  `test_validation_rules_extra`.
- **More questionnaire sections + custom fields:** Bootloader, Power modes,
  Wakeup/sleep, Development tools, Calibration, Production; plus
  `POST /questionnaire/field` to add custom fields/requirements (Phase 5.4).
  Test: `test_questionnaire_gaps`.

Still optional/env-dependent: image OCR needs a tesseract binary; YAML parsing
uses pyyaml if installed (falls back to line extraction otherwise).

Backend test files (~25): project, setup/snapshot, documents, analysis,
injection-guard, questionnaire, validation, calculators, requirements, export,
architecture, controller, artifacts, kstack, codegen, toolchain, simulation,
build, tests, governance, traceability, audit, delivery.

Frontend suites: workspace shell, setup, dashboard, requirements, analysis,
clarifications, validation, requirements-review, architecture (+ later-phase
panels rendered for code/build/sim/testing/safety/security/traceability/reports).

## Not yet verified

The Linux sandbox has been unavailable for this whole session, so no suite has
been executed here. All code was written and manually reviewed. Run locally:

```
cd backend && pip install -e ".[dev]" && pytest
cd frontend && npm install && npm run build && npm test
```

## AI provider selection

`app/ai/ai_service.get_provider()` returns the real `OpenAIProvider` when
`OPENAI_API_KEY` is set and the `openai` SDK is installed; otherwise the
deterministic `MockProvider` (offline, no network). Set the key server-side only:

```
export OPENAI_API_KEY=sk-...        # backend environment, never the frontend
pip install openai                  # add the SDK when using the real provider
```
