import { describe, it, expect } from "vitest";
import { TAB_DEFS, visibleTabs } from "../Tabs/tabRegistry";

describe("tabRegistry", () => {
  it("defines the 8 trimmed-flow tabs and the IDE Workspace & Build tab", () => {
    expect(TAB_DEFS).toHaveLength(9);
    expect(TAB_DEFS.map((t) => t.id)).toEqual([
      "dashboard",
      "requirements",
      "clarifications",
      "architecture",
      "build",
      "ide",
      "simulation",
      "reports",
      "settings",
    ]);
  });

  it("with no availability, shows only dashboard + settings", () => {
    const tabs = visibleTabs(undefined).map((t) => t.id);
    expect(tabs).toEqual(["dashboard", "settings"]);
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
