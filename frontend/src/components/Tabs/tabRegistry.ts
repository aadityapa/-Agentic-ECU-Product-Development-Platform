// The 8 trimmed-flow tabs, grouped into engineering-pipeline sections with icons.
// TabHost renders them as a grouped navigation rail; a tab appears only when the
// backend marks it available.

import type { TabId } from "../../types/project";

export interface TabDef {
  id: TabId;
  label: string;
  hint: string;
  phase: number;
  group: string;
  icon: string;
}

// Group ids -> display labels. Labels are chosen NOT to collide with any tab
// label (so text queries stay unambiguous).
export const GROUP_LABELS: Record<string, string> = {
  overview: "Overview",
  capture: "Capture",
  design: "Design",
  networks: "Networks",
  governance: "Governance",
  integration: "Integration",
  verification: "Verification",
  delivery: "Delivery",
  system: "System",
};

export const GROUP_ORDER = [
  "overview",
  "capture",
  "design",
  "networks",
  "governance",
  "integration",
  "verification",
  "delivery",
  "system",
];

// Trimmed flow: everything from HW/SW/SWC/BSW/MCAL/Comm/Diag/Safety/Security/
// Configuration/Code/Testing/Traceability is now produced inside Classification →
// Architecture → IDE build, so those standalone tabs are removed.
export const TAB_DEFS: TabDef[] = [
  { id: "dashboard", label: "Dashboard", hint: "Project overview & workflow status.", phase: 1, group: "overview", icon: "grid" },
  { id: "requirements", label: "Requirements", hint: "Import/author requirements; upload DBC/DID/DTC.", phase: 2, group: "capture", icon: "doc" },
  { id: "clarifications", label: "Clarifications", hint: "Detailed classification, platform & L1.", phase: 3, group: "capture", icon: "chat" },
  { id: "architecture", label: "Architecture", hint: "AI layered architecture, SWC code & ARXML.", phase: 4, group: "design", icon: "sitemap" },
  { id: "build", label: "Build", hint: "Detect tools, open K-Stack + IDE, build.", phase: 5, group: "integration", icon: "hammer" },
  { id: "ide", label: "IDE Workspace & Build", hint: "Create the IDE project from K-Stack output, keep it in sync, build it.", phase: 5, group: "integration", icon: "code" },
  { id: "testenv", label: "Test Environment & HIL", hint: "Test bench in VEH-SIM or CANoe: simulated ECUs, panels, channels, HIL wiring.", phase: 6, group: "verification", icon: "wave" },
  { id: "flash", label: "Flashing", hint: "Flash the software binary to the ECU through its bootloader (UDS over CAN, CAN FD, LIN) with K-Flash.", phase: 6, group: "verification", icon: "bolt" },
  { id: "simulation", label: "Simulation", hint: "CANoe (or equivalent) network simulation.", phase: 6, group: "verification", icon: "wave" },
  { id: "reports", label: "Reports", hint: "Reporting & delivery package.", phase: 7, group: "delivery", icon: "box" },
  { id: "agent", label: "Agent", hint: "Give the AI agent a task; approve its changes.", phase: 1, group: "system", icon: "chat" },
  { id: "settings", label: "Settings", hint: "Project, toolchain & integration settings.", phase: 1, group: "system", icon: "gear" },
];

/** Ordered visible tabs given the availability map. */
export function visibleTabs(availability: Record<string, boolean> | undefined): TabDef[] {
  // the Agent tab is in every project (the server's workflow does not list it); so are IDE Workspace & Build
  // Test Environment & HIL and Flashing
  if (!availability) return TAB_DEFS.filter((t) => t.id === "dashboard" || t.id === "agent" || t.id === "settings");
  return TAB_DEFS.filter((t) => t.id === "agent" || t.id === "ide" || t.id === "testenv" || t.id === "flash" || availability[t.id]);
}

export interface TabGroup {
  id: string;
  label: string;
  tabs: TabDef[];
}

/** Visible tabs organized into their groups (empty groups dropped). */
export function groupedVisibleTabs(
  availability: Record<string, boolean> | undefined,
): TabGroup[] {
  const visible = visibleTabs(availability);
  return GROUP_ORDER.map((gid) => ({
    id: gid,
    label: GROUP_LABELS[gid],
    tabs: visible.filter((t) => t.group === gid),
  })).filter((g) => g.tabs.length > 0);
}
