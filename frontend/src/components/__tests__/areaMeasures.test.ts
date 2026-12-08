import { describe, it, expect } from "vitest";
import { AREAS, PHASES } from "../Tabs/phaseRegistry";
import { MEASURED_AREAS, measureArea, measuredStatus, percent, phaseMeasure, type MeasureInput, type ProgressData } from "../Tabs/areaMeasures";

// Progress = coverage and implementation of each area in THIS project (engineer, 2026-12-08). A project with only
// Project setup done showed System Engineering, Software Design and V&V at 50 % before.

const area = (id: string) => AREAS.find((a) => a.id === id)!;
const phase = (id: string) => PHASES.find((p) => p.id === id)!;
const wf = (done: string[] = []) => ["requirements", "clarifications", "architecture", "build", "simulation", "reports"]
  .map((id, i) => ({ id, state: done.includes(id) ? "done" : i === 0 ? "active" : "pending" }));
const pctOf = (id: string, inp: MeasureInput) => { const m = measureArea(area(id), inp); return m ? percent(m) : null; };

// a brand-new project: name from New project, domain from the pop-up, ECU picked in Project setup; nothing else
const fresh: MeasureInput = { data: { setup: { mode: "new", steps: [], domain: true, ecu: true } }, workflow: wf() };
// a set-up project (saved hardware), nothing run after it
const setUp = (extra: ProgressData = {}): MeasureInput => ({
  data: { setup: { mode: "edit", ecu: true, domain: true, board: true, functions: 4, signals: 10, signalsPlaced: 10 }, ...extra },
  workflow: wf(),
});

describe("a brand-new project", () => {
  it("Project Configuration 100 %, System Engineering, Software Design and V&V 0 %, no area in progress", () => {
    expect(phaseMeasure(phase("config"), fresh)).toBe(100);
    expect(phaseMeasure(phase("syseng"), fresh)).toBe(0);
    expect(phaseMeasure(phase("swdesign"), fresh)).toBe(0);
    expect(phaseMeasure(phase("vv"), fresh)).toBe(0);
    expect(phaseMeasure(phase("hwdesign"), fresh)).toBe(0);
    expect(phaseMeasure(phase("status"), fresh)).toBeNull();
    const st = AREAS.map((a) => measuredStatus(a, measureArea(a, fresh), { requirements: true }));
    expect(st).not.toContain("active");
    expect(AREAS.filter((_a, i) => st[i] === "done").map((a) => a.id)).toEqual(["setup"]);
    expect(measureArea(area("specs"), fresh)?.text).toBe("No specification imported yet");
  });

  it("an older server without counts still shows 0 %, not a made-up number", () => {
    expect(phaseMeasure(phase("syseng"), { data: undefined, workflow: wf() })).toBe(0);
  });
});

describe("the measures", () => {
  it("Project setup: name, domain, ECU", () => {
    expect(pctOf("setup", { data: { setup: { mode: "new", domain: true } } })).toBe(67);
    expect(measureArea(area("setup"), { data: { setup: { mode: "new", domain: true } } })!.text).toBe("2 of 3 set · ECU not set");
    // the open set-up's live values win over what the server last kept
    expect(pctOf("setup", { data: { setup: { mode: "new" } }, live: { domain: true, ecu: true } })).toBe(100);
  });

  it("Collect system specifications: files analysed out of files imported", () => {
    expect(pctOf("specs", setUp({ documents: { total: 4, analysed: 0 } }))).toBe(0);
    expect(pctOf("specs", setUp({ documents: { total: 4, analysed: 1 } }))).toBe(25);
    expect(pctOf("specs", setUp({ documents: { total: 4, analysed: 4 } }))).toBe(100);
    // in the set-up the documents are analysed before Create project imports them
    expect(pctOf("specs", { data: { setup: { mode: "new", steps: ["reqs"], syncedDocs: 3 } } })).toBe(100);
    expect(pctOf("specs", { data: { setup: { mode: "new", steps: ["reqs"], syncedDocs: 0 } } })).toBe(0);
  });

  it("Analysis: 100 % only when nothing is open", () => {
    const open = setUp({ analysis: { statements: 20, flagged: 0, clarifications: 4, answered: 1 }, issues: { total: 6, open: 4 } });
    const m = measureArea(area("analysis"), open)!;
    expect(m).toMatchObject({ done: 1 + 1 + 2 + 2, total: 1 + 4 + 6 + 2 });
    expect(m.text).toBe("6 of 13 points closed");
    const closed = setUp({ analysis: { statements: 20, clarifications: 4, answered: 4 }, issues: { total: 6, open: 0 } });
    expect(pctOf("analysis", closed)).toBe(100);
    expect(measureArea(area("analysis"), closed)!.text).toBe("No open points");
    // the set-up's own questions: skipped ones stay open; documents analysed in the set-up count as read
    const vcu = setUp(); Object.assign(vcu.data!.setup!, { syncedDocs: 1, issues: 2, answered: 1 });
    expect(measureArea(area("analysis"), vcu)).toMatchObject({ done: 4, total: 5, text: "4 of 5 points closed" });
    expect(measureArea(area("specs"), vcu)!.text).toBe("1 specification file analysed in the set-up");
    // flagged requirements are open points while the validation has not run
    expect(pctOf("analysis", setUp({ analysis: { statements: 20, flagged: 5 } }))).toBeLessThan(100);
    // without a specification the analysis cannot be complete
    expect(pctOf("analysis", setUp())).toBeLessThan(100);
    // in the set-up: one step at a time
    const steps = (s: string[]) => pctOf("analysis", { data: { setup: { mode: "new", steps: s, syncedDocs: 2 } } })!;
    expect(steps([])).toBe(0);
    expect(steps(["fns"])).toBeGreaterThan(0);
    expect(steps(["reqs", "fns", "io"])).toBe(100);
  });

  it("System-level configuration: networks and signals on pins", () => {
    expect(pctOf("sysconfig", setUp())).toBe(100);
    const half = setUp(); half.data!.setup!.signalsPlaced = 4;
    expect(measureArea(area("sysconfig"), half)!.text).toBe("4 of 10 signals on pins · networks confirmed");
    expect(pctOf("sysconfig", half)).toBe(45);
    expect(pctOf("sysconfig", { data: { setup: { mode: "new", steps: ["net"] } } })).toBe(50);
  });

  it("System architecture, K-Stack, build (IDE project and build), test bench, test specification, delivery", () => {
    expect(pctOf("sysarch", setUp())).toBe(0);
    expect(pctOf("sysarch", setUp({ architecture: true }))).toBe(50);
    expect(pctOf("sysarch", { ...setUp({ architecture: true }), workflow: wf(["architecture"]) })).toBe(100);
    expect(pctOf("kstack", setUp({ kstack: { created: true } }))).toBe(33);
    expect(pctOf("kstack", setUp({ kstack: { created: true, pushed: true, generated: true } }))).toBe(100);
    expect(pctOf("build", setUp({ ide: { created: true } }))).toBe(50);
    expect(pctOf("build", setUp())).toBe(0);
    expect(measureArea(area("build"), setUp({ build: { status: "failed", errors: 3 } }))!.text).toBe("No IDE project yet · last build failed: 3 errors");
    expect(pctOf("build", setUp({ ide: { created: true }, build: { status: "passed" } }))).toBe(100);
    expect(pctOf("swreq", setUp())).toBe(0);
    expect(measureArea(area("swreq"), setUp({ swRequirements: { total: 4, approved: 1, reviewed: 2 } }))!.text).toBe("1 of 4 software requirements approved · 2 reviewed");
    expect(pctOf("testenv", setUp({ testenv: { created: true } }))).toBe(100);
    expect(pctOf("testspec", setUp())).toBe(100);
    expect(pctOf("testspec", { data: { setup: { mode: "new", steps: [] } } })).toBe(0);
    expect(pctOf("delivery", setUp())).toBe(0);
    expect(pctOf("delivery", { ...setUp(), workflow: wf(["reports"]) })).toBe(100);
  });

  it("areas with nothing honest to count have no measure", () => {
    for (const id of ["agent", "flashing", "flash", "automation", "summary", "release", "milestones"])
      expect(measureArea(area(id), setUp())).toBeNull();
    expect(MEASURED_AREAS).toEqual(["setup", "specs", "analysis", "sync", "sysconfig", "sysarch", "baseline", "swspec", "swreq", "kstack", "build",
      "hwspec", "hwarch", "circuit", "schematic", "pcb", "pcblayout", "bom", "testenv", "vvspec", "testspec", "swvalidation", "delivery"]);
  });

  it("Software validation: test cases executed in the latest suite approved for execution", () => {
    expect(pctOf("swvalidation", setUp())).toBe(0);
    expect(measureArea(area("swvalidation"), { data: { testSuites: { suites: 1, total: 0, executed: 0 } } })?.text)
      .toBe("No test suite approved for execution yet");
    expect(pctOf("swvalidation", { data: { testSuites: { suites: 1, suite: "SUITE-001", total: 40, executed: 12 } } })).toBe(30);
    expect(measureArea(area("swvalidation"), { data: { testSuites: { suites: 1, suite: "SUITE-001", status: "completed", total: 2, executed: 2 } } })?.text)
      .toBe("SUITE-001: 2 of 2 test cases executed · completed");
  });

  it("System specification analysis: requirements reviewed and linked, held below 100 % by an open question", () => {
    expect(pctOf("vvspec", setUp())).toBe(0);
    expect(pctOf("vvspec", { data: { specAnalysis: { vv: { total: 4, done: 2 } } } })).toBe(50);
    expect(pctOf("vvspec", { data: { specAnalysis: { vv: { total: 4, done: 4 } } } })).toBe(100);
    expect(pctOf("vvspec", { data: { specAnalysis: { vv: { total: 4, done: 4, questions: 1 } } } })).toBe(75);
    expect(measureArea(area("swspec"), { data: { specAnalysis: { swdesign: { total: 2, done: 1, questions: 1 } } } })?.text)
      .toBe("1 of 2 requirements reviewed and allocated to software · 1 question open");
  });

  it("Baseline: none 0, draft changed 50, in review 90, approved and unchanged 100", () => {
    expect(pctOf("baseline", setUp())).toBe(0);
    expect(pctOf("baseline", { data: { baseline: { count: 1, latest: "SYS-BL v1.0", status: "approved", draftChanged: true } } })).toBe(50);
    expect(pctOf("baseline", { data: { baseline: { count: 1, latest: "SYS-BL v1.0", status: "review", draftChanged: false } } })).toBe(90);
    expect(pctOf("baseline", { data: { baseline: { count: 2, latest: "SYS-BL v1.1", status: "approved", draftChanged: false } } })).toBe(100);
  });

  it("Hardware Design: not designed, designed, approved", () => {
    expect(pctOf("hwarch", setUp())).toBe(0);
    expect(pctOf("hwarch", { data: { hwdesign: { arch: "draft" } } })).toBe(50);
    expect(pctOf("bom", { data: { hwdesign: { arch: "draft", bom: "approved" } } })).toBe(100);
  });
});

describe("phases", () => {
  it("average of the measured areas, each equal, closed areas counting 0", () => {
    const inp = setUp({ documents: { total: 2, analysed: 2 }, analysis: { statements: 5 }, kstack: { created: true, pushed: true, generated: true } });
    // System Engineering: specs 100, analysis 100, sync (as the analysis) 100, sysconfig 100, sysarch 0, baseline 0 -> 67
    expect(phaseMeasure(phase("syseng"), inp)).toBe(67);
    // Software Design: System specification analysis 0, Software requirements 0, K-Stack 100, build 0 -> 25
    expect(phaseMeasure(phase("swdesign"), inp)).toBe(25);
  });

  it("System Engineering stages: once worked out they are the measure, live over what the server kept", () => {
    const kept = { specs: { state: "done" as const, done: 2, total: 2, text: "2 specification files analysed" },
      analysis: { state: "pending" as const, done: 0, total: 2, text: "Specifications changed · analyse again" } };
    const inp = setUp({ documents: { total: 2, analysed: 2 }, analysis: { statements: 5 }, stages: kept });
    expect(measureArea(area("analysis"), inp)).toEqual({ done: 0, total: 2, text: "Specifications changed · analyse again" });
    expect(pctOf("specs", inp)).toBe(100);
    const live = { ...inp, live: { stages: { analysis: { state: "done" as const, done: 2, total: 2, text: "2 files analysed" } } } };
    expect(pctOf("analysis", live)).toBe(100);
    expect(measuredStatus(area("analysis"), measureArea(area("analysis"), inp), {})).toBe("pending");
  });

  it("a set-up project with requirements, architecture and build not started is not shown as finished", () => {
    const vcu = setUp();
    expect(phaseMeasure(phase("syseng"), vcu)).toBeLessThan(100);
    expect(phaseMeasure(phase("swdesign"), vcu)).toBe(0);
    expect(measuredStatus(area("build"), measureArea(area("build"), vcu), {})).toBe("pending");
  });
});
