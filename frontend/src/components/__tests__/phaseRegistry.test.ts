import { describe, it, expect } from "vitest";
import { AREAS, PHASES, TAB_TO_AREA, areaOpen, areaStatus, areasOf, phaseProgress, resolvePlace } from "../Tabs/phaseRegistry";

const ids = (p: Parameters<typeof areasOf>[0]) => areasOf(p).map((a) => a.label);

describe("phaseRegistry", () => {
  it("has the six phases in order", () => {
    expect(PHASES.map((p) => p.label)).toEqual([
      "Project Configuration", "System Engineering", "Software Design", "Hardware Design",
      "Validation & Verification", "Project Status Report",
    ]);
  });

  it("lists each phase's areas in the agreed order", () => {
    expect(ids("config")).toEqual(["Project setup", "AI agent & access"]);
    expect(ids("syseng")).toEqual([
      "Collect system specifications", "Analysis", "Sync",
      "HW Signals", "System architecture", "Baseline",
    ]);
    // the AUTOSAR layered architecture is Software Design's, beside K-Stack (KARNEX, 2026-12-08)
    expect(ids("swdesign")).toEqual(["Development Environment Setup", "System specification analysis", "Software requirements", "Software architecture", "K-Stack", "Build", "Release software", "Flashing"]);
    expect(ids("hwdesign")).toEqual(["Tool and Environment Setup", "System specification analysis", "Hardware architecture", "Circuit design", "Schematic design", "PCB design", "PCB layout", "BOM"]);
    expect(ids("vv")).toEqual(["Test environment", "System specification analysis", "Test specification", "Software validation", "Flash", "Automation", "Report analysis", "Delivery report"]);
    expect(ids("status")).toEqual(["Status summary", "Milestones", "Risks & issues", "Report export"]);
  });

  it("marks the new areas; the board is asked in Project setup and Collect system specifications, not an area", () => {
    const fresh = AREAS.filter((a) => a.kind === "new").map((a) => a.id);
    expect(fresh).toEqual(["reportanalysis", "risks", "export"]);
    expect(AREAS.find((a) => a.id === "board")).toBeUndefined();
    expect(resolvePlace("board")).toMatchObject({ kind: "area", area: { id: "specs" } });
    expect(new Set(AREAS.map((a) => a.id)).size).toBe(AREAS.length);
  });

  it("opens the area of every earlier tab id, and the summary by default", () => {
    for (const [tab, area] of Object.entries(TAB_TO_AREA)) {
      const place = resolvePlace(tab);
      expect(place.kind === "area" && place.area.id).toBe(area);
    }
    const first = resolvePlace(undefined);
    expect(first.kind === "area" && first.area.id).toBe("summary");
    expect(resolvePlace("ide")).toMatchObject({ kind: "area", phase: { id: "swdesign" } });
    expect(resolvePlace("phase:hwdesign")).toMatchObject({ kind: "phase", phase: { id: "hwdesign" } });
    const unknown = resolvePlace("code");
    expect(unknown.kind === "area" && unknown.area.id).toBe("summary");
  });

  it("locks an area while the workflow holds its tab; new areas are never open", () => {
    const swarch = AREAS.find((a) => a.id === "swarch")!;
    expect(areaOpen(swarch, { clarifications: false })).toBe(false);
    expect(areaOpen(swarch, { clarifications: true })).toBe(true);
    // System architecture (the features) is a System Engineering stage: never held by the older workflow
    expect(areaOpen(AREAS.find((a) => a.id === "sysarch")!, {})).toBe(true);
    expect(areaOpen(AREAS.find((a) => a.id === "testenv")!, {})).toBe(true);
    expect(areaOpen(AREAS.find((a) => a.id === "bom")!, {})).toBe(true);
    expect(areaOpen(AREAS.find((a) => a.id === "risks")!, {})).toBe(false);
    const project = { tabAvailability: { requirements: true }, workflow: [{ id: "requirements", label: "R", state: "done" as const }] };
    expect(areaStatus(AREAS.find((a) => a.id === "specs")!, project)).toBe("done");
    expect(areaStatus(swarch, project)).toBe("locked");
    expect(areaStatus(AREAS.find((a) => a.id === "risks")!, project)).toBe("new");
  });

  it("opens K-Flash's Flashing page in every project: after Release software and after Test specification", () => {
    expect(AREAS.find((a) => a.id === "flashing")).toMatchObject({ kind: "existing", phase: "swdesign", tab: "flash" });
    expect(AREAS.find((a) => a.id === "flash")).toMatchObject({ kind: "existing", phase: "vv", tab: "flash" });
    expect(areaOpen(AREAS.find((a) => a.id === "flashing")!, {})).toBe(true);
    expect(areaOpen(AREAS.find((a) => a.id === "flash")!, undefined)).toBe(true);
    expect(resolvePlace("flash")).toMatchObject({ kind: "area", area: { id: "flash" } });
  });

  it("counts a phase's workflow stages", () => {
    const wf = [
      { id: "requirements", state: "done" }, { id: "clarifications", state: "active" }, { id: "architecture", state: "pending" },
      { id: "build", state: "pending" },
    ];
    expect(phaseProgress(PHASES[1], wf)).toEqual({ done: 1, total: 1 });
    expect(phaseProgress(PHASES[2], wf)).toEqual({ done: 0, total: 3 });
    expect(phaseProgress(PHASES[0], wf)).toBeNull();
  });
});
