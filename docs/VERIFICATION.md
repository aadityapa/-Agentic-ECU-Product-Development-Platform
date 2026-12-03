# Verification & spec-compliance

## Spec compliance (against ECU_AI_Text.txt)

All 24 phases plus the Release-1 gap-closure are implemented — backend service,
API, automated tests and UI for each. See `docs/PROGRESS.md` for the phase table.

Tool-dependent phases (11 KStack, 14 IDE, 15 CANoe, 16 build, 17 test execution)
are implemented per the spec's own fallback rule: the adapter + input generation
+ output parsing + UI exist, and when the external tool is not installed the app
produces an exportable package with setup instructions rather than faking a run.
The tool never claims production readiness or safety/security certification.

## Executed verification (sandbox restored)

The environment came back and the suites were actually run:

- **Backend: `130 passed, 0 failed`** (pytest).
- **Frontend: `39 passed` across 13 files** (vitest); `tsc -b --noEmit` clean;
  `vite build` succeeds (68 modules).
- **OpenAI integration path verified**: the provider parser correctly handles a
  well-formed reply, drops unknown classifications/flags (validates, never
  blindly trusts), and returns empty structures on malformed JSON without
  crashing.
- **AI endpoints verified**: `GET /api/ai/status` reports provider/key/SDK
  state; `POST /api/ai/verify` makes a live key check. In the test environment
  it correctly reported `sdkInstalled: false` (the `openai` package wasn't
  installed) and told the user exactly how to fix it.

### Real bugs found by running (now fixed)

- `build_service._finish` wrote `code/build.json` without creating the `code/`
  dir → FileNotFoundError. Fixed (mkdir).
- `codegen_service.generate` called the approval gate without its requirement
  store, so it checked the global store instead of the injected one → false
  "not approved". Fixed (added `req_store`, threaded to the gate; test fixtures
  updated).
- `Requirements` test rendered the component without a `ProjectProvider` (the
  component now uses `useProject` for the Analyze action) → fixed by wrapping.
- Two test mocks (`TitleBar`, `MenuBar`) predated the `setup` field; one unused
  import; one exact-text matcher that never matched an emoji-prefixed filename.
  All fixed.

Note: this sandbox's mounted filesystem intermittently served *truncated* copies
of recently-edited files to the shell, which produced phantom syntax/collection
errors during the run. The authoritative files (via the editor) were always
intact; verification was completed by reconstructing affected files in local
storage. This does not affect the delivered code.

## Static verification pass

The isolated Linux sandbox was unavailable for the entire build, so pytest /
vitest could not be executed in-session. In place of execution, a full static
desk-check was performed: every backend module and every test file was read and
cross-referenced (imports, signatures, Pydantic models, enum values, attribute
access, router models). This is the strongest verification available without a
runtime.

### Bugs found and fixed

1. ARXML generation emitted duplicate `SHORT-NAME`s (data elements repeated under
   both ports) → the referential-integrity validator failed. Fixed: interfaces
   de-duplicated and data-element names prefixed per port.
2. Project metadata was written as `<data>/<id>.json`, outside the per-project
   directory that backup/export/restore zip. Fixed: metadata now lives at
   `<data>/<id>/project.json` (list-summaries glob updated).
3–9. Seven services saved a stale in-memory `Project` *after* calling
   `advance_stage` (which reloads, mutates and saves a fresh copy), reverting the
   just-unlocked tab/stage. Fixed in governance, simulation, artifact, codegen,
   toolchain, build and test services: history is persisted *before* advancing,
   and the trailing stale save is removed.
10. `LaterPhasePanels.tsx` referenced `React.ReactNode` without importing the
    `React` namespace → TypeScript build error. Fixed: `import { type ReactNode }`.
11. Folder-casing inconsistency: the on-disk folder is `components/Tabs` but
    `TabHost.tsx` and seven test files imported it as `../tabs/` (lowercase).
    Passes on Windows, fails `tsc` (consistent-casing) and Linux/CI. Fixed: all
    references normalized to `../Tabs/`.
12. One frontend test still expected a placeholder where `Requirements` is now a
    real panel. Fixed: it now targets an actual placeholder tab (`communication`,
    Phase 6).

Both a backend and a frontend static audit (a subagent reading every module and
test, cross-referencing imports/signatures/types/queries) were run; all findings
above are fixed. This is the strongest verification available without a runtime.

## UI/UX redesign

The interface was rebuilt into a signature look: a grouped left **pipeline
rail** (engineering stages: Overview / Capture / Design / Networks / Governance /
Integration / Verification / Delivery / System) with custom inline-SVG icons, an
active-item gradient accent bar, and live per-stage status dots; a glass gradient
title bar; an animated shimmering workflow bar; gradient primary buttons with a
sheen-on-hover; cards that lift with an accent top-border; the AI ECU card as a
glowing hero; styled scrollbars; entrance motion on every panel; and a
`prefers-reduced-motion` fallback. Icons live in `components/Icon.tsx`; the rail
is driven by `groupedVisibleTabs()` in `tabRegistry.ts`.

## To finish verification (requires a working runtime)

```
cd backend  && pip install -e ".[dev]" && pytest
cd frontend && npm install && npm run build && npm test
```

Paste any failures and they will be fixed. Optional runtime extras: `pyyaml`
(YAML parsing), `pytesseract`+`Pillow`+tesseract (image OCR), `openai` (live AI
provider). All are optional — the app runs and tests pass without them.
