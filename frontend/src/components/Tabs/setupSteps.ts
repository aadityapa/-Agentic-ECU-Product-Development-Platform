// The old set-up wizard's steps, each now filled in inside the project area it belongs to (engineer, 2026-12-07).
// The steps keep their own screens and saving (SetupWizard in its inline mode); this file says which area shows which.

import type { StepId } from "../Wizard/SetupWizard";
import { serverDraft, keepServerDraft, type WizardDraft } from "../Wizard/wizardDraft";
import { ecuSelectClient, type EcuSelection } from "../../api/ecuSelectClient";
import { documentClient } from "../../api/documentClient";
import { workspaceClient } from "../../api/workspaceClient";
import { projectClient } from "../../api/projectClient";

/** Area -> the set-up steps it shows, in order. */
export const AREA_STEPS: Record<string, StepId[]> = {
  // name, folder and model come from New project, the vehicle domain from its pop-up (DomainDialog); once the
  // ECU is set the area shows the project information instead (ProjectInfoPanel)
  // "Is the hardware board already fixed?" (the board step) is asked in Project setup and in Collect system
  // specifications (KARNEX, 2026-12-08; kept there, 2026-12-09); not fixed: Hardware Design picks or designs the board
  setup: ["ecu", "board"],
  // System Engineering as one chain of stages (KARNEX, 2026-12-08): Collect (the files and, in a project being set
  // up, the networks under them; a created project asks the networks as their own step) -> Analysis -> Sync ->
  // HW Signals (merge duplicates, then connector mapping) -> System architecture (the features)
  specs: ["board", "reqs", "net"],
  analysis: ["analyse"],
  sync: ["sync"],
  sysconfig: ["io", "pins"],
  sysarch: ["fns"],
  kstack: ["tools", "review"],
  testspec: ["tests"],
};

/** Step -> its area ("ide" is the Build area's own screen: the IDE project and its build). */
export const STEP_AREA: Record<StepId, string> = {
  name: "setup", domain: "setup", ecu: "setup", board: "specs", reqs: "specs", net: "specs", analyse: "analysis", sync: "sync",
  io: "sysconfig", pins: "sysconfig", fns: "sysarch", tools: "kstack", review: "kstack", tests: "testspec", ide: "build",
};

/** The steps of each mode, as the wizard has them (new: a project still being set up; edit: a set-up project). */
export const NEW_STEPS: StepId[] = ["name", "domain", "ecu", "board", "reqs", "analyse", "sync", "io", "pins", "fns", "tools", "tests", "review", "ide"];
export const EDIT_STEPS: StepId[] = ["domain", "ecu", "board", "net", "analyse", "sync", "io", "pins", "fns", "review"];

export type SetupMode =
  | { kind: "new"; draft: WizardDraft | null }
  | { kind: "edit"; selection: EcuSelection | null };

/** How a project's set-up steps open: still being set up (its kept set-up, or nothing set yet), or set up already. */
export async function loadSetupMode(projectId: string): Promise<SetupMode> {
  const draft = await serverDraft(projectId);
  if (draft) return { kind: "new", draft };
  try {
    const [sel, docs, ws] = await Promise.all([
      ecuSelectClient.get(projectId).catch(() => null),
      documentClient.list(projectId).catch(() => null),
      workspaceClient.get(projectId).catch(() => null),
    ]);
    if (sel) return { kind: "edit", selection: sel };
    // made but nothing set yet (no hardware, no folder, no documents): the set-up goes on as for a new project
    if (ws === null && Array.isArray(docs) && docs.length === 0) return { kind: "new", draft: null };
    return { kind: "edit", selection: null };
  } catch {
    return { kind: "edit", selection: null };
  }
}

/** Keeps the set-up with its project (the project exists: it was made by the New project form). */
export async function keepSetup(draft: WizardDraft, projectId: string | null, name: string): Promise<string | null> {
  const id = projectId ?? (await projectClient.create(name)).id;
  await keepServerDraft(id, { ...draft, createdId: id });
  return id;
}

/** The steps an area shows in a mode. */
export function stepsIn(area: string, mode: SetupMode | null): StepId[] {
  if (!mode) return [];
  const all = mode.kind === "new" ? NEW_STEPS : EDIT_STEPS;
  return (AREA_STEPS[area] ?? []).filter((s) => all.includes(s));
}
