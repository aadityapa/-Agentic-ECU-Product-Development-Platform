import { describe, it, expect } from "vitest";
import { TAB_DEFS, visibleTabs } from "../Tabs/tabRegistry";

describe("tabRegistry", () => {
  it("defines the 8 trimmed-flow tabs, the IDE Workspace & Build, Test Environment & HIL and Agent tabs", () => {
    expect(TAB_DEFS).toHaveLength(11);
    expect(TAB_DEFS.map((t) => t.id)).toEqual([
      "dashboard",
      "requirements",
      "clarifications",
      "architecture",
      "build",
      "ide",
      "testenv",
      "simulation",
      "reports",
      "agent",
      "settings",
    ]);
  });

  it("with no availability, shows only dashboard, agent and settings", () => {
    const tabs = visibleTabs(undefined).map((t) => t.id);
    expect(tabs).toEqual(["dashboard", "agent", "settings"]);
  });

  it("hides tabs whose availability flag is false", () => {
    const availability: Record<string, boolean> = {
      dashboard: true,
      requirements: true,
      settings: true,
      architecture: false,
      code: false,
    };
    const ids = visibleTabs(availability).map((t) => t.id);
    expect(ids).toContain("requirements");
    expect(ids).not.toContain("architecture");
    expect(ids).not.toContain("code");
  });

  it("shows Test Environment & HIL in every project, in Verification after the IDE tab", () => {
    const tab = TAB_DEFS.find((t) => t.id === "testenv");
    expect(tab).toMatchObject({ label: "Test Environment & HIL", group: "verification", phase: 6 });
    expect(visibleTabs({ dashboard: true }).map((t) => t.id)).toContain("testenv");
  });

  it("preserves spec ordering", () => {
    const availability = Object.fromEntries(
      TAB_DEFS.map((t) => [t.id, true]),
    );
    const ids = visibleTabs(availability).map((t) => t.id);
    expect(ids[0]).toBe("dashboard");
    expect(ids[1]).toBe("requirements");
    expect(ids[ids.length - 1]).toBe("settings");
  });
});
