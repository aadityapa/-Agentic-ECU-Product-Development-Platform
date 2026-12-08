// Progress of each area (sub-stage) of a project = coverage and implementation of its work in THIS project
// (engineer, 2026-12-08: "Progress % must be based on the coverage and implementation of this stage …
// if we confirmed all … no open point then it can be 100%"). One measure per area, in one place: pure functions
// over what the server counted (app/services/progress.py) and the workflow, never "ready to continue" flags,
// defaults, the shared board catalogue or merely opening a screen. An area with nothing honest to count has no
// measure (null) and shows no number. The phase tabs, the area cards and My projects all use these functions.

import { AREAS, areaOpen, areasOf, type AreaDef, type AreaStatus, type PhaseDef } from "./phaseRegistry";
import { SYS_STAGES, type StageInfo, type SysStageId } from "./sysStages";

/** What the server counted (app/services/progress.py); every field optional: an older server sends nothing. */
export interface ProgressData {
  setup?: { mode?: "new" | "edit" | "none"; steps?: string[]; domain?: boolean; ecu?: boolean; board?: boolean;
    functions?: number; signals?: number; signalsPlaced?: number; syncedDocs?: number;
    /** questions the set-up's analysis raised, and how many the engineer answered (skipped ones stay open) */
    issues?: number; answered?: number };
  documents?: { total?: number; analysed?: number };
  analysis?: { statements?: number; flagged?: number; clarifications?: number; answered?: number; ecuQuestions?: number };
  issues?: { total?: number; open?: number };
  architecture?: boolean;
  kstack?: { created?: boolean; pushed?: boolean; generated?: boolean };
  ide?: { created?: boolean };
  build?: { status?: string; errors?: number };
  testenv?: { created?: boolean };
  /** Software validation: the latest suite approved for execution and its cases executed (pass, fail or blocked) */
  testSuites?: { suites?: number; suite?: string; status?: string; total?: number; executed?: number };
  /** Hardware Design: each sub-stage's state; empty while no design was generated */
  hwdesign?: Partial<Record<"arch" | "circuit" | "schematic" | "pcb" | "layout" | "bom", "draft" | "approved">>;
  /** System Engineering baselines: how many, the latest's label and state, whether the draft changed since */
  baseline?: { count?: number; latest?: string; status?: "review" | "approved"; draftChanged?: boolean };
  /** System specification analysis per stage: requirements, reviewed (accepted or set aside), done (accepted and
   *  linked, or set aside), linked, open questions */
  swRequirements?: { total?: number; approved?: number; reviewed?: number; draft?: number };
  specAnalysis?: Partial<Record<"swdesign" | "vv" | "hwdesign", { total?: number; reviewed?: number; done?: number; linked?: number; questions?: number; pending?: number }>>;
  /** the System Engineering stages as last worked out (syseng_stages.json): Collect, Analysis, Sync, HW Signals,
   *  System architecture; absent for a project that never opened them */
  stages?: Partial<Record<SysStageId, StageInfo>>;
}

export interface MeasureInput {
  data: ProgressData | null | undefined;
  workflow?: { id: string; state: string }[];
  /** live values of a project being set up (the open set-up steps), over what the server last kept */
  live?: { steps?: string[]; domain?: boolean; ecu?: boolean; stages?: Partial<Record<SysStageId, StageInfo>> } | null;
  /** the project's own ECU type (a project made before the set-up draft existed) */
  ecuType?: string | null;
}

export interface Measure { done: number; total: number; text: string }

function hwMeasure(inp: MeasureInput, stage: keyof NonNullable<ProgressData["hwdesign"]>): Measure {
  const s = inp.data?.hwdesign?.[stage];
  return s === "approved" ? { done: 2, total: 2, text: "Designed and approved" }
    : s ? { done: 1, total: 2, text: "Designed · not approved yet" } : { done: 0, total: 2, text: "Not designed yet" };
}

function specMeasure(inp: MeasureInput, stage: "swdesign" | "vv" | "hwdesign"): Measure {
  const s = inp.data?.specAnalysis?.[stage];
  const total = s?.total ?? 0, done = s?.done ?? 0, q = s?.questions ?? 0;
  if (!total) return { done: 0, total: 1, text: "No requirement read yet" };
  const what = stage === "vv" ? "covered by an approved test case (or not testable)" : stage === "hwdesign" ? "reviewed and allocated to hardware" : "reviewed and allocated to software";
  const pend = stage === "vv" && s?.pending ? ` · ${s.pending} pending test specification` : "";
  return { done: q ? Math.min(done, total - 1) : done, total,
    text: `${done} of ${plural(total, "requirement")} ${what}${pend}${q ? ` · ${plural(q, "question")} open` : ""}` };
}

const stageDone = (inp: MeasureInput, id: string) => (inp.workflow ?? []).some((s) => s.id === id && s.state === "done");
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function setupOf(inp: MeasureInput) {
  const s = inp.data?.setup ?? {};
  const mode = s.mode ?? "none";
  return {
    mode,
    steps: inp.live?.steps ?? s.steps ?? [],
    domain: inp.live?.domain ?? (mode === "edit" ? true : !!s.domain),
    ecu: inp.live?.ecu ?? (mode === "edit" ? true : !!s.ecu || !!inp.ecuType),
    board: !!s.board, functions: s.functions ?? 0, signals: s.signals ?? 0, placed: s.signalsPlaced ?? 0,
    syncedDocs: s.syncedDocs ?? 0, issues: s.issues ?? 0, answered: s.answered ?? 0,
  };
}

/** The measures, per area id. */
export const MEASURES: Record<string, (inp: MeasureInput) => Measure | null> = {
  // Project setup: name, domain, ECU
  setup: (inp) => {
    const s = setupOf(inp);
    const missing = [!s.domain && "domain", !s.ecu && "ECU"].filter(Boolean) as string[];
    const done = 3 - missing.length;
    return { done, total: 3, text: missing.length ? `${done} of 3 set · ${missing.join(" and ")} not set` : "Name, domain and ECU set" };
  },
  // Collect system specifications: imported specification files the analysis has read
  specs: (inp) => {
    const docs = inp.data?.documents ?? {};
    const s = setupOf(inp);
    if ((docs.total ?? 0) > 0) {
      const n = docs.analysed ?? 0, t = docs.total ?? 0;
      return { done: n, total: t, text: `${n} of ${plural(t, "specification file")} analysed` };
    }
    // a project being set up keeps its documents in the set-up until Create project imports them
    if ((s.mode === "edit" || s.steps.includes("reqs")) && s.syncedDocs > 0)
      return { done: s.syncedDocs, total: s.syncedDocs, text: `${plural(s.syncedDocs, "specification file")} analysed in the set-up` };
    return { done: 0, total: 1, text: "No specification imported yet" };
  },
  // Analysis: every point to decide is decided: the specification analysed, AI questions answered, open points
  // (validation issues, else flagged requirements) closed, functions and inputs/outputs confirmed
  analysis: (inp) => {
    const a = inp.data?.analysis ?? {}, iss = inp.data?.issues ?? {}, s = setupOf(inp);
    const analysed = (a.statements ?? 0) > 0 || ((s.mode === "edit" || s.steps.includes("reqs")) && s.syncedDocs > 0);
    const openPoints = (iss.total ?? 0) > 0 ? { t: iss.total ?? 0, d: (iss.total ?? 0) - (iss.open ?? 0) } : { t: a.flagged ?? 0, d: 0 };
    const fns = s.mode === "edit" ? s.functions > 0 : s.steps.includes("fns");
    const io = s.mode === "edit" ? true : s.steps.includes("io");
    const total = 1 + (a.clarifications ?? 0) + openPoints.t + (a.ecuQuestions ?? 0) + s.issues + 2;
    const done = (analysed ? 1 : 0) + (a.answered ?? 0) + openPoints.d + (s.ecu ? a.ecuQuestions ?? 0 : 0) + s.answered + (fns ? 1 : 0) + (io ? 1 : 0);
    const open = total - done;
    return { done, total, text: !analysed && done === 0 ? "Not analysed yet" : open === 0 ? "No open points" : `${done} of ${total} points closed` };
  },
  // Sync: before the stages were worked out (a project that never opened them), the same points as the Analysis
  sync: (inp) => MEASURES.analysis(inp),
  // HW Signals (was System-level configuration): networks confirmed and the signals placed on pins
  sysconfig: (inp) => {
    const s = setupOf(inp);
    if (s.mode === "edit") {
      const t = s.signals || 1, d = s.signals ? s.placed : 1;
      return { done: 1 + d, total: 1 + t, text: s.signals ? `${s.placed} of ${plural(s.signals, "signal")} on pins · networks confirmed` : "Networks and pins confirmed" };
    }
    const done = ["net", "pins"].filter((x) => s.steps.includes(x)).length;
    return { done, total: 2, text: done === 2 ? "Networks and pins confirmed" : done ? `${s.steps.includes("net") ? "Networks" : "Pins"} confirmed` : "Networks and pins not confirmed yet" };
  },
  // System architecture: produced, and its stage done
  sysarch: (inp) => {
    const made = !!inp.data?.architecture, ok = stageDone(inp, "architecture");
    return { done: (made ? 1 : 0) + (ok ? 1 : 0), total: 2, text: ok ? "Architecture produced and accepted" : made ? "Architecture produced, not accepted yet" : "No architecture yet" };
  },
  // Baseline: the latest baseline approved and the draft unchanged since = 100; in review 90; the draft changed
  // since the latest 50; no baseline 0 (the gate itself is the other System Engineering areas at 100 %)
  baseline: (inp) => {
    const b = inp.data?.baseline ?? {};
    if (!b.count) return { done: 0, total: 10, text: "No baseline yet" };
    if (b.draftChanged) return { done: 5, total: 10, text: `Draft changed since ${b.latest}` };
    if (b.status === "review") return { done: 9, total: 10, text: `${b.latest} in review` };
    return { done: 10, total: 10, text: `${b.latest} approved · draft unchanged` };
  },
  // K-Stack: project created, configuration pushed, code generated
  kstack: (inp) => {
    const k = inp.data?.kstack ?? {};
    const parts: [boolean, string][] = [[!!k.created, "created"], [!!k.pushed, "pushed"], [!!k.generated, "generated"]];
    const done = parts.filter(([v]) => v).length;
    return { done, total: 3, text: done === 0 ? "No K-Stack project yet" : `K-Stack project ${parts.filter(([v]) => v).map(([, t]) => t).join(", ")}` };
  },
  // Build: the IDE project made from K-Stack's output, and its last build passed
  build: (inp) => {
    const made = !!inp.data?.ide?.created;
    const b = inp.data?.build ?? {};
    const built = b.status === "passed";
    const buildText = built ? "last build passed" : b.status === "failed" ? `last build failed${b.errors ? `: ${plural(b.errors, "error")}` : ""}` : "not built yet";
    return { done: (made ? 1 : 0) + (built ? 1 : 0), total: 2, text: `${made ? "IDE project created" : "No IDE project yet"} · ${buildText}` };
  },
  // Test environment: the bench project made in VEH-SIM or CANoe
  testenv: (inp) => {
    const ok = !!inp.data?.testenv?.created;
    return { done: ok ? 1 : 0, total: 1, text: ok ? "Test bench created" : "No test bench yet" };
  },
  // Test specification: one per feature (written from the set-up's features)
  testspec: (inp) => {
    const s = setupOf(inp);
    if (s.mode === "edit") return s.functions > 0
      ? { done: 1, total: 1, text: `Specification for each of ${plural(s.functions, "feature")}` }
      : { done: 0, total: 1, text: "No features to specify yet" };
    const ok = s.steps.includes("tests");
    return { done: ok ? 1 : 0, total: 1, text: ok ? "Test specification reviewed" : "Test specification not reviewed yet" };
  },
  // Software validation: test cases of the latest suite approved for execution that have a verdict
  swvalidation: (inp) => {
    const t = inp.data?.testSuites;
    if (!t?.total) return { done: 0, total: 1, text: t?.suites ? "No test suite approved for execution yet" : "No test suite yet" };
    const exec = t.executed ?? 0;
    return { done: exec, total: t.total, text: `${t.suite}: ${exec} of ${plural(t.total, "test case")} executed${t.status === "completed" ? " · completed" : ""}` };
  },
  // Delivery report: the report stage done
  delivery: (inp) => {
    const ok = stageDone(inp, "reports");
    return { done: ok ? 1 : 0, total: 1, text: ok ? "Delivery report generated" : "No delivery report yet" };
  },
  // Hardware Design: generated from the finalized signals = designed (1 of 2), reviewed and approved = 2 of 2
  hwarch: (inp) => hwMeasure(inp, "arch"),
  circuit: (inp) => hwMeasure(inp, "circuit"),
  schematic: (inp) => hwMeasure(inp, "schematic"),
  pcb: (inp) => hwMeasure(inp, "pcb"),
  pcblayout: (inp) => hwMeasure(inp, "layout"),
  bom: (inp) => hwMeasure(inp, "bom"),
  // System specification analysis: every requirement accepted and linked (tests / software design) or set aside,
  // and no question open
  swspec: (inp) => specMeasure(inp, "swdesign"),
  hwspec: (inp) => specMeasure(inp, "hwdesign"),
  // Software requirements: approved of all
  swreq: (inp) => {
    const s = inp.data?.swRequirements ?? {};
    const total = s.total ?? 0, ok = s.approved ?? 0;
    if (!total) return { done: 0, total: 1, text: "No software requirement yet" };
    return { done: ok, total, text: `${ok} of ${plural(total, "software requirement")} approved${s.reviewed ? ` · ${s.reviewed} reviewed` : ""}` };
  },
  vvspec: (inp) => specMeasure(inp, "vv"),
  // no measure (nothing honest to count yet): agent, flashing, flash, automation, summary and every new area
};

/** The area's measure, or null when it has none. The System Engineering stages (Collect, Analysis, Sync, HW Signals,
 *  System architecture) follow their chain (sysStages.ts): live from the open set-up, else as last kept on the server,
 *  else (a project that never opened them) the counts below. */
export function measureArea(area: AreaDef, inp: MeasureInput): Measure | null {
  if (area.kind === "new") return null;
  if ((SYS_STAGES as string[]).includes(area.id)) {
    const st = inp.live?.stages?.[area.id as SysStageId] ?? inp.data?.stages?.[area.id as SysStageId];
    if (st) return { done: st.done, total: st.total, text: st.text };
  }
  return MEASURES[area.id]?.(inp) ?? null;
}

export const percent = (m: Measure): number => (m.total <= 0 ? 0 : Math.round(Math.min(1, m.done / m.total) * 100));

/** Dot of an area: from its % (0 pending, 1-99 in progress, 100 done); unmeasured areas keep their plain state. */
export function measuredStatus(area: AreaDef, m: Measure | null, availability?: Record<string, boolean>): AreaStatus {
  if (area.kind === "new") return "new";
  const open = areaOpen(area, availability);
  if (!m) return open ? "ready" : "locked";
  const p = percent(m);
  return p >= 100 ? "done" : p > 0 ? "active" : open ? "pending" : "locked";
}

/** Phase % = average of its measured areas' % (each area equal weight; areas not open yet count 0); null: none. */
export function phaseMeasure(phase: PhaseDef, inp: MeasureInput): number | null {
  const ps = areasOf(phase.id).map((a) => measureArea(a, inp)).filter((m): m is Measure => !!m).map(percent);
  return ps.length ? Math.round(ps.reduce((a, b) => a + b, 0) / ps.length) : null;
}

/** The areas that have a measure (for the record and the tests). */
export const MEASURED_AREAS = AREAS.filter((a) => a.kind !== "new" && !!MEASURES[a.id]).map((a) => a.id);
