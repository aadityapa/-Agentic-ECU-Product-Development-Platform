import { useEffect, useMemo, useRef, useState } from "react";
import { SignedInUser } from "../UserMenu";
import { createPortal } from "react-dom";
import {
  ecuSelectClient,
  type CanChannel,
  type CatalogEcu,
  type CustomEcu,
  type EcuSelection,
  type HardwareSetup,
  type IoRequirement,
  type KarnexVariant,
  type LinChannel,
  type MatchResult,
  type NetworkChoice,
  type RequirementIssue,
  type RequirementScan,
  type FunctionIo,
  type FunctionSignal,
  type KnownSignal,
  type BoardMode,
} from "../../api/ecuSelectClient";
import {
  workspaceClient,
  type DomainSuggestion,
  type PathCheck,
  type ProjectSetupChoice,
  type ProjectWorkspace,
  type WorkspaceOptions,
} from "../../api/workspaceClient";
import { ErrorBoundary } from "../ErrorBoundary";
import { CreatedSummary } from "./CreatedSummary";
import { scanFor, withScan } from "../../api/pcTools";
import { clearDraft, filesFromDocuments, keepServerFiles, loadDraft, loadFiles, saveDraft, saveFiles, serverFiles, setWizardOpen, type WizardDraft } from "./wizardDraft";
import { BusFile, DbcPicker, type DbcChoice } from "./DbcPicker";
import { FunctionEditor } from "./FunctionEditor";
import { applyEdit, sourcesOf, type Draft, type EditReview, type FunctionEdit } from "./functionEdits";
import { type AiRun, type FileRun, type ReqPhase } from "./RequirementFlow";
import { AnalysisScreen, SpecFiles, SyncScreen, type SpecRow } from "./SpecStages";
import { SystemOverview } from "./SystemOverview";
import { docsKeyOf, fileKey, fingerprint, onStageAction, stageStates, type StageInfo, type StageKeys, type SysStageId } from "../Tabs/sysStages";
import { sysStagesClient } from "../../api/sysStagesClient";
import { documentClient } from "../../api/documentClient";
import { baselinesClient, type Baseline, type BaselineState } from "../../api/baselinesClient";
import { analysisClient } from "../../api/analysisClient";
import type { EcuDocument } from "../../types/document";
import { buildIssues } from "./requirementIssues";
import { choicesOf, defaultNodes, netKey } from "./networkNodes";
import type { AppSignal, Application } from "../../api/workspaceClient";
import { HsisBoard } from "./HsisBoard";
import { boardSummary } from "./boardText";
import { HwSignals } from "./HwSignalsTab";
import { RequiredModulesPanel } from "../IdeBuild/RequiredModulesPanel";
import { applyMerges, directionOf, isHardware, pendingGroups, type SignalMerge } from "./hwSignals";
import { PinMapping, type BusRow } from "./PinMapping";
import { TestSpecView } from "./TestSpecView";
import { AgentModelField } from "../Agent/AgentModelField";
import { agentClient } from "../../api/agentClient";
import { boardChannels, deviationsOf, notConsideredOf, placementsOf, proposePins, signalEdits, type SignalChoice } from "./signalPins";
import {
  PeripheralPicker, emptyPeripherals, peripheralsFromSetup, toPeripheralSetup, type PeripheralState,
} from "./PeripheralPicker";
import { ProjectSetupFields, defaultChoice, emptyChoice, recommendedPlatform } from "./ProjectSetupFields";
import { BoardStage, type StageView } from "./BoardStage";
import type { Scene3D } from "./Board3D";
import {
  CAN_BITRATES,
  CAN_PROTOCOLS,
  KIND,
  LIN_BITRATES,
  assignPins,
  blankRequirement,
  channelsOf,
  completeRequirement,
  domainsOf,
  ecuMatches,
  editsFromSetup,
  placementsFromSetup,
  newCan,
  newLin,
  resize,
  toPinSetup,
  type Kind,
  type PinEdit,
} from "./wizardModel";
import { IdeWorkspacePage } from "../IdeBuild/IdeWorkspacePage";
import type { Project } from "../../types/project";

// Guided project setup. One question per step on the left; the hardware it
// describes is drawn live on the right. Used to create a project, and again
// from the Dashboard to change a project's hardware.

export interface WizardResult {
  name: string;
  ecuNo: number;
  requirement: IoRequirement;
  variantId: string;
  hardware: HardwareSetup;
  /** Set when the engineer described their own ECU (ecuNo is 0). */
  custom: CustomEcu | null;
  /** Project folder and tools. Null when editing an existing project. */
  setup: ProjectSetupChoice | null;
  dbc: DbcChoice[];
  /** Requirement documents added in the ECU step: imported into the new project. */
  docs: File[];
  /** Set when the project was created already and the wizard went back: it is updated. */
  projectId?: string;
  /** Updating: every network and input file the project shall have (by name). A file taken out in the
   *  wizard is taken out of the project too. Absent: nothing is taken out (editing the hardware). */
  keepFiles?: string[];
}

/** What creating the project produced: shown on the last screen. */
export interface WizardOutcome {
  /** The project that was created (creating again from the wizard updates it). */
  projectId?: string;
  workspace: ProjectWorkspace | null;
  warning?: string | null;
}

interface Props {
  /** Present when editing an existing project: the name step is skipped. */
  existing?: { name: string; selection: EcuSelection | null; projectId?: string };
  onFinish: (result: WizardResult) => Promise<WizardOutcome | void>;
  onCancel: () => void;
  /** Leaves the wizard after the project was created. Defaults to onCancel. */
  /** Leaves the wizard after the project was created; `tab` = the project tab to show (default: as it is). */
  onDone?: (tab?: string) => void;
  /** A project whose set-up was not finished: the wizard opens where it was left. */
  resume?: { projectId: string; name: string; draft: WizardDraft | null };
  /** Keeps the set-up with its project (made on the first call) and returns the project's id. */
  onKeep?: (draft: WizardDraft, projectId: string | null, name: string) => Promise<string | null>;
  /** Shown inside a project area instead of over the window: the area chooses the step, Back and Continue
   *  ask the area to move (`onStep`), and `onReady` reports which steps are filled in. */
  inline?: {
    step: StepId; onStep: (step: StepId) => void; onReady?: (ready: Record<StepId, boolean>) => void;
    /** the steps the engineer has confirmed in this project (progress counts only these) */
    onConfirmed?: (steps: StepId[]) => void;
    /** the vehicle domain picked in the pop-up (asked once, outside the steps) */
    domain?: { value: string; own: boolean } | null;
    /** reports the project's domain as it is now */
    onDomain?: (domain: string) => void;
    /** what the set-up knows, for Project setup's project information (shown from here, not stored twice) */
    onFacts?: (facts: SetupFacts) => void;
    /** the System Engineering stages' states (Collect, Analysis, Sync, HW Signals, System architecture) */
    onStages?: (stages: Record<SysStageId, StageInfo>) => void;
    /** the area open now: the baselines are read again on each change (a baseline made on Baseline shows at once) */
    area?: string | null;
  };
}

/** What the set-up steps know about the project, as Project setup shows it. */
export interface SetupFacts { domain: string; ecu: string; ecuAbbr: string; mcu: string; networks: string[]; folder: string }

/** In a project's areas: what a step outside System Engineering waits for (see needsOf). */
const OWN_NEEDS: Partial<Record<StepId, StepId[]>> = { tools: ["ecu"], tests: ["ecu"], ide: ["ecu"] };
export type StepId = "name" | "domain" | "ecu" | "fns" | "reqs" | "analyse" | "sync" | "board" | "io" | "net" | "pins" | "tools" | "tests" | "review" | "ide";
// The hardware signals are finalized (inputs and outputs) before the board is chosen:
// the board is matched against the finalized signals and counts, not the other way round.
// "Is the hardware board already fixed?" comes right after the ECU (KARNEX, 2026-12-08): it is asked in Project setup
// and Collect system specifications; when not fixed, Hardware Design picks or designs the board
// System Engineering runs as one chain (KARNEX, 2026-12-08): specifications -> analysis -> sync -> H/W Signals
// (merge, then connector mapping) -> features (System architecture). A created project asks the networks as a step
// of Collect system specifications; a project being set up asks them under its file list (the "reqs" step).
const EDIT_STEPS: StepId[] = ["domain", "ecu", "board", "net", "analyse", "sync", "io", "pins", "fns", "review"];
export const STEP_LABEL: Record<StepId, string> = {
  name: "Project", domain: "Domain", ecu: "ECU", fns: "Features", reqs: "Specifications", analyse: "Analysis", sync: "Sync", board: "Hardware board",
  io: "Merge duplicates", net: "Networks", pins: "Connector mapping", tools: "K-Stack and IDE", tests: "Tests", review: "Review", ide: "IDE Workspace & Build",
};
const STEP_VIEW: Record<StepId, StageView> = {
  // before the inputs and outputs, the views are about the functions; from them on, about the hardware
  name: "fnflow", domain: "fnflow", ecu: "fnflow", fns: "fnflow", reqs: "fnflow", analyse: "fnflow", sync: "fnflow", board: "3d", io: "3d", net: "wiring", pins: "3d", tools: "3d", tests: "3d", review: "3d", ide: "3d",
};
// What the 3D model shows at each step: the closed unit, the board with the
// cover lifted, or the connectors face-on for pin work.
const STEP_SCENE: Record<StepId, Scene3D> = {
  name: "closed", domain: "closed", ecu: "closed", fns: "closed", reqs: "closed", analyse: "closed", sync: "closed", board: "open", io: "open", net: "open", pins: "connectors", tools: "open", tests: "closed", review: "closed", ide: "closed",
};

/** A function of the ECU and where it came from: the requirement documents, the AI's
 * suggestion of typical functions, the engineer, or a project saved before. */
interface Fn { text: string; on: boolean; src: "doc" | "ai" | "own" | "saved" }
const slugName = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "");
/** A baseline's state in words: "in review" or "approved 2026-12-08". */
const blWord = (b: Baseline) => (b.status === "approved" ? `approved ${(b.approvedAt || b.createdAt).slice(0, 10)}` : "in review");
const sameFn = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
/** Functions the documents name: those the AI read in them, then the applications of an interface matrix. */
const docFunctions = (s: RequirementScan | null) => {
  const out: string[] = [];
  for (const t of [...(s?.functions ?? []), ...(s?.applications ?? []).map((a) => a.name)])
    // a bare number ("7") is a row or table number, never a function
    if (/\p{L}{2}/u.test(t) && !out.some((x) => sameFn(x, t))) out.push(t.trim());
  return out.slice(0, 80);
};
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const STALE_BACKEND =
  "The backend is running an older version of the app. Close the ECU Backend and ECU Frontend windows, then run start.bat again.";

/** Files of the buses that still exist (the count may have been lowered), in bus order. */
/** The documents as a set: the same files in any order give the same key. */
const docsKey = (files: File[]) => files.map((f) => `${f.name}|${f.size}`).sort().join("\n");
const busFiles = (files: DbcChoice[], count: number) =>
  files
    .filter((f) => Number(f.channel.replace(/\D/g, "")) < count)
    .sort((a, b) => Number(a.channel.replace(/\D/g, "")) - Number(b.channel.replace(/\D/g, "")));

/** Diagnostic files; one bound to a bus that no longer exists becomes unbound. */
const diagFiles = (files: DbcChoice[], canCount: number) =>
  files.map((f) => (f.channel && Number(f.channel.replace(/\D/g, "")) >= canCount ? { ...f, channel: "" } : f));

const vendorOf = (mcu: string | undefined) => (mcu ?? "").split(" ")[0];

export function SetupWizard({ existing, onFinish, onCancel, onDone, resume, onKeep, inline }: Props) {
  const editing = !!existing;
  // a new project's set-up is kept for this browser tab: a refresh comes back to the same step
  // opened from "Open existing project": what was kept with the project; else what this tab kept
  const snap = useRef<WizardDraft | null>(editing ? null : resume ? (resume.draft ?? { name: resume.name, step: 1 }) : loadDraft()).current;
  const init = <T,>(key: string, fallback: T): T => {
    if (!snap || !(key in snap)) return fallback;
    // a running analysis or sync does not survive a refresh: the stage shows its saved state instead
    if (key === "reqPhase") return (snap[key] === "issues" ? "issues" : snap[key] === "sync" || (snap[key] === "result" && snap.analysis) ? "result" : "add") as T;
    if (key === "fnIo") return Object.fromEntries(Object.entries(snap[key] as object).filter(([, v]) => v && typeof v === "object")) as T;
    return snap[key] as T;
  };
  const [options, setOptions] = useState<WorkspaceOptions | null>(null);
  // K-Stack and the IDE are chosen once the Open ECU is configured, so the
  // platform can match the board's MCU. Editing changes them on the Dashboard.
  const steps: StepId[] = editing
    ? EDIT_STEPS
    : options
      ? ["name", "domain", "ecu", "board", "reqs", "analyse", "sync", "io", "pins", "fns", "tools", "tests", "review", "ide"]
      : ["name", "domain", "ecu", "board", "reqs", "analyse", "sync", "io", "pins", "fns", "tests", "review", "ide"];

  const [catalog, setCatalog] = useState<CatalogEcu[]>([]);
  const [variants, setVariants] = useState<KarnexVariant[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [stepState, setStepState] = useState(init("step", 0));
  // inside a project area the area decides the step; moving asks the area to open the step's own area
  const step = inline ? Math.max(0, steps.indexOf(inline.step)) : stepState;
  const setStep = (i: number) => { if (inline) { if (steps[i]) inline.onStep(steps[i]); } else setStepState(i); };
  const [name, setName] = useState(init("name", existing?.name ?? ""));
  // the AI agent's model for this project: chosen with the name, kept once the project exists
  const [agentModel, setAgentModel] = useState("");
  const agentModelKept = useRef("");
  const [domain, setDomain] = useState(init("domain", ""));
  const [ecuNo, setEcuNo] = useState<number | null>(init("ecuNo", null));
  const [fns, setFns] = useState<Fn[]>(init("fns", []));
  // requirement documents: what they ask for replaces the catalogue's typical counts
  const [reqDocs, setReqDocs] = useState<File[]>([]);
  const [fnIo, setFnIo] = useState<Record<string, FunctionIo | "loading" | "failed">>(init("fnIo", {}));
  const [newDocs, setNewDocs] = useState<{ file: File; note: string; basedOn: string }[] | null>(null);
  const [docsBusy, setDocsBusy] = useState(false);
  /** how many network files came from the requirement documents, and whether the engineer confirmed them */
  const [netFrom, setNetFrom] = useState<{ can: number; lin: number; diag: number } | null>(init("netFrom", null));
  const [netOk, setNetOk] = useState(init("netOk", false));
  const [fnEdits, setFnEdits] = useState<Record<string, FunctionEdit>>(init("fnEdits", {}));
  const [fnEditing, setFnEditing] = useState<{ id: string; focus?: string } | null>(null);
  const [editMsg, setEditMsg] = useState("");
  // switching the board from one to another asks first: { from, to } (KARNEX, 2026-12-08 20:36)
  const [boardSwap, setBoardSwap] = useState<{ from: string; to: string } | null>(null);
  const [ecuNotes, setEcuNotes] = useState<string[]>(init("ecuNotes", []));          // requirements for the whole ECU, typed on the Functions step
  const [reqDraft, setReqDraft] = useState({ target: "", text: "" });
  const [designed, setDesigned] = useState<{ id: string; name: string; pins: number; file: File } | null>(null);
  const [designBusy, setDesignBusy] = useState(false);
  const [scan, setScan] = useState<RequirementScan | null>(init("scan", null));
  // the requirement step: `analysis` is what was found; `scan` is what was synced into the setup
  const [reqPhase, setReqPhase] = useState<ReqPhase>(init("reqPhase", "add"));
  // the documents the synced result describes: with these unchanged, "Change the documents" can go back to it
  const [syncedDocs, setSyncedDocs] = useState<string>(init("syncedDocs", ""));
  const [analysis, setAnalysis] = useState<RequirementScan | null>(init("analysis", null));
  const [runs, setRuns] = useState<FileRun[]>(init("runs", []));
  const [aiRun, setAiRun] = useState<AiRun>(init("aiRun", { state: "wait", started: 0 }));
  const [took, setTook] = useState(init("took", 0));
  // a created project starts from the issues it saved (answered or skipped further in its Sync stage)
  const [issues, setIssues] = useState<RequirementIssue[]>(editing ? existing?.selection?.hardware.issues ?? [] : init("issues", []));
  // which node this ECU is in each network description the analysis found
  const [netPick, setNetPick] = useState<Record<string, string>>(init("netPick", {}));
  const [netChoices, setNetChoices] = useState<NetworkChoice[]>(init("netChoices", []));
  const [scanErr, setScanErr] = useState("");
  // the specification files' history (earlier versions) and which are obsolete (out of scope), by file name
  const [specObsolete, setSpecObsolete] = useState<string[]>(init("specObsolete", [] as string[]));
  const [specHistory, setSpecHistory] = useState<Record<string, { size: number; lastModified: number; replaced: number }[]>>(init("specHistory", {}));
  const [reqOld, setReqOld] = useState<File[]>([]);           // the earlier versions themselves (kept in the browser)
  // which input each System Engineering stage last finished for (sysStages.ts)
  const [stageKeys, setStageKeys] = useState<StageKeys>(init("stageKeys", {} as StageKeys));
  // what the last sync changed against the one before
  const [syncChanges, setSyncChanges] = useState<string>(init("syncChanges", ""));
  // a created project: its imported documents (the older Requirements screen adds them), the analysis running
  const [serverDocs, setServerDocs] = useState<EcuDocument[] | null>(null);
  const [serverRun, setServerRun] = useState(false);
  const [stagesLoaded, setStagesLoaded] = useState(!editing);
  const scanRun = useRef(0);
  const scanRef = useRef<RequirementScan | null>(null);
  scanRef.current = scan;
  const [fnSource, setFnSource] = useState<string>(init("fnSource", ""));
  const [fnBusy, setFnBusy] = useState(false);
  const [newFn, setNewFn] = useState("");
  const [domainQuery, setDomainQuery] = useState("");
  const [ecuQuery, setEcuQuery] = useState("");
  const [req, setReq] = useState<IoRequirement | null>(init("req", null));
  const [can, setCan] = useState<CanChannel[]>(init("can", []));
  const [lin, setLin] = useState<LinChannel[]>(init("lin", []));
  const [edits, setEdits] = useState<Record<string, PinEdit>>(init("edits", {}));
  // named signals from the documents: the engineer's pin choices, per board
  // the hardware signals finalized on the Inputs and outputs step: duplicates merged, names typed on the pin step
  const [merges, setMerges] = useState<SignalMerge[]>(init("merges", []));
  // duplicates marked on the H/W Signals tab and not merged yet
  const [hwLinks, setHwLinks] = useState<Record<string, string[]>>({});
  const [sigNames, setSigNames] = useState<Record<string, string>>(init("sigNames", {}));
  const [ioTab, setIoTab] = useState<"signals" | "counts">(init("ioTab", "signals"));
  // System architecture: the features (with their views on the right), or the whole system together
  const [archTab, setArchTab] = useState<"features" | "overview">("features");
  // which CAN or LIN transceiver of the board each bus uses ("can:0" -> "can:CAN1"); unset: board order
  const [busPick, setBusPick] = useState<Record<string, string>>(init("busPick", {}));
  // the crystal on the board, as the engineer types it (MHz); empty: the HSIS's, or not known yet
  const [crystalMhz, setCrystalMhz] = useState<string>(init("crystalMhz", ""));
  const [crystalEdit, setCrystalEdit] = useState(false);
  const [sigChoices, setSigChoices] = useState<{ board: string; map: Record<string, SignalChoice> }>(init("sigChoices", { board: "", map: {} }));
  // channels a saved setup put on particular pins (editing an existing project)
  const [savedPlaced, setSavedPlaced] = useState<Record<string, Kind>>({});
  const [periph, setPeriph] = useState<PeripheralState>(init("periph", emptyPeripherals));
  const [choice, setChoice] = useState<string | null>(init("choice", null)); // manual board override
  // "Decide after inputs, outputs and networks": null follows the match (decide
  // later when no board fits outright), true/false is the engineer's own pick
  const [laterPick, setLaterPick] = useState<boolean | null>(init("laterPick", null));
  // the answer to "Is the hardware board already fixed?" ("" = not answered yet; a created project: what it saved)
  const [boardAnswer, setBoardAnswer] = useState<BoardMode>(init("boardAnswer", "" as BoardMode));
  // a saved board shows locked (in Project setup and in Collect system specifications); Edit opens every field
  // again until Continue saves it (KARNEX, 2026-12-08)
  const [boardEdit, setBoardEdit] = useState(false);
  const [confirmed, setConfirmed] = useState(init("confirmed", false));
  // the steps the engineer confirmed (Continue, Create project); kept with the draft so progress survives a reload.
  // A draft from before this records none: only name, domain and ECU, which New project and Project setup set.
  const [doneSteps, setDoneSteps] = useState<StepId[]>(init("doneSteps", [] as StepId[]));
  const confirmSteps = (ids: StepId[]) => setDoneSteps((cur) => (ids.every((x) => cur.includes(x)) ? cur : [...cur, ...ids.filter((x) => !cur.includes(x))]));
  const [pendingBoard, setPendingBoard] = useState<string | null>(init("pendingBoard", null));
  const [boardsTick, setBoardsTick] = useState(0);        // boards were added or removed: match again
  const [result, setResult] = useState<MatchResult | null>(null);
  // A set-up kept before the board became the engineer's own pick (before 2026-12-08 20:36) kept no pick for a fixed
  // board: the board followed the match, and that board was shown as the fixed one (Project setup: "Yes, the board
  // is fixed · VCU board"). It is taken as the engineer's pick once, so the board stays what was shown (KARNEX,
  // 2026-12-09, BYD_VCU: Specifications, Analysis and Sync said "This needs Hardware board to be filled in first").
  const [adoptMatch, setAdoptMatch] = useState(() => !!snap && "choice" in snap && !("boardV" in snap) && snap.choice == null);
  useEffect(() => {
    if (!adoptMatch || !result) return;
    setAdoptMatch(false);
    const best = result.matches.find((m) => m.recommended);
    // what the earlier version showed: "Yes" (answered, or by default when a board fitted outright) with the best board
    const shownFixed = boardAnswer === "fixed" || (boardAnswer === "" && (laterPick === false || (laterPick === null && best?.status === "full")));
    if ((shownFixed || confirmed) && result.recommendedVariantId) { setChoice(result.recommendedVariantId); if (shownFixed) setLaterPick(false); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [adoptMatch, result]);
  const [view, setView] = useState<StageView>("3d");
  // the function the engineer clicked on the Functions step: the views show it alone
  const [fnFocus, setFnFocus] = useState("");
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // project folder, tools, DBC files, own domains / ECU
  const [platformTouched, setPlatformTouched] = useState(init("platformTouched", false));
  const [setup, setSetup] = useState<ProjectSetupChoice>(init("setup", emptyChoice));
  const [pathCheck, setPathCheck] = useState<PathCheck | null>(null);
  const [dbc, setDbc] = useState<DbcChoice[]>([]);
  const [ldf, setLdf] = useState<DbcChoice[]>([]);
  const [cdd, setCdd] = useState<DbcChoice[]>([]);
  const [otherFiles, setOtherFiles] = useState<DbcChoice[]>([]);
  const [suggested, setSuggested] = useState<DomainSuggestion[]>(init("suggested", []));
  const [suggestedFor, setSuggestedFor] = useState(init("suggestedFor", ""));
  const [suggestedBy, setSuggestedBy] = useState(init("suggestedBy", ""));
  const [ownDomains, setOwnDomains] = useState<string[]>(init("ownDomains", []));
  const [newDomain, setNewDomain] = useState("");
  const [custom, setCustom] = useState<CustomEcu | null>(init("custom", null));
  const [customOpen, setCustomOpen] = useState(false);
  const [customName, setCustomName] = useState(init("customName", ""));
  const [customFn, setCustomFn] = useState(init("customFn", ""));
  const [outcome, setOutcome] = useState<WizardOutcome | null>(null);
  // the "is ready" summary follows generating the code from K-Stack
  const [codeReady, setCodeReady] = useState(false);
  // the project exists already (kept while setting up, or created): creating again updates it
  const [createdId, setCreatedId] = useState<string | null>(resume?.projectId ?? init<string | null>("createdId", null));
  useEffect(() => {
    if (!createdId || !agentModel || agentModelKept.current === `${createdId}:${agentModel}`) return;
    agentModelKept.current = `${createdId}:${agentModel}`;
    void agentClient.saveSettings(createdId, { model: agentModel }).catch(() => { agentModelKept.current = ""; });
  }, [createdId, agentModel]);
  const [filesBack, setFilesBack] = useState(editing || !snap);       // the chosen files were read back after a refresh
  useEffect(() => {
    if (filesBack) return;
    let alive = true;
    type Kept = { reqDocs?: File[]; reqOld?: File[]; dbc?: DbcChoice[]; ldf?: DbcChoice[]; cdd?: DbcChoice[]; otherFiles?: DbcChoice[] };
    void (async () => {
      // the project's own copy first (any PC or browser), then this browser's, then the documents the project
      // imported for the files the analysis read (KARNEX, 2026-12-09: BYD_VCU opened elsewhere had no files)
      let f = (createdId ? await serverFiles(createdId) : null) as Kept | null;
      if (!f || !Object.values(f).some((l) => l?.length)) f = (await loadFiles<Kept>(createdId)) ?? f;
      if ((!f || !f.reqDocs?.length) && createdId) {
        const known = [...(stageKeys.analysed ?? "").split("\n"), ...runs.map((r) => r.key ?? "")].filter(Boolean);
        const docs = known.length ? await filesFromDocuments(createdId, known) : null;
        if (docs) f = { ...(f ?? {}), reqDocs: docs };
      }
      if (!alive) return;
      if (f) {
        setReqDocs(f.reqDocs ?? []); setReqOld(f.reqOld ?? []); setDbc(f.dbc ?? []); setLdf(f.ldf ?? []); setCdd(f.cdd ?? []); setOtherFiles(f.otherFiles ?? []);
      }
      setFilesBack(true);
    })();
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filesBack]);
  useEffect(() => {
    if (editing || !filesBack || outcome) return;
    void saveFiles({ reqDocs, reqOld, dbc, ldf, cdd, otherFiles }, createdId);
    if (!createdId) return;
    // and with the project on the server, so another PC or browser has them too
    const t = setTimeout(() => void keepServerFiles(createdId, { reqDocs, reqOld, dbc, ldf, cdd, otherFiles }), 800);
    return () => clearTimeout(t);
  }, [editing, filesBack, outcome, reqDocs, reqOld, dbc, ldf, cdd, otherFiles, createdId]);
  const draftNow = (): WizardDraft => ({
    step, name, domain, ecuNo, fns, fnIo, netFrom, netOk, fnEdits, ecuNotes, scan, reqPhase, analysis, runs, aiRun, took, issues,
    netPick, netChoices, fnSource, req, can, lin, edits, sigChoices, periph, choice, laterPick, boardAnswer, confirmed, pendingBoard, doneSteps,
    platformTouched, setup, suggested, suggestedFor, suggestedBy, ownDomains, custom, customName, customFn, createdId, syncedDocs,
    merges, sigNames, ioTab, busPick, crystalMhz, specObsolete, specHistory, stageKeys, syncChanges,
    boardV: 2,   // the board is the engineer's own pick (an older draft is read as above)
  });
  useEffect(() => {
    if (editing || outcome) return;
    const t = setTimeout(() => saveDraft(draftNow()), 250);
    return () => clearTimeout(t);
  });
  // ...and with its project on the server, so closing the browser or the wizard loses nothing
  const keptText = useRef("");
  const keeping = useRef(false);
  const keepNow = async (): Promise<void> => {
    if (!onKeep || editing || outcome || saving || keeping.current || !name.trim() || (step === 0 && !createdId)) return;
    const d = draftNow();
    const text = JSON.stringify(d);
    if (text === keptText.current) return;
    keeping.current = true;
    try {
      const id = await onKeep(d, createdId, name.trim());
      keptText.current = text;
      if (id && id !== createdId) setCreatedId(id);
    } catch { /* kept again at the next change */ } finally { keeping.current = false; }
  };
  useEffect(() => {
    const t = setTimeout(() => void keepNow(), 1500);
    return () => clearTimeout(t);
  });
  const close = () => { void keepNow().finally(onCancel); };
  const [made, setMade] = useState(false);
  const [viewerOff, setViewerOff] = useState(false);       // the engineer hid the viewer for more room                 // "Create project" ran once: after Back it reads "Update project"
  const sentDocs = useRef(new Set<string>());
  const docKey = (f: File) => `${f.name}|${f.size}|${f.lastModified}`;
  const matchSeq = useRef(0);
  const bodyRef = useRef<HTMLDivElement>(null);

  const stepId = steps[Math.min(step, steps.length - 1)];
  // the H/W Signals tab of the Inputs and outputs step (only when the documents name signals)
  // shown after the project is created too (KARNEX, 2026-12-08): then the saved signals can be merged further
  const showHw = stepId === "io" && ioTab === "signals" && (editing ? existing?.selection?.hardware.signals ?? [] : scan?.signals ?? []).some(isHardware);
  const ecu = useMemo<CatalogEcu | null>(() => {
    if (ecuNo === 0 && custom)
      return {
        no: 0, category: custom.domain, name: custom.name, abbr: null,
        primaryFunction: custom.primaryFunction, typicalApplication: "", implementationNote: "",
        priority: "Custom", aliases: [], requirement: blankRequirement(),
      };
    return catalog.find((e) => e.no === ecuNo) ?? null;
  }, [catalog, ecuNo, custom]);
  const domains = useMemo(() => domainsOf(catalog), [catalog]);
  const isOwnDomain = !!domain && catalog.length > 0 && !domains.some((d) => d.name === domain);

  // ---- load reference data (and the saved setup when editing) ----
  useEffect(() => {
    let alive = true;
    Promise.all([ecuSelectClient.catalog(), ecuSelectClient.variants()])
      .then(([cat, vars]) => {
        if (!alive) return;
        if (vars.some((v) => !Array.isArray(v.connectors))) {
          // New screen, old server: the board pinouts are missing.
          setLoadError(STALE_BACKEND);
          return;
        }
        setCatalog(cat);
        setVariants(vars);
        const sel = existing?.selection;
        if (sel) {
          setDomain(sel.hardware.domain || sel.category);
          if (sel.ecuNo === 0 && sel.custom) {
            setCustom(sel.custom);
            setCustomName(sel.custom.name);
            setCustomFn(sel.custom.primaryFunction);
            setOwnDomains([sel.custom.domain]);
          }
          setEcuNo(sel.ecuNo);
          setReq(completeRequirement(sel.requirement));
          setFns(sel.hardware.functions.map((text) => ({ text, on: true, src: "saved" as const })));
          setFnSource(sel.hardware.functions.length ? "saved" : "");
          setCan(resize(sel.hardware.canChannels, sel.requirement.can, newCan));
          setLin(resize(sel.hardware.linChannels, sel.requirement.lin, newLin));
          setChoice(sel.variantId);               // the saved board is the engineer's: it does not follow a later match
          setEdits(editsFromSetup(vars.find((v) => v.id === sel.variantId), sel.hardware.pins));
          setSavedPlaced(placementsFromSetup(vars.find((v) => v.id === sel.variantId), completeRequirement(sel.requirement), sel.hardware.pins));
          setPeriph(peripheralsFromSetup(sel.hardware.peripherals));
          setBoardAnswer(sel.boardMode ?? "");
          if (!inline) setStep(EDIT_STEPS.indexOf("io")); // domain, ECU and functions are known: straight to inputs and outputs
        }
      })
      .catch((e) => alive && setLoadError(errText(e)));
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---- project folder and tools found on this computer (new projects only) ----
  useEffect(() => {
    if (editing) return;
    let alive = true;
    workspaceClient
      .options()
      .then((given) => { if (alive) { const o = withScan(given, scanFor(given)); setOptions(o); setSetup((c) => defaultChoice(o, c)); } })
      .catch((e) => { if (alive && /\b40[45]\b|Not Found/i.test(errText(e))) setLoadError(STALE_BACKEND); });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---- suggest the domain from the project name ----
  useEffect(() => {
    if (editing || stepId !== "domain") return;
    const n = name.trim();
    if (!n || n === suggestedFor) return;
    let alive = true;
    setSuggestedFor(n);
    const apply = (r: { suggestions: DomainSuggestion[]; provider: string }) => {
      if (!alive) return;
      setSuggested(r.suggestions);
      setSuggestedBy(r.provider);
      // start on the best guess; the engineer can pick anything else (in a project area the domain is asked in a pop-up)
      if (!inline) setDomain((d) => d || r.suggestions[0]?.domain || "");
    };
    workspaceClient
      .suggestDomain(n)
      .then((r) => {
        apply(r);
        // then let the AI refine the ranking when it is available
        return workspaceClient.suggestDomain(n, true).then((ai) => { if (ai.provider === "openai") apply(ai); });
      })
      .catch(() => undefined);
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stepId, name]);

  // ---- match the requirement against the three boards ----
  useEffect(() => {
    if (ecuNo == null || !req) { setResult(null); return; }
    const seq = ++matchSeq.current;
    const t = setTimeout(() => {
      ecuSelectClient
        .match(ecuNo, req, ecuNo === 0 ? custom : null)
        .then((r) => { if (seq === matchSeq.current) setResult(r); })
        .catch((e) => { if (seq === matchSeq.current) setError(errText(e)); });
    }, 120);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ecuNo, req, custom?.name, custom?.domain, boardsTick]);

  /** A board was added from an HSIS document: load it and match again. */
  const boardAdded = async (id: string, select: boolean) => {
    setVariants(await ecuSelectClient.variants());
    setBoardsTick((n) => n + 1);
    if (select) { setLaterPick(false); setChoice(id); } else setPendingBoard(id);
  };
  /** No board covers the requirements: propose one that does, with its HSIS document. */
  const designBoard = async (select: boolean) => {
    if (!ecu || !req) return;
    setDesignBusy(true); setError(null);
    try {
      const best = result?.matches.find((m) => m.recommended) ?? result?.matches.find((m) => m.status === "partial");
      const signals: Record<string, string[]> = {};
      for (const s of scan?.signals ?? []) if (!notConsidered.includes(s.name)) (signals[s.kind] ??= []).push(s.name);
      const out = await ecuSelectClient.designBoard({
        name: `${name.trim() || ecu.abbr || ecu.name} board`, ecuName: ecu.name, requirement: req, signals,
        mcu: variants.find((v) => v.id === best?.variantId)?.mcu ?? "", basedOn: best?.variantName ?? "", gaps: best?.gaps ?? [],
        baseId: best?.variantId ?? "",
      });
      const bin = atob(out.document), bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      setDesigned({ id: out.variant.id, name: out.variant.name, pins: out.pins, file: new File([bytes], out.fileName) });
      await boardAdded(out.variant.id, select);
    } catch (e) {
      setError(errText(e));
    } finally {
      setDesignBusy(false);
    }
  };
  const designCard = (select: boolean) => {
    const none = !!result && !result.matches.some((m) => m.status === "full" || m.status === "external");
    if (editing || (!none && !designed)) return null;
    return (
      <div className="wiz__design" role="group" aria-label="Board from your requirements">
        {none && (<>
          <p className="wiz__hint">No board in the list covers your requirements. A board can be proposed that has exactly the inputs, outputs and
            networks you entered, with spare pins, together with its HSIS document.</p>
          <button type="button" className="btn" disabled={designBusy} onClick={() => void designBoard(select)}>
            {designBusy ? "Creating the board…" : "Create a board and HSIS document from my requirements"}
          </button>
        </>)}
        {designed && (
          <p className="wiz__fit wiz__fit--full" role="status">
            {designed.name} was created ({designed.pins} connector pins) and added to the list.{" "}
            <a href={URL.createObjectURL(designed.file)} download={designed.file.name}>Download {designed.file.name}</a>.
            {" "}It is a specification for hardware design: the MCU and the electrical values still have to be confirmed.
          </p>
        )}
      </div>
    );
  };
  /** Write the AI Studio documents (never the originals) and list them. */
  const docsBlock = (wait: boolean, reviewer = false) => (reviewer || (!Object.keys(fnEdits).length && !ecuNotes.length)) && (<>
    <button className="btn btn--sm" disabled={docsBusy || wait}
      onClick={() => { setDocsBusy(true); setError(null); makeDocs().then(() => setEditMsg("")).catch((e) => setError(errText(e))).finally(() => setDocsBusy(false)); }}>
      {docsBusy ? "Writing…" : reviewer ? (newDocs ? "Update the AI Studio documents again" : "Update the AI Studio documents now")
        : newDocs ? "Write the updated documents again" : "Write the updated documents now"}
    </button>
    {newDocs && (
      <ul className="wiz__newdocs" aria-label="Updated documents">
        {newDocs.map((d) => (
          <li key={d.file.name}>
            <a href={URL.createObjectURL(d.file)} download={d.file.name}>{d.file.name}</a>
            <span>{d.basedOn ? `From ${d.basedOn.split(" › ").pop()}. ` : ""}{d.note}</span>
          </li>
        ))}
      </ul>
    )}
  </>);
  const removeBoard = async (id: string) => {
    try {
      await ecuSelectClient.deleteVariant(id);
      if (choice === id) setChoice(null);
      if (pendingBoard === id) setPendingBoard(null);
      setVariants(await ecuSelectClient.variants());
      setBoardsTick((n) => n + 1);
    } catch (e) {
      setError(errText(e));
    }
  };
  const isCustomBoard = (id: string) => variants.some((v) => v.id === id && v.custom);
  const schematicOf = (id: string) => variants.find((v) => v.id === id)?.schematic ?? "";
  /** The board ticked on the board step: the engineer's own pick (a created project: its saved board). */
  const boardPick = choice;
  const pickBoard = (id: string) => { setLaterPick(false); setChoice(id); };

  const variantId = choice ?? result?.recommendedVariantId ?? null;
  const boardVariant = variants.find((v) => v.id === variantId) ?? null;
  // a target device the engineer states replaces the board's MCU wherever the set-up names it
  const targetDevice = (setup.targetDevice ?? "").trim();
  const variant = useMemo(
    () => (!editing && boardVariant && targetDevice && targetDevice !== boardVariant.mcu
      ? { ...boardVariant, mcu: targetDevice, mcuAssumed: false } : boardVariant),
    [editing, boardVariant, targetDevice]);

  // ---- suggest the IDE platform that suits the configured Open ECU ----
  useEffect(() => {
    if (editing || platformTouched || !variant || !options) return;
    const rec = recommendedPlatform(options, vendorOf(variant.mcu));
    setSetup((c) => (c.platformId === rec ? c : { ...c, platformId: rec, platformExe: "" }));
  }, [editing, platformTouched, variant, options]);
  const match = result?.matches.find((m) => m.variantId === variantId) ?? null;
  // the board is the engineer's pick, never a match: before the requirements are known nothing is picked, and an
  // unanswered "Is the hardware board already fixed?" counts as "No" (KARNEX, 2026-12-08 20:36)
  const later = !editing && choice === null && (laterPick ?? true);
  /** "Is the hardware board already fixed?": the answer, else what the board choice says. */
  const boardFixed = boardAnswer ? boardAnswer === "fixed" : !later;
  /** The board step was saved (Continue in the set-up, or a created project): shown locked until Edit. */
  const boardSaved = editing ? !!existing?.selection : doneSteps.includes("board");
  const boardLocked = boardSaved && !boardEdit;
  /** "Yes, the board is fixed" with no board picked yet: the board step's Continue waits for one. */
  const boardToPick = !editing && !boardLocked && !!ecu && boardFixed && choice === null;
  /** The saved board names a board only when the engineer picked one (a created project: its saved board). */
  const shownBoard = editing || choice !== null;
  const answerBoard = (v: BoardMode) => {
    setBoardAnswer(v);
    if (editing) return;                          // a created project keeps its board; Hardware Design reads the answer
    if (v === "decide") { setLaterPick(true); setChoice(null); setConfirmed(false); } else setLaterPick(false);
  };
  /** The board is still open: the networks step shows every board's fit, the pin step asks first. */
  const pending = !editing && choice === null && !confirmed;
  /** On the inputs and outputs step the board is not chosen yet (it comes next), unless the
   *  engineer already chose one and came back: every board's fit is shown, no board's limits. */
  // the board question comes before the inputs and outputs: a fixed board is known there, an open one is not
  const boardOpen = pending;
  // the H/W Signals tab and the pin mapping need the whole width: the 3D view steps aside
  const wide = showHw || (stepId === "pins" && !pending && !!variant) || stepId === "tests" || stepId === "ide";
  // ---- the crystal on the board: the HSIS states it, or the engineer is asked ----
  const hsisCrystal = boardVariant?.crystal ?? null;
  const typedHz = Number(crystalMhz.replace(",", ".")) * 1e6;
  const crystalOk = !crystalMhz || (Number.isFinite(typedHz) && typedHz >= 1e6 && typedHz <= 100e6);
  const crystalOf = (): { crystalHz: number; crystalSource: string } => {
    if (editing && !crystalMhz) return { crystalHz: existing?.selection?.hardware.crystalHz ?? 0, crystalSource: existing?.selection?.hardware.crystalSource ?? "" };
    if (crystalMhz && crystalOk) return { crystalHz: typedHz, crystalSource: "engineer" };
    if (hsisCrystal) return { crystalHz: hsisCrystal.hz, crystalSource: `hsis: ${hsisCrystal.document} (${hsisCrystal.quote})` };
    return { crystalHz: 0, crystalSource: "" };
  };
  /** The crystal and the MCU peripherals: K-Stack inputs, asked on the K-Stack and IDE step (on a created
   *  project, on its Review), not with the board (KARNEX, 2026-12-08). */
  const mcuInputs = () => variant && (
    <>
      {crystalField()}
      <div className="wiz__section periph__section">
        <h3 className="wiz__h3">MCU peripherals</h3>
        <p className="wiz__hint">
          Peripherals of the {variant.mcu} that your software uses. They are added to the K-Stack project. The connector pins stay as they are.
        </p>
        <PeripheralPicker catalog={variant.peripherals ?? []} state={periph} onState={setPeriph} needs={req ?? undefined} />
      </div>
    </>
  );
  const crystalField = () => (
    <div className="wiz__section wiz__crystal" role="group" aria-label="Crystal on the board">
      <h3 className="wiz__h3">Crystal on the board</h3>
      {hsisCrystal && !crystalEdit && !crystalMhz ? (
        <p className="wiz__hint">
          <strong>{hsisCrystal.hz / 1e6} MHz</strong>, from the HSIS ({hsisCrystal.document}: “{hsisCrystal.quote}”). The MCU clock is planned from it.{" "}
          <button type="button" className="wiz__linkbtn" onClick={() => setCrystalEdit(true)}>The board has another crystal</button>
        </p>
      ) : (
        <>
          <label className="wiz__f">
            <span>Crystal frequency (MHz)</span>
            <input className="wiz__input wiz__input--sm" inputMode="decimal" aria-label="Crystal frequency in MHz" placeholder={hsisCrystal ? String(hsisCrystal.hz / 1e6) : "e.g. 16"}
              value={crystalMhz} onChange={(e) => setCrystalMhz(e.target.value.replace(/[^0-9.,]/g, ""))} />
          </label>
          {!crystalOk && <p className="wiz__error" role="alert">Give the crystal in MHz, between 1 and 100.</p>}
          <p className="wiz__hint">
            {hsisCrystal ? `The HSIS states ${hsisCrystal.hz / 1e6} MHz; what you enter here is used instead.`
              : `The HSIS of ${variant?.name ?? "this board"} does not state the crystal frequency.`}{" "}
            The MCU clock (PLL, and the CAN, LIN, ADC and PWM prescalers) is planned from it. You can leave it empty and enter it later in
            the clock plan; until then the plan assumes the usual crystal of the {variant?.mcu ?? "MCU"} and says so.
          </p>
        </>
      )}
    </div>
  );
  // every signal the documents name gets a proposed pin; the engineer confirms or changes it
  const choices = sigChoices.board === (variant?.id ?? "") ? sigChoices.map : {};
  // the documents' signals as finalized: duplicates merged into one, names typed on the pin step
  const docSignals = useMemo(() => applyMerges(scan?.signals ?? [], merges, sigNames), [scan, merges, sigNames]);
  const hwRaw = useMemo(() => (editing ? existing?.selection?.hardware.signals ?? [] : scan?.signals ?? []).filter(isHardware),
    [editing, existing, scan]);
  const hwPending = pendingGroups(hwRaw, merges, hwLinks).length;
  const proposals = useMemo(
    () => (!editing && variant && reqDocs.length ? proposePins(variant, docSignals, choices) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [editing, variant, docSignals, reqDocs.length, sigChoices],
  );
  const placed = useMemo(
    () => (editing ? (savedPlaced && variant ? savedPlaced : {}) : placementsOf(proposals)),
    [editing, savedPlaced, variant, proposals],
  );
  const pinEdits = useMemo(() => {
    const out: Record<string, PinEdit> = { ...signalEdits(proposals) };
    for (const [k, v] of Object.entries(edits)) out[k] = { ...out[k], ...v };
    return out;
  }, [proposals, edits]);
  // a signal the board has no pin for is a warning on the pin step, not a stop: only proposed pins wait for a decision
  const unconfirmed = proposals.filter((p) => !p.confirmed && p.channel && !p.skipped).length;
  const deviations = useMemo(() => deviationsOf(proposals), [proposals]);
  const notConsidered = useMemo(() => notConsideredOf(proposals), [proposals]);
  const chooseSignal = (id: string, c: SignalChoice | null) => {
    const board = variant?.id ?? "";
    setSigChoices((cur) => {
      const map = cur.board === board ? { ...cur.map } : {};
      if (!c) { delete map[id]; return { board, map }; }   // decision taken back: proposed again
      // a pin can carry one signal: someone else's choice of it is dropped (bus wires share theirs)
      if (c.channel && !/^(can|lin|kline|flexray):/.test(c.channel))
        for (const [k, v] of Object.entries(map)) if (k !== id && v.channel === c.channel) delete map[k];
      map[id] = c;
      return { board, map };
    });
  };
  const confirmAllSignals = () => {
    const board = variant?.id ?? "";
    setSigChoices((cur) => {
      const map = cur.board === board ? { ...cur.map } : {};
      // a pin whose HSIS function does not suit the signal is never confirmed in bulk
      for (const p of proposals)
        if (!p.confirmed && p.fit !== "mismatch") map[p.signal.id] = { channel: p.channel?.id ?? null, confirmed: true, reason: p.reason };
      return { board, map };
    });
  };
  // every bus on a transceiver of the board: the engineer's pick, else the next free one in board order
  const busMap = useMemo(() => {
    if (!variant) return null;
    const out: Record<string, number> = {};
    const chans = boardChannels(variant);
    for (const [kind, list] of [["can", can], ["lin", lin]] as const) {
      const mine = chans.filter((c) => c.kind === kind);
      const used = new Set<string>();
      list.forEach((_, i) => {
        const p = busPick[`${kind}:${i}`];
        if (p && mine.some((c) => c.id === p) && !used.has(p)) { out[p] = i; used.add(p); }
      });
      list.forEach((_, i) => {
        if (Object.entries(out).some(([k, v]) => k.startsWith(`${kind}:`) && v === i)) return;
        const c = mine.find((x) => !used.has(x.id));
        if (c) { out[c.id] = i; used.add(c.id); }
      });
    }
    return out;
  }, [variant, can, lin, busPick]);
  const busRows: BusRow[] = [...can.map((c, i) => ({ key: `can:${i}`, kind: "can" as const, name: c.name || `CAN ${i}` })),
    ...lin.map((c, i) => ({ key: `lin:${i}`, kind: "lin" as const, name: c.name || `LIN ${i}` }))]
    .map((b) => ({ ...b, channel: Object.entries(busMap ?? {}).find(([k, v]) => k.startsWith(`${b.kind}:`) && `${b.kind}:${v}` === b.key)?.[0] ?? null }));
  const pickBus = (key: string, channel: string) => setBusPick((cur) => {
    const next: Record<string, string> = {};
    // the bus that had this transceiver gives it up
    for (const [k, v] of Object.entries(cur)) if (v !== channel) next[k] = v;
    next[key] = channel;
    return next;
  });
  const nameBus = (key: string, name: string) => {
    const [kind, i] = key.split(":");
    if (kind === "can") setCan((list) => list.map((x, j) => (j === Number(i) ? { ...x, name } : x)));
    else setLin((list) => list.map((x, j) => (j === Number(i) ? { ...x, name } : x)));
  };
  const pins = useMemo(() => assignPins(variant, req, can, lin, pinEdits, placed, busMap), [variant, req, can, lin, pinEdits, placed, busMap]);
  const channels = useMemo(() => channelsOf(pins), [pins]);

  useEffect(() => { setView(STEP_VIEW[stepId]); if (bodyRef.current) bodyRef.current.scrollTop = 0; }, [stepId]);
  // the analysis or sync finished on the same step: its result starts at the top, not where the run was scrolled
  useEffect(() => { if (bodyRef.current) bodyRef.current.scrollTop = 0; }, [reqPhase, serverRun]);

  // ---- actions ----
  const suggest = async (no: number, own: CustomEcu | null = no === 0 ? custom : null) => {
    setFnBusy(true);
    try {
      const s = await ecuSelectClient.suggestFunctions(no, own);
      // a new suggestion replaces the last one; the documents' and the engineer's own stay
      setFns((cur) => {
        const keep = cur.filter((f) => f.src !== "ai");
        return [...keep, ...s.functions.filter((t) => !keep.some((f) => sameFn(f.text, t))).map((text) => ({ text, on: false, src: "ai" as const }))];
      });
      setFnSource(s.provider === "openai" ? `AI suggestion${s.model ? ` (${s.model})` : ""}` : "Built-in suggestion (AI not available)");
    } catch (e) {
      setFnSource(/\b40[45]\b/.test(errText(e)) ? STALE_BACKEND : `No suggestion: ${errText(e)}. Add the functions yourself below.`);
    } finally {
      setFnBusy(false);
    }
  };

  /** The engineer's own ECU: no catalogue profile, so the counts start empty. */
  const useCustomEcu = () => {
    const n = customName.trim();
    if (!n) return;
    const own: CustomEcu = { name: n, domain, primaryFunction: customFn.trim() };
    const fresh = ecuNo !== 0;
    setCustom(own);
    setEcuNo(0);
    if (fresh) {
      const start = { ...blankRequirement(), can: 1 };
      setReq(start);
      setCan(resize([], 1, newCan));
      setLin([]);
      setEdits({});
      setChoice(null);
      setFns([]);
    }
    if (fresh || fns.length === 0) void suggest(0, own);
  };

  const addOwnDomain = () => {
    const d = newDomain.trim();
    if (!d) return;
    const existingName = domains.find((x) => x.name.toLowerCase() === d.toLowerCase())?.name;
    if (!existingName && !ownDomains.includes(d)) setOwnDomains([...ownDomains, d]);
    if ((existingName ?? d) !== domain) { setEcuNo(null); setReq(null); setFns([]); setCustom(null); }
    setDomain(existingName ?? d);
    setNewDomain("");
  };

  // the ticked functions with the inputs and outputs the documents give them, for the live views
  const baseApps = useMemo<Application[]>(() => {
    const kindOf = new Map((scan?.signals ?? []).map((x) => [slugName(x.name), x.kind]));
    const tx = new Set(netChoices.flatMap((c) => c.tx.map(slugName)));
    const rx = new Set(netChoices.flatMap((c) => c.rx.map(slugName)));
    const BUSES = ["hw", "can", "lin", "net", "internal"] as const;
    const sig = (n: string, via?: string, info = ""): AppSignal => ({ ...sigOf(n, via), info });
    const sigOf = (n: string, via?: string): AppSignal => {
      const k = slugName(n);
      // the bus the document gives the signal wins; else the network node's Tx / Rx; else wired
      const bus = BUSES.find((b) => b === via);
      if (bus && bus !== "hw") return { name: n, via: bus, kind: bus };
      if (!bus && (tx.has(k) || rx.has(k))) return { name: n, via: "can", kind: "can" };
      const kind = kindOf.get(k);
      return { name: n, via: "hw", kind: kind && kind !== "other" ? kind : "" };
    };
    return fns.filter((f) => f.on && f.text.trim()).map((f, i) => {
      const doc = (scan?.applications ?? []).find((a) => sameFn(a.name, f.text));
      const io = fnIo[slugName(f.text)];
      if (!doc && io && typeof io === "object") {
        const one = (s: FunctionSignal): AppSignal => ({ ...sig(s.name, s.via, s.source === "ai" ? [`${io.provider === "openai" ? "AI suggestion" : "Suggestion"}: not in the requirement documents`, s.info].filter(Boolean).join(" | ") : s.info),
          ...(s.source === "ai" ? { origin: "ai" as const } : {}) });
        return { id: `f${i}`, name: f.text.trim(), inputs: io.inputs.map(one), outputs: io.outputs.map(one), states: [], transitions: [],
          note: "", document: "", where: "" };
      }
      return { id: `f${i}`, name: f.text.trim(), inputs: (doc?.inputs ?? []).map((n, j) => sig(n, doc?.inputVia?.[j], doc?.inputInfo?.[j])),
        outputs: (doc?.outputs ?? []).map((n, j) => sig(n, doc?.outputVia?.[j], doc?.outputInfo?.[j])),
        states: doc?.states ?? [], transitions: doc?.transitions ?? [],
        note: doc?.note ?? "", document: doc?.document ?? "", where: "" };
    });
  }, [fns, scan, netChoices, fnIo]);
  // what the reviewer corrected replaces what the analysis found, function by function
  const fnApps = useMemo<Application[]>(() => baseApps.map((a) => {
    const e = fnEdits[slugName(a.name)];
    return e ? { ...e.app, id: a.id, name: a.name } : a;
  }), [baseApps, fnEdits]);

  // functions the documents do not specify (AI suggestions, the engineer's own): their inputs and
  // outputs are asked for once when ticked. Signals the documents define are passed along, so they are reused as they are.
  const known = useMemo<KnownSignal[]>(() => {
    const out = new Map<string, KnownSignal>();
    for (const a of scan?.applications ?? []) {
      a.inputs.forEach((n, j) => { const k = `in:${slugName(n)}`; if (!out.has(k)) out.set(k, { name: n, via: a.inputVia?.[j] ?? "", info: a.inputInfo?.[j] ?? "", dir: "in" }); });
      a.outputs.forEach((n, j) => { const k = `out:${slugName(n)}`; if (!out.has(k)) out.set(k, { name: n, via: a.outputVia?.[j] ?? "", info: a.outputInfo?.[j] ?? "", dir: "out" }); });
    }
    return [...out.values()];
  }, [scan]);
  const asked = useRef(new Set<string>(Object.keys(fnIo)));
  const ioFor = useRef({ scan, ecuNo });
  useEffect(() => {
    // what was restored after a refresh belongs to this analysis and ECU: it is kept
    if (snap && ioFor.current.scan === scan && ioFor.current.ecuNo === ecuNo) return;
    ioFor.current = { scan, ecuNo };
    asked.current.clear(); setFnIo({}); setNewDocs(null); setFnEdits({}); setEditMsg(""); setEcuNotes([]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scan, ecuNo]);
  useEffect(() => {
    if (!ecu || editing) return;
    for (const f of fns) {
      const k = slugName(f.text);
      if (!f.on || !k || f.src === "doc" || asked.current.has(k) || (scan?.applications ?? []).some((a) => sameFn(a.name, f.text))) continue;
      asked.current.add(k);
      setFnIo((cur) => ({ ...cur, [k]: "loading" }));
      ecuSelectClient.functionIo(ecu.no, f.text.trim(), known, ecu.no === 0 ? custom : null)
        .then((io) => { if (asked.current.has(k)) { setFnIo((cur) => ({ ...cur, [k]: io })); setNewDocs(null); } })
        .catch(() => { if (asked.current.has(k)) setFnIo((cur) => ({ ...cur, [k]: "failed" })); });
    }
  }, [fns, ecu, editing, scan, known, custom]);
  /** Names of the bus signals the documents define, to check a reviewer's CAN / LIN entry against. */
  const networkNames = useMemo(() => new Set([
    ...netChoices.flatMap((c) => [...c.tx, ...c.rx]), ...known.filter((k) => k.via === "can" || k.via === "lin").map((k) => k.name),
  ].map(slugName)), [netChoices, known]);
  /** The ticked added functions that have inputs or outputs: what the updated documents record. */
  const additions = useMemo(() => fns.filter((f) => f.on).map((f) => fnIo[slugName(f.text)])
    .filter((io): io is FunctionIo => !!io && typeof io === "object" && io.inputs.length + io.outputs.length > 0), [fns, fnIo]);
  /** The functions the reviewer corrected, as the documents record them. */
  const reviewed = useMemo<FunctionIo[]>(() => baseApps.flatMap((a) => {
    const e = fnEdits[slugName(a.name)];
    if (!e) return [];
    const src = sourcesOf(e);
    const one = (x: { s: AppSignal; source: string }): FunctionSignal => ({ name: x.s.name, via: x.s.via ?? "hw", info: (x.s.info ?? "").replace(/^(AI s|S)uggestion: not in the requirement documents( \| )?/, ""), source: x.source as FunctionSignal["source"] });
    const isDoc = (scan?.applications ?? []).some((d) => sameFn(d.name, a.name));
    return [{ function: a.name, provider: "reviewer", inputs: src.inputs.map(one), outputs: src.outputs.map(one), edited: isDoc,
      removed: src.removed.map((s) => ({ name: s.name, via: s.via ?? "hw", info: "", source: "document" as const })), log: e.log, document: e.base.document,
      requirements: e.app.extra ?? [],
      states: e.app.states ?? [], transitions: e.app.transitions ?? [] }];
  }), [baseApps, fnEdits, scan]);
  /** Everything the updated documents record: added functions as suggested, and every function the reviewer corrected. */
  const docItems = useMemo(() => [...additions.filter((a) => !reviewed.some((r) => sameFn(r.function, a.function))), ...reviewed], [additions, reviewed]);
  const saveFnEdit = (after: Application, review: EditReview, drafts: { inputs: Draft[]; outputs: Draft[] }) => {
    const base = baseApps.find((a) => a.id === after.id);
    if (!base) return;
    const k = slugName(base.name);
    setFnEdits((cur) => ({ ...cur, [k]: applyEdit(cur[k], base, after, drafts, review.changes) }));
    setNewDocs(null);                                // the AI Studio documents no longer match
    setFnEditing(null);
    setEditMsg(`Saved ${review.changes.length} change${review.changes.length === 1 ? "" : "s"} to ${base.name}. The diagrams are updated. ` +
      "When all your changes are done, update the AI Studio documents (your original documents are not changed).");
  };
  /** A requirement or precondition typed on the Functions step: for one function, or for the whole ECU. */
  const addRequirement = (target: string, text: string) => {
    const line = text.trim();
    if (!line) return;
    if (!target) setEcuNotes((cur) => (cur.includes(line) ? cur : [...cur, line]));
    else {
      const cur = fnApps.find((a) => a.id === target), base = baseApps.find((a) => a.id === target);
      if (!cur || !base) return;
      const k = slugName(base.name);
      const same = { inputs: cur.inputs.map((s) => ({ ...s, uid: s.name })), outputs: cur.outputs.map((s) => ({ ...s, uid: s.name })) };
      setFnEdits((all) => ({ ...all, [k]: applyEdit(all[k], base, { ...cur, extra: [...(cur.extra ?? []), line] }, same, [`Requirement added: ${line}`]) }));
    }
    setNewDocs(null);
    setEditMsg(`Requirement added to ${target ? fnApps.find((a) => a.id === target)?.name : "the whole ECU"}. ` +
      "When all your changes are done, update the AI Studio documents (your original documents are not changed).");
  };
  const makeDocs = async (): Promise<File[]> => {
    if (!docItems.length && !ecuNotes.length) return [];
    const docs = await ecuSelectClient.updatedDocuments(reqDocs, ecu?.name ?? "ECU", docItems, ecuNotes);
    const files = docs.map((d) => {
      const bin = atob(d.content), bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return { file: new File([bytes], d.name), note: d.note, basedOn: d.basedOn };
    });
    setNewDocs(files);
    return files.map((f) => f.file);
  };

  // functions come after this step: only those the documents add are synced in
  const docFns = analysis?.functions.length ?? 0;
  const syncExtras = useMemo(() => (docFns ? [`${docFns} function${docFns === 1 ? "" : "s"} from the documents`] : []), [docFns]);

  /** Counts stated in the documents win over the typical ones. */
  const withDocs = (base: IoRequirement, s: RequirementScan | null): IoRequirement =>
    s ? { ...base, ...s.requirement } : base;

  /** Back to the typical counts of the ECU: what the documents added is dropped. */
  /** The specification files changed. The stages after Collect go back to Pending (sysStages.ts); what was analysed,
   *  synced and finalized is kept, to be reviewed again (KARNEX, 2026-12-08). A running analysis is stopped. */
  const changeDocs = (files: File[]) => {
    if (reqPhase === "run") { ++scanRun.current; setReqPhase(analysis ? "result" : "add"); }
    setReqDocs(files);
    setScanErr("");
  };
  /** Add: a file with the name of one already in the list is its new version. */
  const addSpecs = (list: File[]) => {
    const next = [...reqDocs];
    const old: File[] = [];
    const hist = { ...specHistory };
    for (const f of list) {
      const at = next.findIndex((x) => x.name === f.name);
      if (at < 0) { next.push(f); continue; }
      if (fileKey(next[at]) === fileKey(f)) continue;
      old.push(next[at]);
      hist[f.name] = [...(hist[f.name] ?? []), { size: next[at].size, lastModified: next[at].lastModified, replaced: Date.now() }];
      next[at] = f;
    }
    if (old.length) { setReqOld((cur) => [...cur, ...old]); setSpecHistory(hist); }
    changeDocs(next);
  };
  /** Edit: a new version of the file; the old one stays in the file's history. */
  const newSpecVersion = (name: string, f: File) => {
    const at = reqDocs.findIndex((x) => x.name === name);
    if (at < 0) return;
    const prev = reqDocs[at];
    const others = reqDocs.filter((x, i) => i !== at && x.name !== f.name);
    const next = [...others.slice(0, at), f, ...others.slice(at)];
    const hist = { ...specHistory };
    hist[f.name] = [...(hist[name] ?? []), { size: prev.size, lastModified: prev.lastModified, replaced: Date.now() }];
    if (f.name !== name) { delete hist[name]; setSpecObsolete((cur) => cur.filter((x) => x !== name)); }
    setSpecHistory(hist);
    setReqOld((cur) => [...cur, prev]);
    changeDocs(next);
  };
  const setObsolete = (name: string, on: boolean) => {
    setSpecObsolete((cur) => (on ? [...cur.filter((x) => x !== name), name] : cur.filter((x) => x !== name)));
    if (reqPhase === "run") { ++scanRun.current; setReqPhase(analysis ? "result" : "add"); }
  };

  /** "CAN channels" → "CAN channel": every count label ends in its plural noun. */
  const one = (label: string) => label.replace(/s$/, "");
  const describe = (s: RequirementScan) => {
    const parts = [
      // a feature specification is one feature; a table split into applications is only a grouping
      s.applications?.some((x) => x.requirements) ? `${s.applications.length} feature${s.applications.length === 1 ? "" : "s"} with ${s.applications.reduce((n, x) => n + (x.requirements ?? 0), 0)} requirements`
        : s.applications?.length ? `${s.applications.length} application${s.applications.length === 1 ? "" : "s"}` : "",
      s.internals?.length ? `${s.internals.length} internal signals` : "",
      s.signals?.length ? `${s.signals.length} named signal${s.signals.length === 1 ? "" : "s"}` : "",
      ...s.evidence.map((e) => `${e.value} ${e.value === 1 ? one(e.label) : e.label}`),
    ].filter(Boolean);
    return parts.length ? `Found ${parts.slice(0, 5).join(", ")}${parts.length > 5 ? " and more" : ""}.` : "Read. It names no counts or signals.";
  };

  /** Analyse file by file (so the screen can say which one), then let the AI read them all. `all` false (the
   *  Analysis button): files already analysed as they are keep their result; true (Re-Analysis): every file again. */
  const startAnalysis = async (all = true) => {
    const files = inScope;
    if (!files.length) return;
    const prior = new Map(runs.filter((r) => r.key && (r.state === "done" || r.state === "skip" || r.state === "bad")).map((r) => [r.key!, r]));
    const kept = (f: File) => (!all && prior.has(fileKey(f)) ? prior.get(fileKey(f))! : null);
    const run = ++scanRun.current;
    const mine = () => run === scanRun.current;
    const t0 = Date.now();
    const setRun = (name: string, change: Partial<FileRun>) => { if (mine()) setRuns((cur) => cur.map((r) => (r.name === name ? { ...r, ...change } : r))); };
    setScanErr("");
    setAnalysis(null);
    setRuns(files.map((f) => kept(f) ?? { name: f.name, key: fileKey(f), state: "wait", sent: 0, found: "" }));
    setAiRun({ state: "wait", started: 0 });
    setReqPhase("run");
    let readable = 0;
    for (const f of files) {
      const was = kept(f);
      if (was) { if (was.state === "done") readable += 1; continue; }
      setRun(f.name, { state: "send" });
      try {
        const got = await ecuSelectClient.scanRequirements([f], ecu?.name ?? "", true, (x) => setRun(f.name, x >= 1 ? { state: "read", sent: 1 } : { sent: x }));
        if (!mine()) return;
        // a .zip package comes back as the documents inside it
        const good = got.documents.filter((d) => d.ok).length;
        const skipped = got.documents.filter((d) => d.skipped).length;
        const failed = got.documents.length - good - skipped;
        const pkg = got.documents.length > 1 || (got.documents[0] && got.documents[0].name !== f.name);
        const inside = [`${good} of ${got.documents.length} files inside read`, skipped ? `${skipped} skipped (no text)` : "",
          failed ? `${failed} could not be read` : ""].filter(Boolean).join(", ") + ". ";
        if (good) {
          readable += 1;
          setRun(f.name, { state: "done", found: (pkg ? inside : "") + describe(got) });
        } else if (!failed && skipped) setRun(f.name, { state: "skip", found: pkg ? inside + "None of them holds text." : got.documents[0]?.error ?? "" });
        else setRun(f.name, { state: "bad", found: (pkg && got.documents.length > 1 ? inside : "") + (got.documents.find((d) => !d.ok && !d.skipped)?.error || "The file could not be read.") });
      } catch (e) {
        if (!mine()) return;
        setRun(f.name, { state: "bad", found: errText(e) });
      }
    }
    if (!mine()) return;
    if (readable === 0) { setScanErr("None of the documents could be read."); setReqPhase("add"); return; }
    // all files together: counts add up across documents, and the AI reads the sentences
    let result: RequirementScan | null = null;
    let ai: AiRun["state"] = "skipped";
    try {
      const quick = await ecuSelectClient.scanRequirements(files, ecu?.name ?? "", true);
      if (!mine()) return;
      result = quick;
      setAiRun({ state: "now", started: Date.now() });
      try {
        const full = await ecuSelectClient.scanRequirements(files, ecu?.name ?? "");
        if (!mine()) return;
        if (full.provider.startsWith("openai")) { result = { ...full, applications: full.applications?.length ? full.applications : quick.applications }; ai = "done"; }
      } catch { ai = "failed"; }
    } catch (e) {
      if (mine()) { setScanErr(errText(e)); setReqPhase("add"); }
      return;
    }
    if (!mine() || !result) return;
    setAiRun({ state: ai, started: 0 });
    setTook(Date.now() - t0);
    setNetPick((cur) => defaultNodes(result!.networks ?? [], cur));
    setAnalysis(result);
    setStageKeys((k) => ({ ...k, analysed: docsKeyOf(files) }));
    setReqPhase("result");
  };

  /** A created project: the server analyses its imported documents (AI extraction and classification). */
  const serverKey = (docs: EcuDocument[]) => docsKeyOf(docs.map((d) => ({ name: d.filename, size: d.sizeBytes, lastModified: d.version })));
  const loadServerDocs = async (): Promise<EcuDocument[] | null> => {
    const pid = existing?.projectId;
    if (!pid) return null;
    const docs = await documentClient.list(pid).catch(() => null);
    if (docs) setServerDocs(docs);
    return docs;
  };
  const reAnalyseServer = async () => {
    const pid = existing?.projectId;
    if (!pid || serverRun) return;
    setServerRun(true);
    setScanErr("");
    try {
      await analysisClient.analyze(pid);
      const docs = await loadServerDocs();
      if (docs) setStageKeys((k) => ({ ...k, analysed: serverKey(docs) }));
    } catch (e) { setScanErr(errText(e)); } finally { setServerRun(false); }
  };

  /** The network and diagnostic databases among the requirement documents are attached to the buses of the
   *  Networks step, where the engineer only confirms them. Nothing the engineer already chose is replaced. */
  const takeNetworkFiles = async (reqDocs: File[] = inScope) => {
    const kindOf = (n: string) => (/\.k?dbc$/i.test(n) ? "dbc" : /\.k?ldf$/i.test(n) ? "ldf" : /\.(cdd|kdd)$/i.test(n) ? "cdd" : "");
    let found: { file: File; kind: string; kbit: string }[] = reqDocs.filter((f) => kindOf(f.name)).map((f) => ({ file: f, kind: kindOf(f.name), kbit: "" }));
    if (reqDocs.some((f) => /\.(zip|tar|tgz|gz|7z)$/i.test(f.name))) {
      try {
        const got = await ecuSelectClient.networkFiles(reqDocs);
        found = got.map((d) => {
          const bin = atob(d.content), bytes = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
          return { file: reqDocs.find((f) => f.name === d.name) ?? new File([bytes], d.name), kind: d.kind, kbit: d.kbit };
        });
      } catch { /* the files given directly are still used */ }
    }
    const of = (k: string) => found.filter((f) => f.kind === k);
    const dbcs = of("dbc"), ldfs = of("ldf"), diags = of("cdd");
    if (!found.length || dbc.length || ldf.length || cdd.length) return;
    const label = (n: string) => n.replace(/\.[a-z]+$/i, "").replace(/[_-]+/g, " ").trim();
    const isDiag = (n: string) => /diag|uds|obd/i.test(n);
    setReq((r) => (r ? { ...r, can: Math.max(r.can, dbcs.length), lin: Math.max(r.lin, ldfs.length) } : r));
    setCan((list) => resize(list, Math.max(list.length, dbcs.length), newCan).map((c, i) => (dbcs[i] ? {
      ...c, name: label(dbcs[i].file.name), protocol: isDiag(dbcs[i].file.name) ? "Diagnostics (UDS)" : "Application",
      bitrate: CAN_BITRATES.find((b) => b.startsWith(`${dbcs[i].kbit} `)) ?? c.bitrate } : c)));
    setLin((list) => resize(list, Math.max(list.length, ldfs.length), newLin).map((l, i) => (ldfs[i] ? { ...l, name: label(ldfs[i].file.name) } : l)));
    setDbc(dbcs.map((d, i) => ({ file: d.file, channel: `CAN${i}` })));
    setLdf(ldfs.map((d, i) => ({ file: d.file, channel: `LIN${i}` })));
    const diagBus = Math.max(0, dbcs.findIndex((d) => isDiag(d.file.name)));
    setCdd(diags.map((d) => ({ file: d.file, channel: dbcs.length ? `CAN${diagBus}` : "" })));
    setNetFrom({ can: dbcs.length, lin: ldfs.length, diag: diags.length });
    setNetOk(false);
  };

  /** Sync: what the analysis found goes into the setup, and its issues are listed. */
  const applyAnalysis = () => {
    const s = analysis;
    if (!s) return;
    void takeNetworkFiles();
    const typical = ecu && ecu.no !== 0 ? completeRequirement(ecu.requirement) : null;
    setScan(s);
    const base = typical ?? req;
    if (base) {
      const next = withDocs(base, s);
      setReq(next);
      setCan((c) => resize(c, next.can, newCan));
      setLin((l) => resize(l, next.lin, newLin));
    }
    {
      // the documents' functions come first; an AI suggestion that repeats one is dropped
      const fromDocs = docFunctions(s);
      // nothing is ticked for the engineer: a function already ticked stays ticked
      setFns((cur) => [...fromDocs.map((text) => ({ text, on: cur.some((f) => f.on && sameFn(f.text, text)), src: "doc" as const })),
        ...cur.filter((f) => f.src !== "doc" && !fromDocs.some((t) => sameFn(t, f.text)))]);
    }
    const nets = choicesOf(s.networks ?? [], netPick);
    setNetChoices(nets);
    // a re-sync keeps the responses given to the issues it finds again
    const same = (i: RequirementIssue) => `${i.title}|${i.file ?? ""}|${i.feature ?? ""}`;
    const was = new Map(issues.map((i) => [same(i), i]));
    setIssues(buildIssues(s, aiRun.state === "failed", nets).map((i) => {
      const o = was.get(same(i));
      return o && o.status !== "open" ? { ...i, status: o.status, response: o.response } : i;
    }));
    // what changed against the last sync: kept work downstream is only to be reviewed where this flags it
    const before = scanRef.current?.signals ?? [];
    if (scanRef.current) {
      const a = new Set(before.map((x) => x.name)), b = new Set((s.signals ?? []).map((x) => x.name));
      const added = [...b].filter((x) => !a.has(x)), removed = [...a].filter((x) => !b.has(x));
      setSyncChanges(added.length || removed.length
        ? `Since the last sync: ${[added.length && `${added.length} signal${added.length === 1 ? "" : "s"} added (${added.slice(0, 6).join(", ")}${added.length > 6 ? " …" : ""})`,
          removed.length && `${removed.length} removed (${removed.slice(0, 6).join(", ")}${removed.length > 6 ? " …" : ""})`].filter(Boolean).join(", ")}. Review them on HW Signals.`
        : "Since the last sync: no signal added or removed.");
    } else setSyncChanges("");
    setSyncedDocs(docsKey(inScope));
    setStageKeys((k) => ({ ...k, synced: k.analysed }));
    setReqPhase("issues");
  };

  const pickEcu = (e: CatalogEcu) => {
    if (e.no === ecuNo) return;
    setCustom(null);
    setCustomOpen(false);
    setEcuNo(e.no);
    const start = withDocs(completeRequirement(e.requirement), scan);
    setReq(start);
    setCan(resize([], start.can, newCan));
    setLin(resize([], start.lin, newLin));
    setEdits({});
    setChoice(null);
    setLaterPick(null);
    setConfirmed(false);
    setFns([]);
    void suggest(e.no);
  };

  /** Pick an ECU from a search result, wherever it lives, and show it. */
  const jumpToEcu = (e: CatalogEcu) => {
    setDomain(e.category);
    pickEcu(e);
    setDomainQuery("");
    setEcuQuery("");
    setStep(steps.indexOf("ecu"));
  };

  const setCount = (key: keyof IoRequirement, n: number) => {
    if (!req) return;
    const v = Math.max(0, Math.min(40, Math.floor(n) || 0));
    setReq({ ...req, [key]: v });
    if (key === "can") setCan((list) => resize(list, v, newCan));
    if (key === "lin") setLin((list) => resize(list, v, newLin));
  };

  const cap = (key: string): number | null => {
    if (!variant || boardOpen) return null;      // no board yet: nothing to count against
    const have = variant.resources[key] ?? 0;
    return key === "pwmOut" && !variant.pwmDedicated ? Math.max(0, have - (req?.hbridge ?? 0)) : have;
  };

  const editPin = (key: string, patch: PinEdit) =>
    setEdits((m) => ({ ...m, [key]: { ...m[key], ...patch } }));

  const selectFromStage = (key: string) => {
    setSelectedKey(key);
    if (stepId === "pins")
      document.getElementById(`pinrow-${key}`)?.scrollIntoView?.({ block: "center", behavior: "smooth" });
  };

  /** The hardware the System Engineering stages worked out, as the project keeps it (Review and Done save it). */
  const hardwareOut = () => ({
    domain, functions: fns.filter((f) => f.on && f.text.trim()).map((f) => f.text.trim()),
    canChannels: can, linChannels: lin, pins: toPinSetup(pins),
    peripherals: toPeripheralSetup(periph, variant?.peripherals ?? []),
    // editing keeps the deviations accepted when the project was made
    deviations: editing ? (existing?.selection?.hardware.deviations ?? []) : deviations,
    notConsidered: editing ? (existing?.selection?.hardware.notConsidered ?? []) : notConsidered,
    // the board's crystal: the engineer's entry, else what the HSIS states (the clock plan starts from it)
    ...crystalOf(),
    // the finalized hardware signals with their requirement, for checking the configuration later
    signals: editing ? applyMerges(existing?.selection?.hardware.signals ?? [], merges)
      : docSignals.filter((s) => isHardware(s) && !notConsidered.includes(s.name)),
    issues,
    networkNodes: editing ? (existing?.selection?.hardware.networkNodes ?? []) : netChoices,
    boardMode: boardAnswer || (boardFixed ? "fixed" : "decide"),
  });

  const finish = async () => {
    if (!ecu || !req || !variantId) return;
    setSaving(true);
    setError(null);
    try {
      let extra: File[] = [];
      if (!editing && (docItems.length || ecuNotes.length)) {
        try { extra = newDocs ? newDocs.map((d) => d.file) : await makeDocs(); } catch { extra = []; }
      }
      const out = await onFinish({
        name: name.trim(), ecuNo: ecu.no, requirement: req, variantId,
        hardware: hardwareOut(),
        custom: ecu.no === 0 ? custom : null,
        setup: editing ? null : setup,
        dbc: editing ? [] : [...busFiles(dbc, req.can), ...busFiles(ldf, req.lin), ...diagFiles(cdd, req.can), ...otherFiles],
        // going back after the project was created and creating again: only what is new is imported
        docs: editing ? [] : [...inScope, ...extra].filter((f) => !sentDocs.current.has(docKey(f))),
        projectId: createdId ?? undefined,
        keepFiles: editing || !createdId ? undefined
          : [...busFiles(dbc, req.can), ...busFiles(ldf, req.lin), ...diagFiles(cdd, req.can), ...otherFiles].map((d) => d.file.name)
            .concat(reqDocs.map((f) => f.name).filter((n) => /\.(dbc|kdbc|ldf|kldf)$/i.test(n))),
      });
      if (out && typeof out === "object") {
        for (const f of [...reqDocs, ...extra]) sentDocs.current.add(docKey(f));
        if (out.projectId) setCreatedId(out.projectId);
        setMade(true);
        confirmSteps(steps.slice(0, steps.indexOf("review") + 1));
        clearDraft();
        setOutcome(out); setCodeReady(false); setSaving(false);
      }
    } catch (e) {
      // the project itself may exist already: the next try updates it instead of making a second one
      const made = (e as { projectId?: string })?.projectId;
      if (made) setCreatedId(made);
      setError(errText(e));
      setSaving(false);
    }
  };

  /** System architecture's Done (KARNEX, 2026-12-08): saves what System Engineering worked out (signals, pins,
   * features; in a project being set up also its in-scope specification files) to the project, so Baseline can
   * freeze it; marks System architecture approved and opens Baseline. The set-up of a new project goes on (its
   * later steps are in their own areas). */
  const approveArch = async () => {
    if (!ecu || !req || !variantId || !ready.fns || saving || stages.sysconfig.state !== "done") return;
    setSaving(true);
    setError(null);
    try {
      if (editing) {
        await onFinish({ name: name.trim(), ecuNo: ecu.no, requirement: req, variantId, hardware: hardwareOut(),
          custom: ecu.no === 0 ? custom : null, setup: null, dbc: [], docs: [], projectId: existing?.projectId });
      } else {
        const pid = createdId;
        if (!pid) throw new Error("The project is not created yet: finish Project setup first.");
        await ecuSelectClient.confirm(pid, ecu.no, req, variantId, hardwareOut(), ecu.no === 0 ? custom : null);
        // the server keeps one copy per content (a file sent again is recognised) and a new version per name
        const docs = inScope.filter((f) => !sentDocs.current.has(docKey(f)));
        for (let i = 0; i < docs.length; i += 25) await documentClient.upload(pid, docs.slice(i, i + 25));
        for (const f of docs) sentDocs.current.add(docKey(f));
      }
      confirmSteps(["fns"]);
      setStageKeys((k) => ({ ...k, arch: archKey }));
      setBlTick((t) => t + 1);
      setSaving(false);
      onDone?.("baseline");
    } catch (e) {
      setError(errText(e));
      setSaving(false);
    }
  };

  // ---- the System Engineering stages (sysStages.ts): every stage's state from what was done and for which input ----
  const inScope = reqDocs.filter((f) => !specObsolete.includes(f.name));
  const runFor = new Map(runs.filter((r) => r.key).map((r) => [r.key!, r]));
  const syncedSet = new Set((stageKeys.synced ?? "").split("\n"));
  const specRows: SpecRow[] = editing
    ? (serverDocs ?? []).map((d) => {
      const analysedNow = !!stageKeys.analysed && stageKeys.analysed === serverKey(serverDocs ?? []);
      const status: SpecRow["status"] = d.status === "error" ? "bad" : analysedNow ? (d.unitCount ? "analysed" : "notext") : "new";
      return { name: d.filename, size: d.sizeBytes, status, earlier: Math.max(0, d.version - 1), removable: false,
        found: d.unreadableNote ?? (d.status === "extracted" ? `${d.unitCount} part${d.unitCount === 1 ? "" : "s"} read` : ""),
        synced: analysedNow && stageKeys.synced === stageKeys.analysed };
    })
    : reqDocs.map((f) => {
      const run = runFor.get(fileKey(f));
      const seen = runs.some((r) => r.name === f.name) || (specHistory[f.name]?.length ?? 0) > 0;
      const status: SpecRow["status"] = specObsolete.includes(f.name) ? "obsolete"
        : run?.state === "done" ? "analysed" : run?.state === "skip" ? "notext" : run?.state === "bad" ? "bad" : seen ? "changed" : "new";
      return { name: f.name, size: f.size, status, earlier: specHistory[f.name]?.length ?? 0, found: run?.found ?? "",
        synced: syncedSet.has(fileKey(f)), removable: !seen };
    });
  const nFiles = editing ? serverDocs?.length ?? 0 : inScope.length;
  const hwMergeKey = fingerprint({ synced: stageKeys.synced ?? "", merges, sigNames });
  const hwPinKey = fingerprint({ m: hwMergeKey, sig: sigChoices.map, edits, busPick, variantId, notConsidered });
  const archKey = fingerprint({ p: hwPinKey, fns: fns.filter((f) => f.on && f.text.trim()).map((f) => f.text.trim()), fnEdits, ecuNotes });
  // the latest System Engineering baseline, for "approved in which baseline" (KARNEX, 2026-12-08)
  const [blState, setBlState] = useState<BaselineState | null>(null);
  const [blTick, setBlTick] = useState(0);
  const blProject = editing ? existing?.projectId ?? null : createdId;
  const blLatest = blState?.draftChangedSinceLatest
    ? blState.baselines.find((b) => b.id === blState.draftChangedSinceLatest!.since) ?? null : null;
  const blFacts = !blState ? undefined
    : blLatest ? { label: blLatest.label, changed: !!blState.draftChangedSinceLatest?.any } : null;
  const stages = stageStates({
    files: { inScope: nFiles, obsolete: editing ? 0 : reqDocs.length - inScope.length,
      analysed: specRows.filter((r) => r.status === "analysed" || r.status === "notext" || r.status === "bad").length },
    docsKey: editing ? serverKey(serverDocs ?? []) : docsKeyOf(inScope),
    analysing: (editing ? serverRun : reqPhase === "run")
      ? { done: editing ? 0 : runs.filter((r) => r.state === "done" || r.state === "bad" || r.state === "skip").length, total: editing ? nFiles : runs.length } : null,
    syncing: reqPhase === "sync",
    issues: { total: issues.length, open: issues.filter((x) => x.status === "open").length },
    hwMergeKey, hwPinKey, archKey,
    hwStarted: merges.length > 0 || Object.keys(sigChoices.map).length > 0,
    functions: fns.filter((f) => f.on && f.text.trim()).length,
    keys: stageKeys,
    baseline: blFacts,
  });
  // the network files among the specifications are attached to the buses under the file list as soon as they are
  // added (the networks are filled in while collecting, KARNEX 2026-12-08); nothing the engineer chose is replaced
  const scopeKey = docsKeyOf(inScope);
  useEffect(() => {
    if (editing || !filesBack || !req || !inScope.length) return;
    void takeNetworkFiles(inScope);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scopeKey, filesBack, !!req]);
  const syncItems = editing ? (serverDocs ?? []).map((d) => d.filename) : [...inScope.map((f) => f.name), ...syncExtras];
  const nodesOpen = editing ? 0 : (analysis?.networks ?? []).filter((d) => !netPick[netKey(d)]).length;
  const openIssues = issues.filter((x) => x.status === "open").length;
  const stagesKey = JSON.stringify(stages);
  useEffect(() => {
    if (!blProject) return;
    let alive = true;
    baselinesClient.get(blProject).then((st) => { if (alive) setBlState(st); }).catch(() => undefined);
    return () => { alive = false; };
  }, [blProject, stepId, blTick, inline?.area]);
  useEffect(() => { if (stagesLoaded) inline?.onStages?.(stages); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [stagesKey, stagesLoaded]);
  // a created project keeps its stage keys on the server; a project being set up keeps them with its draft too, and
  // both send the states there so the progress and the Baseline gate read the same (app/services/syseng_stages.py)
  const stagesProject = editing ? existing?.projectId ?? null : createdId;
  // (a saved project's pins and board are known only once its board match is back: the keys are worked out then)
  const seedReady = !existing?.selection || !!variantId;
  useEffect(() => {
    if (!editing || !existing?.projectId || !seedReady) return;
    let alive = true;
    void Promise.all([sysStagesClient.get(existing.projectId).catch(() => null), loadServerDocs()]).then(([rec, docs]) => {
      if (!alive) return;
      if (rec?.keys && Object.keys(rec.keys).length) {
        setStageKeys(rec.keys);
        if (rec.issues) setIssues(rec.issues);
      } else if (docs) {
        // a project made before the stages: what it saved was analysed, synced and finalized as it is now
        const analysed = docs.length && docs.every((d) => d.status !== "imported") ? serverKey(docs) : undefined;
        const merged = fingerprint({ synced: analysed ?? "", merges, sigNames });
        const pinned = fingerprint({ m: merged, sig: sigChoices.map, edits, busPick, variantId, notConsidered });
        const sel = existing?.selection;
        setStageKeys(sel ? {
          analysed, synced: analysed, merged, pinned,
          arch: fingerprint({ p: pinned, fns: fns.filter((f) => f.on && f.text.trim()).map((f) => f.text.trim()), fnEdits, ecuNotes }),
        } : { analysed, synced: analysed });
      }
      setStagesLoaded(true);
    });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing, existing?.projectId, seedReady]);
  const stagesSent = useRef("");
  useEffect(() => {
    if (!stagesLoaded || !stagesProject) return;
    const rec = { keys: stageKeys, stages, ...(editing ? { issues } : {}) };
    const text = JSON.stringify(rec);
    if (text === stagesSent.current) return;
    const t = setTimeout(() => { stagesSent.current = text; void sysStagesClient.save(stagesProject, rec).catch(() => { stagesSent.current = ""; }); }, 600);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stagesLoaded, stagesProject, stagesKey, JSON.stringify(stageKeys), editing ? JSON.stringify(issues) : ""]);
  // a created project's documents are added on the older Requirements screen: read them again on its stages
  useEffect(() => { if (editing && (stepId === "analyse" || stepId === "sync")) void loadServerDocs(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [editing, stepId]);
  // "Analysis" pressed where the wizard is not shown (the older Requirements screen of a created project)
  const startRef = useRef<() => void>(() => undefined);
  startRef.current = () => { if (editing) void reAnalyseServer(); else void startAnalysis(false); };
  useEffect(() => onStageAction(() => startRef.current()), []);
  /** Collect's Analysis button: new and changed files are analysed, and the Analysis stage opens. */
  const goAnalysis = () => {
    confirmSteps(["reqs"]);
    if (nFiles > 0 && stages.analysis.state !== "done" && reqPhase !== "run") void startAnalysis(false);
    // every file obsolete now: nothing is analysed any more; the work after it is kept, to be reviewed again
    if (nFiles === 0 && stageKeys.analysed) setStageKeys((k) => ({ ...k, analysed: "", synced: "" }));
    setStep(steps.indexOf("analyse"));
  };
  /** Analysis's Sync All: the Sync stage opens and its animation runs. */
  const syncAll = () => {
    confirmSteps(["analyse"]);
    setReqPhase("sync");
    setStep(steps.indexOf("sync"));
  };

  const ready: Record<StepId, boolean> = {
    // without the folder options (older backend) only the name is asked
    name: name.trim().length > 0 && (!!inline || !options || pathCheck?.ok === true),
    domain: !!domain,
    ecu: !!ecu,
    fns: !!ecu && fns.some((f) => f.on && f.text.trim()),
    // no documents: nothing to analyse; with documents: analysed and synced first
    // Collect: the networks under the files checked; Analysis and Sync: done for the files as they are now
    reqs: !!ecu && !!req && (!netFrom || netOk),
    analyse: nFiles === 0 ? !(editing ? serverRun : reqPhase === "run") : stages.analysis.state === "done",
    sync: nFiles === 0 || stages.sync.state === "done",
    // the later steps need the ECU only: a fixed board still to be picked is asked on the board step (its Continue)
    // and again on Connector mapping ("Which board?"), never by holding back Specifications, Analysis or Sync
    board: !!ecu,
    io: !!req && hwPending === 0,
    net: !!req && (!netFrom || netOk),
    pins: !!variant && !pending && unconfirmed === 0,
    tools: !!variant && crystalOk,
    tests: !!variant && !!ecu,
    review: !!variant && !!ecu,
    ide: true,
  };
  // The viewer beside the form (board, pin map, functions, flow) shows only when it has something for this step
  // (engineer, 2026-12-07: "comes only when it is needed"); otherwise the form takes the full width.
  // board views from Inputs and outputs on (as the viewer offers them), function views once functions are ticked
  const hwNow = editing || steps.indexOf(stepId) >= steps.indexOf("io");
  const boardSteps: StepId[] = ["board", "io", "net", "pins", "tools", "review"];
  const fnSteps: StepId[] = ["ecu", "fns", "reqs", "io", "board", "net", "pins", "tools", "review"];
  // Project configuration → Project setup (the ECU and the board question) and Collect system specifications (the
  // board question, the specification files and the networks) show their own content only: no viewer beside them
  // (KARNEX, 2026-12-09: "Why it showing Right side window with TAB functions, Flow Diagram and Flow charts", "We
  // wanted here only the specification … list and network details", "Keep Hardware Board under the Collection
  // System Specification")
  const noViewer = inline?.area === "setup" || inline?.area === "specs";
  const stageHas = !noViewer && ((hwNow && boardSteps.includes(stepId) && (!!variant || !!req)) || (fnSteps.includes(stepId) && fnApps.length > 0));
  const showStage = !wide && stageHas && !viewerOff;
  // the domain comes from the pop-up; a different one starts the ECU and its functions again, as on the Domain step
  useEffect(() => {
    const d = inline?.domain;
    if (!d || !d.value || d.value === domain) return;
    if (d.own && !ownDomains.includes(d.value)) setOwnDomains([...ownDomains, d.value]);
    setDomain(d.value); setEcuNo(null); setReq(null); setFns([]); setCustom(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inline?.domain]);
  useEffect(() => { inline?.onDomain?.(domain); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [domain]);
  const factNets = [
    can.length ? (can.some((c) => c.canFd) ? "CAN FD" : "CAN") : "",
    lin.length ? "LIN" : "", req?.flexray ? "FlexRay" : "", req?.ethernet ? "Ethernet" : "",
  ].filter(Boolean);
  const facts: SetupFacts = {
    domain, ecu: ecu?.name ?? "", ecuAbbr: ecu?.abbr ?? "", mcu: variant?.mcu ?? "",
    networks: req ? factNets : [], folder: pathCheck?.projectDir || setup.location.replace(/^browser:/, ""),
  };
  const factsKey = JSON.stringify(facts);
  useEffect(() => { inline?.onFacts?.(facts); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [factsKey]);
  const readyKey = JSON.stringify(ready);
  useEffect(() => { inline?.onReady?.(ready); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [readyKey]);
  // done = confirmed and still holding (a new domain or ECU clears what followed); name and domain come from New
  // project and its pop-up, the ECU is confirmed by picking it in Project setup
  const doneNow = steps.filter((x) => ready[x] && (doneSteps.includes(x) || x === "name" || x === "domain" || x === "ecu"));
  const doneKey = doneNow.join();
  useEffect(() => { inline?.onConfirmed?.(doneNow); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [doneKey]);
  // the IDE step works on the created project: it opens once Review has created it
  /** The steps a step waits for. The one-window set-up walks them in order; in a project's areas a step outside
   *  System Engineering (K-Stack and IDE, Test specification, Build) waits for the ECU only, never for the System
   *  Engineering steps (KARNEX, 2026-12-09: V&V → Test specification said "This needs Hardware board to be filled in
   *  first"). Review, which creates the project from the whole set-up, keeps the order. */
  const needsOf = (i: number): StepId[] => {
    const own = inline ? OWN_NEEDS[steps[i]] : undefined;
    return own ? own.filter((x) => steps.includes(x)) : steps.slice(0, i);
  };
  const canGo = (i: number) => needsOf(i).every((s) => ready[s]) && (steps[i] !== "ide" || (made && !!createdId));
  // leaving the wizard happens only on the engineer's click (Close / Go to Dashboard), never by itself
  const leave = (tab?: string) => (onDone ? onDone(tab) : onCancel());
  const next = () => {
    if (!ready[stepId] || step >= steps.length - 1) return;
    confirmSteps([stepId]);
    // what each stage was confirmed for: a later change upstream sends it back to Pending (sysStages.ts)
    if (stepId === "io") setStageKeys((k) => ({ ...k, merged: hwMergeKey }));
    if (stepId === "pins") setStageKeys((k) => ({ ...k, merged: k.merged ?? hwMergeKey, pinned: hwPinKey }));
    if (stepId === "fns") setStageKeys((k) => ({ ...k, arch: archKey }));
    setStep(step + 1);
  };
  // leaving the board step locks it again (Continue saved it; another step means the edit was left)
  useEffect(() => { if (stepId !== "board") setBoardEdit(false); }, [stepId]);

  // ---- step bodies ----
  // what the test specification is written from: the features as reviewed, the finalized H/W signals,
  // the pin mapping (HSIS) and the network scan (message of a signal its description does not name)
  const testBody = useMemo(() => ({
    features: fnApps.map((a) => {
      const doc = (scan?.applications ?? []).find((x) => x.name.trim().toLowerCase() === a.name.trim().toLowerCase());
      return {
        name: a.name, document: a.document || doc?.document || "", asil: doc?.asil ?? "", requirements: doc?.requirements ?? 0,
        inputs: a.inputs.map((x) => ({ name: x.name, via: x.via, info: x.info ?? "" })),
        outputs: a.outputs.map((x) => ({ name: x.name, via: x.via, info: x.info ?? "" })),
        states: a.states ?? [], transitions: a.transitions ?? [],
      };
    }),
    signals: docSignals.filter((x) => isHardware(x) && !notConsidered.includes(x.name)),
    pins: toPinSetup(pins),
    networks: (scan?.networks ?? []).map((d) => ({ document: d.document, bus: d.bus, signals: d.signals })),
  }), [fnApps, scan, docSignals, notConsidered, pins]);
  const testSource = useMemo(() => ({ kind: "draft" as const, body: testBody }), [testBody]);

  // "Which networks does it connect to?": under the specification files while a project is set up (KARNEX,
  // 2026-12-08: filled in while collecting, part of what is analysed), a step of its own in a created project
  const netSection = () => (
req && (
          <>
            <h2 className="wiz__q">Which networks does it connect to?</h2>
            <p className="wiz__help">Set how many buses are wired and how each one runs.</p>

            {netFrom && !editing && (
              <div className={`wiz__fit ${netOk ? "wiz__fit--full" : "wiz__fit--partial"} wiz__netfrom`} role="group" aria-label="Networks from your requirement documents">
                <p>
                  Taken from your requirement documents: {[netFrom.can && `${netFrom.can} CAN database${netFrom.can === 1 ? "" : "s"}`,
                    netFrom.lin && `${netFrom.lin} LIN description${netFrom.lin === 1 ? "" : "s"}`,
                    netFrom.diag && `${netFrom.diag} diagnostic file${netFrom.diag === 1 ? "" : "s"}`].filter(Boolean).join(", ")}.
                  Each one is attached to a bus below, with the bus named after its file. Check the bus, the bit rate and what it is used for.
                </p>
                <label className="wiz__check">
                  <input type="checkbox" checked={netOk} onChange={(e) => setNetOk(e.target.checked)} />
                  I have checked the networks and their files
                </label>
              </div>
            )}
            <div className="wiz__section">
              <Counter kind="can" help="CAN buses wired to this ECU" value={req.can} cap={cap("can")} onChange={(n) => setCount("can", n)} />
              {can.map((c, i) => (
                <fieldset key={i} className="wiz__bus" style={{ borderLeftColor: KIND.can.color }}>
                  <legend>CAN {i}</legend>
                  <label className="wiz__f"><span>Name</span>
                    <input className="wiz__input" value={c.name} onChange={(e) => setCan(can.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} />
                  </label>
                  <label className="wiz__f"><span>Bit rate</span>
                    <select className="wiz__input" value={c.bitrate} onChange={(e) => setCan(can.map((x, j) => (j === i ? { ...x, bitrate: e.target.value } : x)))}>
                      {CAN_BITRATES.map((b) => <option key={b}>{b}</option>)}
                    </select>
                  </label>
                  <label className="wiz__f"><span>Used for</span>
                    <select className="wiz__input" value={c.protocol} onChange={(e) => setCan(can.map((x, j) => (j === i ? { ...x, protocol: e.target.value } : x)))}>
                      {CAN_PROTOCOLS.map((b) => <option key={b}>{b}</option>)}
                    </select>
                  </label>
                  <label className="wiz__check">
                    <input type="checkbox" checked={c.canFd} onChange={(e) => setCan(can.map((x, j) => (j === i ? { ...x, canFd: e.target.checked } : x)))} />
                    CAN FD
                  </label>
                  <label className="wiz__check">
                    <input type="checkbox" checked={c.terminated} onChange={(e) => setCan(can.map((x, j) => (j === i ? { ...x, terminated: e.target.checked } : x)))} />
                    120 Ω termination in this ECU
                  </label>
                  {!editing && <BusFile files={dbc} onFiles={setDbc} channel={`CAN${i}`} busLabel={`CAN ${i}`} ext="dbc" />}
                </fieldset>
              ))}
            </div>

            {!editing && (
              <div className="wiz__section">
                <h3 className="wiz__h3">CDD or KDD file for diagnostics</h3>
                <p className="wiz__hint">The diagnostic description of this ECU, for the diagnostic modules (Dcm, Dem). Choose the CAN bus the diagnostics run on.</p>
                <DbcPicker files={cdd} onFiles={setCdd} canNames={can.map((c) => c.name)} ext="cdd" bus="CAN" shared />
              </div>
            )}

            <div className="wiz__section">
              <Counter kind="lin" help="LIN buses wired to this ECU" value={req.lin} cap={cap("lin")} onChange={(n) => setCount("lin", n)} />
              {lin.map((c, i) => (
                <fieldset key={i} className="wiz__bus" style={{ borderLeftColor: KIND.lin.color }}>
                  <legend>LIN {i}</legend>
                  <label className="wiz__f"><span>Name</span>
                    <input className="wiz__input" value={c.name} onChange={(e) => setLin(lin.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} />
                  </label>
                  <label className="wiz__f"><span>This ECU is</span>
                    <select className="wiz__input" value={c.role} onChange={(e) => setLin(lin.map((x, j) => (j === i ? { ...x, role: e.target.value } : x)))}>
                      <option>Master</option><option>Slave</option>
                    </select>
                  </label>
                  <label className="wiz__f"><span>Bit rate</span>
                    <select className="wiz__input" value={c.bitrate} onChange={(e) => setLin(lin.map((x, j) => (j === i ? { ...x, bitrate: e.target.value } : x)))}>
                      {LIN_BITRATES.map((b) => <option key={b}>{b}</option>)}
                    </select>
                  </label>
                  <label className="wiz__f"><span>Other nodes</span>
                    <input className="wiz__input" type="number" min={0} max={16} value={c.nodes} onChange={(e) => setLin(lin.map((x, j) => (j === i ? { ...x, nodes: Math.max(0, Math.min(16, Number(e.target.value) || 0)) } : x)))} />
                  </label>
                  {!editing && <BusFile files={ldf} onFiles={setLdf} channel={`LIN${i}`} busLabel={`LIN ${i}`} ext="ldf" />}
                </fieldset>
              ))}
              {!editing && req.lin === 0 && <p className="wiz__hint">Add a LIN bus to attach its LDF file.</p>}
            </div>

            {!editing && (
              <div className="wiz__section">
                <h3 className="wiz__h3">Other input files</h3>
                <p className="wiz__hint">Any other file K-Stack needs, for example ARXML. Every file you add here is copied to the K-Stack Input folder.</p>
                <DbcPicker files={otherFiles} onFiles={setOtherFiles} canNames={[]} ext="any" bus="" />
              </div>
            )}

            <div className="wiz__section">
              <h3 className="wiz__h3">Other networks</h3>
              {(["ethernet", "flexray", "kline"] as const).map((k) => (
                <label key={k} className="wiz__check wiz__check--row">
                  <input type="checkbox" checked={req[k] > 0} onChange={(e) => setCount(k, e.target.checked ? 1 : 0)} />
                  <span>{KIND[k].label}</span>
                  <span className="wiz__hint">Only on the High variant</span>
                </label>
              ))}
            </div>
            {pending ? <BoardFit result={result} /> : <FitNote result={result} variant={variant} choice={choice && choice !== result?.recommendedVariantId ? choice : null} />}
          </>
        ));

  const body = () => {
    switch (stepId) {
      case "name":
        return (
          <>
            <h2 className="wiz__q">What is this project called?</h2>
            <p className="wiz__help">Name it and say where it is stored. K-Stack and the IDE are chosen once the Open ECU is configured.</p>
            <label className="wiz__f wiz__f--name">
              <span>Project name</span>
              <input
                className="wiz__input wiz__input--lg"
                aria-label="Project name"
                autoFocus
                maxLength={120}
                placeholder="Air ABS for the 16-tonne truck"
                value={name}
                onChange={(e) => setName(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && next()}
              />
            </label>
            {options && (
              <ProjectSetupFields
                name={name}
                choice={setup}
                onChoice={setSetup}
                options={options}
                onCheck={setPathCheck}
                section="folder"
              />
            )}
            {!editing && (
              <fieldset className="wiz__agent">
                <legend>AI agent</legend>
                <AgentModelField value={agentModel} onChange={setAgentModel} />
              </fieldset>
            )}
          </>
        );

      case "domain": {
        const q = domainQuery.trim();
        const hits = q ? catalog.filter((e) => ecuMatches(e, q)) : [];
        const shown = q
          ? domains.filter((d) => d.name.toLowerCase().includes(q.toLowerCase()) || hits.some((e) => e.category === d.name))
          : domains;
        return (
          <>
            <h2 className="wiz__q">Which vehicle domain is this ECU in?</h2>
            <p className="wiz__help">Pick a domain, or search for the ECU by name and go straight to it.</p>
            <input
              className="wiz__input wiz__search"
              type="search"
              aria-label="Search domains and ECUs"
              placeholder="Search domains and ECUs, for example ABS, cluster or gateway"
              value={domainQuery}
              onChange={(e) => setDomainQuery(e.target.value)}
            />
            {!q && !editing && suggested.length > 0 && (
              <div className="wiz__suggest">
                <div className="wiz__suggest-head">
                  <h3 className="wiz__h3">Suggested for “{name.trim()}”</h3>
                  <span className="wiz__hint">{suggestedBy === "openai" ? "AI suggestion" : "From the project name"}</span>
                </div>
                <div className="wiz__suggest-list">
                  {suggested.map((sg) => (
                    <button
                      key={sg.domain}
                      className={`wiz__sugg ${domain === sg.domain ? "is-on" : ""}`}
                      aria-pressed={domain === sg.domain}
                      onClick={() => {
                        if (domain !== sg.domain) { setDomain(sg.domain); setEcuNo(null); setReq(null); setFns([]); setCustom(null); }
                      }}
                      onDoubleClick={() => setStep(steps.indexOf("ecu"))}
                    >
                      <span>{sg.domain}</span>
                      {sg.reason && <small>{sg.reason}</small>}
                    </button>
                  ))}
                </div>
              </div>
            )}
            {q && shown.length === 0 && hits.length === 0 && (
              <p className="wiz__empty">Nothing matches “{q}”. Try an ECU name such as ABS, or a domain such as body.</p>
            )}
            {hits.length > 0 && (
              <div className="wiz__section">
                <h3 className="wiz__h3">ECUs matching “{q}”</h3>
                <ul className="wiz__ecus" aria-label="Matching ECUs">
                  {hits.slice(0, 12).map((e) => (
                    <li key={e.no}>
                      <button className="wiz__ecu" onClick={() => jumpToEcu(e)}>
                        <span className="wiz__ecu-name">{e.name}</span>
                        <span className="wiz__ecu-fn">{e.category}</span>
                      </button>
                    </li>
                  ))}
                </ul>
                {hits.length > 12 && <p className="wiz__hint">{hits.length - 12} more. Keep typing to narrow the list.</p>}
              </div>
            )}
            {shown.length > 0 && q && <h3 className="wiz__h3 wiz__h3--gap">Domains</h3>}
            <div className="wiz__domains" role="radiogroup" aria-label="Vehicle domain">
              {shown.map((d) => {
                const n = hits.filter((e) => e.category === d.name).length;
                return (
                  <button
                    key={d.name}
                    role="radio"
                    aria-checked={domain === d.name}
                    className={`wiz__domain ${domain === d.name ? "is-on" : ""}`}
                    onClick={() => {
                      if (domain !== d.name) { setDomain(d.name); if (ecu && ecu.category !== d.name) { setEcuNo(null); setReq(null); setFns([]); setCustom(null); } }
                    }}
                    onDoubleClick={() => { setDomain(d.name); setStep(steps.indexOf("ecu")); }}
                  >
                    <span className="wiz__domain-name">{d.name}</span>
                    <span className="wiz__domain-eg">
                      {q && n > 0
                        ? `${n} matching ECU${n > 1 ? "s" : ""}`
                        : d.ecus.slice(0, 3).map((e) => e.abbr ?? e.name.replace(/ (ECU|Module|Control Module)$/, "")).join(", ") +
                          (d.ecus.length > 3 ? ` and ${d.ecus.length - 3} more` : "")}
                    </span>
                  </button>
                );
              })}
              {!q && ownDomains.map((d) => (
                <button
                  key={d}
                  role="radio"
                  aria-checked={domain === d}
                  className={`wiz__domain ${domain === d ? "is-on" : ""}`}
                  onClick={() => { if (domain !== d) { setDomain(d); setEcuNo(null); setReq(null); setFns([]); setCustom(null); } }}
                  onDoubleClick={() => { setDomain(d); setStep(steps.indexOf("ecu")); }}
                >
                  <span className="wiz__domain-name">{d}</span>
                  <span className="wiz__domain-eg">Your own domain</span>
                </button>
              ))}
            </div>
            <form className="wiz__own" onSubmit={(e) => { e.preventDefault(); addOwnDomain(); }}>
              <input
                className="wiz__input"
                aria-label="Add your own domain"
                placeholder="Domain not listed? Type your own"
                maxLength={60}
                value={newDomain}
                onChange={(e) => setNewDomain(e.target.value)}
              />
              <button className="btn btn--sm" type="submit" disabled={!newDomain.trim()}>Add domain</button>
            </form>
          </>
        );
      }

      // One screen each, in this order: the ECU, then its functions, then the board.
      case "ecu":
      case "fns":
      case "board": {
        const q = ecuQuery.trim();
        const here = (domains.find((d) => d.name === domain)?.ecus ?? []).filter((e) => ecuMatches(e, q));
        const elsewhere = q ? catalog.filter((e) => e.category !== domain && ecuMatches(e, q)) : [];
        return (
          <>
            {stepId === "ecu" && (<>
            <h2 className="wiz__q">Which ECU?</h2>
            <p className="wiz__help">{domain}</p>
            {(isOwnDomain || customOpen || ecuNo === 0) && (
              <div className="wiz__section wiz__custom">
                <h3 className="wiz__h3">{isOwnDomain ? `Describe the ECU in ${domain}` : "Describe your ECU"}</h3>
                <label className="wiz__f"><span>ECU name</span>
                  <input className="wiz__input" aria-label="ECU name" maxLength={80} placeholder="Tipper control unit" value={customName} onChange={(e) => setCustomName(e.target.value)} />
                </label>
                <label className="wiz__f"><span>What it does (optional)</span>
                  <input className="wiz__input" aria-label="What the ECU does" maxLength={200} placeholder="Raises and lowers the tipper body" value={customFn} onChange={(e) => setCustomFn(e.target.value)} />
                </label>
                <div>
                  <button className="btn btn--sm btn--primary" disabled={!customName.trim()} onClick={useCustomEcu}>
                    {ecuNo === 0 && custom ? "Update ECU" : "Use this ECU"}
                  </button>
                  {ecuNo === 0 && custom && <span className="wiz__hint"> Using “{custom.name}”. Its requirement documents come next.</span>}
                </div>
              </div>
            )}
            {!isOwnDomain && (
            <input
              className="wiz__input wiz__search"
              type="search"
              aria-label="Search ECUs"
              placeholder="Search ECUs in this domain or any other"
              value={ecuQuery}
              onChange={(e) => setEcuQuery(e.target.value)}
            />
            )}
            {isOwnDomain ? null : here.length > 0 ? (
              <ul className="wiz__ecus" role="radiogroup" aria-label="ECU">
                {here.map((e) => (
                  <li key={e.no}>
                    <button
                      role="radio"
                      aria-checked={ecuNo === e.no}
                      className={`wiz__ecu ${ecuNo === e.no ? "is-on" : ""}`}
                      onClick={() => pickEcu(e)}
                    >
                      <span className="wiz__ecu-name">{e.name}</span>
                      <span className="wiz__ecu-fn">{e.primaryFunction}</span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="wiz__empty wiz__empty--gap">No ECU in this domain matches “{q}”.</p>
            )}
            {!isOwnDomain && !customOpen && ecuNo !== 0 && (
              <p className="wiz__hint">
                <button className="wiz__linkbtn" onClick={() => setCustomOpen(true)}>My ECU is not in this list</button>
              </p>
            )}
            {elsewhere.length > 0 && (
              <div className="wiz__section">
                <h3 className="wiz__h3">In other domains</h3>
                <ul className="wiz__ecus" aria-label="ECUs in other domains">
                  {elsewhere.slice(0, 8).map((e) => (
                    <li key={e.no}>
                      <button className="wiz__ecu" onClick={() => jumpToEcu(e)}>
                        <span className="wiz__ecu-name">{e.name}</span>
                        <span className="wiz__ecu-fn">{e.category}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}


            </>)}
            {stepId === "fns" && ecu && (<>
            {/* approved, and in which baseline; changed since: which baseline it was approved in (KARNEX, 2026-12-08) */}
            {stages.sysarch.state === "done" ? (
              <p className={`spec__approved${blFacts?.changed ? " is-next" : ""}`} role="status" aria-label="Approval">
                ✓ {blFacts === undefined ? "System architecture approved" : stages.sysarch.text}
                {blLatest && !blFacts?.changed && <span className="spec__blstate"> · {blWord(blLatest)}</span>}
              </p>
            ) : blLatest ? (
              <p className="spec__approved is-changed" role="status" aria-label="Approval">
                Approved in {blLatest.label} ({blWord(blLatest)}) · new changes in progress. Press Done to approve them.
              </p>
            ) : null}
            <div className="wiz__tabs" role="tablist" aria-label="System architecture">
              <button type="button" role="tab" aria-selected={archTab === "features"} className={archTab === "features" ? "is-on" : ""} onClick={() => setArchTab("features")}>
                Features
              </button>
              <button type="button" role="tab" aria-selected={archTab === "overview"} className={archTab === "overview" ? "is-on" : ""} onClick={() => setArchTab("overview")}>
                System architecture overview
              </button>
            </div>
            {archTab === "overview" ? (
              <SystemOverview ecuName={ecu.abbr ?? ecu.name} projectName={name.trim() || ecu.name}
                version={!blLatest ? "Draft, not in a baseline"
                  : blFacts?.changed || stages.sysarch.state !== "done" ? `Based on ${blLatest.label}, with changes not yet in a baseline`
                    : `${blLatest.label} · ${blWord(blLatest)}`}
                apps={(() => {
                  // each hardwired signal with the connector pin the HW Signals stage gave it
                  const at = new Map(pins.filter((p) => p.used && p.label).map((p) => [slugName(p.label), `${p.connector}-${p.pin}`]));
                  const pinOf = (x: AppSignal): AppSignal => (x.via === "hw" && !x.pin && at.has(slugName(x.name)) ? { ...x, pin: at.get(slugName(x.name)) } : x);
                  return fnApps.map((a) => ({ ...a, inputs: a.inputs.map(pinOf), outputs: a.outputs.map(pinOf) }));
                })()}
                wired={(() => {
                  // every hardwired signal of HW Signals, with the pin it was mapped to
                  const at = new Map(pins.filter((p) => p.used && p.label).map((p) => [slugName(p.label), `${p.connector}-${p.pin}`]));
                  const hw = docSignals.filter(isHardware).map((x) => ({ s: x, a: { name: x.name, via: "hw" as const, kind: x.kind, pin: at.get(slugName(x.name)) } }));
                  return { inputs: hw.filter((h) => directionOf(h.s) === "in").map((h) => h.a), outputs: hw.filter((h) => directionOf(h.s) === "out").map((h) => h.a) };
                })()}
                buses={[...can.map((c, i) => ({ name: c.name || `CAN${i}`, kind: "CAN" as const })), ...lin.map((l, i) => ({ name: l.name || `LIN${i}`, kind: "LIN" as const }))]} />
            ) : (<>
            <h2 className="wiz__q">What should the {ecu.abbr ?? ecu.name} do?</h2>
            <p className="wiz__help">
              {fns.some((f) => f.on && f.text.trim()) ? "" : "Nothing is ticked yet. "}Tick the features this ECU needs, change their wording, or add your own. The diagrams on the
              right show only the ticked features: each one alone or all together, as blocks, a flow diagram and a flow chart.
            </p>
            </>)}
            </>)}
            {stepId === "fns" && ecu && archTab === "features" && (() => {
              const row = (f: Fn) => {
                const i = fns.indexOf(f);
                return (
                  <li key={i} className={`wiz__fn ${f.on ? "" : "is-off"}`}>
                    <input type="checkbox" aria-label={`Include ${f.text}`} checked={f.on}
                      onChange={(e) => setFns(fns.map((x, j) => (j === i ? { ...x, on: e.target.checked } : x)))} />
                    <input className="wiz__fn-text" aria-label={`Function ${i + 1}`} value={f.text}
                      onFocus={() => { if (f.on) { setFnFocus(f.text.trim()); if (!["fnflow", "fnblock", "fnchart"].includes(view)) setView("fnflow"); } }}
                      onChange={(e) => setFns(fns.map((x, j) => (j === i ? { ...x, text: e.target.value } : x)))} />
                    {f.src === "own" && <span className="wiz__fn-tag">added by you</span>}
                    <button className="wiz__fn-x" aria-label={`Remove ${f.text}`} onClick={() => setFns(fns.filter((_, j) => j !== i))}>×</button>
                  </li>
                );
              };
              const all = (list: Fn[], on: boolean) => setFns(fns.map((x) => (list.includes(x) ? { ...x, on } : x)));
              const ticks = (list: Fn[], what: string) => list.length > 1 && (
                <span className="wiz__fn-all">
                  <button type="button" className="wiz__linkbtn" aria-label={`Tick all ${what}`} onClick={() => all(list, true)}>Tick all</button>
                  <button type="button" className="wiz__linkbtn" aria-label={`Untick all ${what}`} onClick={() => all(list, false)}>Untick all</button>
                </span>
              );
              const doc = fns.filter((f) => f.src === "doc" || f.src === "own");
              const ai = fns.filter((f) => f.src === "ai");
              const saved = fns.filter((f) => f.src === "saved");
              const docCount = fns.filter((f) => f.src === "doc").length;
              return (<>
                {saved.length > 0 && (
                  <section className="wiz__section wiz__fncard" aria-label="Saved functions">
                    <div className="wiz__section-head"><h3 className="wiz__h3">Saved with this project</h3>{ticks(saved, "saved functions")}</div>
                    <ul className="wiz__fns">{saved.map(row)}</ul>
                  </section>
                )}
                <section className="wiz__section wiz__fncard wiz__fncard--doc" aria-label="Functions from your requirement documents">
                  <div className="wiz__section-head">
                    <h3 className="wiz__h3">From your requirement documents</h3>
                    {ticks(doc, "functions from the documents")}
                  </div>
                  <p className="wiz__source">
                    {!scan ? "No requirement documents were analysed. Add them on the Requirements step, or add the functions yourself below."
                      : docCount ? `${docCount} function${docCount === 1 ? "" : "s"} named in the documents you synced.`
                      : "The documents you synced name no functions. Add them yourself below, or take the AI suggestions."}
                    {scan && docCount > 0 && (<>{" "}<button className="wiz__linkbtn" onClick={() => setStep(steps.indexOf("reqs"))}>Change the documents</button></>)}
                  </p>
                  {doc.length > 0 && <ul className="wiz__fns">{doc.map(row)}</ul>}
                  <form className="wiz__addfn" onSubmit={(e) => {
                    e.preventDefault();
                    if (newFn.trim()) { setFns([...fns, { text: newFn.trim(), on: true, src: "own" }]); setNewFn(""); }
                  }}>
                    <input className="wiz__input" aria-label="Add a function" placeholder="Add your own function" value={newFn} onChange={(e) => setNewFn(e.target.value)} />
                    <button className="btn" type="submit" disabled={!newFn.trim()}>Add</button>
                  </form>
                </section>
                <section className="wiz__section wiz__fncard wiz__fncard--ai" aria-label="AI suggestions">
                  <div className="wiz__section-head">
                    <h3 className="wiz__h3">AI suggestions</h3>
                    <span className="wiz__fn-headr">
                      {ticks(ai, "AI suggestions")}
                      <button className="btn btn--sm" disabled={fnBusy} onClick={() => void suggest(ecu.no)}>{fnBusy ? "Asking…" : "Suggest again"}</button>
                    </span>
                  </div>
                  <p className="wiz__source">
                    {fnBusy ? "Asking the AI for typical functions…" : fnSource === "saved" ? "Typical functions of this ECU." : fnSource}
                    {!fnBusy && docCount > 0 && ai.length > 0 && `${fnSource && !/[.]$/.test(fnSource) ? "." : ""} Typical functions of this ECU; those already in your documents are not repeated.`}
                  </p>
                  {ai.length > 0 ? <ul className="wiz__fns">{ai.map(row)}</ul>
                    : !fnBusy && <p className="wiz__hint">No suggestions{docCount ? " beyond the documents' functions" : ""}. Press Suggest again to ask.</p>}
                </section>
                {(() => {
                  const mine = fns.filter((f) => f.on && f.src !== "doc" && !(scan?.applications ?? []).some((a) => sameFn(a.name, f.text)));
                  if (editing || !mine.length) return null;
                  const state = (f: Fn) => fnIo[slugName(f.text)];
                  const waiting = mine.filter((f) => state(f) === "loading" || state(f) === undefined).length;
                  const fresh = additions.reduce((n, a) => n + [...a.inputs, ...a.outputs].filter((x) => x.source === "ai").length, 0);
                  const reused = additions.reduce((n, a) => n + [...a.inputs, ...a.outputs].filter((x) => x.source === "document").length, 0);
                  const none = mine.filter((f) => { const s = state(f); return s === "failed" || (typeof s === "object" && s.inputs.length + s.outputs.length === 0); });
                  return (
                    <section className="wiz__section wiz__fncard" aria-label="Added functions">
                      <h3 className="wiz__h3">Functions that are not in your documents</h3>
                      <p className="wiz__source" role="status">
                        {waiting ? `Working out the inputs and outputs of ${waiting} function${waiting === 1 ? "" : "s"}…`
                          : `${additions.length} of ${mine.length} ticked function${mine.length === 1 ? "" : "s"} got inputs and outputs: ${reused} signal${reused === 1 ? "" : "s"} taken from your documents as they are, ${fresh} new.`}
                        {!waiting && none.length > 0 && ` No inputs or outputs could be worked out for: ${none.map((f) => f.text).join(", ")}.`}
                      </p>
                      {additions.length > 0 && (<>
                        <p className="wiz__hint">
                          Your documents are not changed. The additions are written into new documents (a specification per added function, and an
                          &ldquo;_updated&rdquo; copy of a workbook with the new signals appended), which are added to the project next to the originals.
                        </p>
                        {docsBlock(waiting > 0)}
                      </>)}
                    </section>
                  );
                })()}
                {!editing && (
                  <section className="wiz__section wiz__fncard" aria-label="Additional requirements">
                    <h3 className="wiz__h3">Additional requirements</h3>
                    <p className="wiz__hint">
                      A precondition, a limit, a timing or anything else the documents do not say. Choose the function it belongs to, or the whole ECU.
                    </p>
                    <div className="wiz__addreq">
                      <select className="wiz__input" aria-label="Requirement is for" value={fnApps.some((a) => a.id === reqDraft.target) ? reqDraft.target : ""}
                        onChange={(e) => setReqDraft({ ...reqDraft, target: e.target.value })}>
                        <option value="">Whole ECU</option>
                        {fnApps.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                      </select>
                      <textarea className="wiz__input" aria-label="Requirement text" rows={2} value={reqDraft.text} onChange={(e) => setReqDraft({ ...reqDraft, text: e.target.value })}
                        placeholder="For example: torque is only requested when the brake is released and the side stand is up." />
                      <button type="button" className="btn btn--sm" disabled={!reqDraft.text.trim()}
                        onClick={() => { addRequirement(fnApps.some((a) => a.id === reqDraft.target) ? reqDraft.target : "", reqDraft.text); setReqDraft({ ...reqDraft, text: "" }); }}>
                        Add requirement
                      </button>
                    </div>
                    {(ecuNotes.length > 0 || fnApps.some((a) => a.extra?.length)) && (
                      <ul className="wiz__reqlist" aria-label="Requirements you added">
                        {ecuNotes.map((x, i) => (
                          <li key={`e${i}`}><span><strong>Whole ECU:</strong> {x}</span>
                            <button type="button" className="wiz__linkbtn" aria-label={`Remove requirement: ${x}`} onClick={() => { setEcuNotes(ecuNotes.filter((_, j) => j !== i)); setNewDocs(null); }}>Remove</button></li>
                        ))}
                        {fnApps.flatMap((a) => (a.extra ?? []).map((x, i) => (
                          <li key={`${a.id}-${i}`}><span><strong>{a.name}:</strong> {x}</span>
                            <button type="button" className="wiz__linkbtn" onClick={() => setFnEditing({ id: a.id })}>Edit</button></li>
                        )))}
                      </ul>
                    )}
                  </section>
                )}
                {!editing && (Object.keys(fnEdits).length > 0 || ecuNotes.length > 0) && (() => {
                  const list = Object.values(fnEdits);
                  const n = list.reduce((sum, e) => sum + e.log.length, 0) + ecuNotes.length;
                  return (
                    <section className="wiz__section wiz__fncard" aria-label="Reviewer changes">
                      <h3 className="wiz__h3">Your corrections</h3>
                      <p className="wiz__source" role="status">
                        {n} change{n === 1 ? "" : "s"} saved{list.length ? ` in ${list.length} function${list.length === 1 ? "" : "s"}` : ""}. The diagrams, the flow charts and the project data use them.
                        {newDocs ? " The AI Studio documents below include them." : " The AI Studio documents do not include them yet."}
                      </p>
                      <ul className="wiz__edits">
                        {list.map((e) => (
                          <li key={e.base.name}>
                            <details>
                              <summary>{e.base.name}: {e.log.length} change{e.log.length === 1 ? "" : "s"}</summary>
                              <ul>{e.log.map((l, i) => <li key={i}>{l}</li>)}</ul>
                            </details>
                            <button type="button" className="wiz__linkbtn" onClick={() => {
                              setFnEdits((cur) => { const next = { ...cur }; delete next[slugName(e.base.name)]; return next; });
                              setNewDocs(null); setEditMsg(`The corrections to ${e.base.name} were undone: it is as the analysis found it.`);
                            }}>Undo these corrections</button>
                          </li>
                        ))}
                      </ul>
                      <p className="wiz__hint">
                        Your original documents are never changed. The corrections go into the documents AI Studio writes: a reviewed specification per
                        corrected function with a change record, and the &ldquo;_updated&rdquo; workbook copy for added signals.
                      </p>
                      {docsBlock(false, true)}
                    </section>
                  );
                })()}
              </>);
            })()}
            {stepId === "board" && ecu && boardLocked && (<>
            <h2 className="wiz__q">Hardware board</h2>
            <p className="wiz__help">Saved for the {ecu.abbr ?? ecu.name}. It is the same in Project setup and in Collect system specifications.</p>
            <section className="wiz__locked" aria-label="Saved hardware board">
              <dl className="wiz__review">
                <dt>Board fixed?</dt>
                <dd>{boardFixed ? "Yes, the board is fixed" : "No, decide from the system specification"}</dd>
                <dt>Board</dt>
                <dd>
                  {boardFixed
                    ? <>{(shownBoard ? boardVariant?.name : null) ?? (editing ? existing?.selection?.variantName : null) ?? "Not chosen yet"}{shownBoard && variantId && isCustomBoard(variantId) ? " (from your HSIS)" : ""}</>
                    : "Picked or designed in Hardware Design → Hardware architecture"}
                </dd>
                {boardFixed && shownBoard && (boardVariant?.mcu || existing?.selection?.mcu) && <><dt>MCU</dt><dd>{boardVariant?.mcu || existing?.selection?.mcu}</dd></>}
                {boardFixed && shownBoard && variantId && schematicOf(variantId) && <><dt>Schematic</dt><dd>{schematicOf(variantId)}</dd></>}
              </dl>
              <button type="button" className="btn btn--sm" onClick={() => setBoardEdit(true)}>Edit</button>
            </section>
            </>)}
            {stepId === "board" && ecu && !boardLocked && (<>
            {boardSaved && <p className="wiz__hint wiz__editing" role="status">Editing the saved board. Continue saves the change.</p>}
            <h2 className="wiz__q">Is the hardware board already fixed?</h2>
            <p className="wiz__help">For the {ecu.abbr ?? ecu.name}</p>
            <div className="wiz__section">
              <div className="wiz__boards" role="radiogroup" aria-label="Is the hardware board already fixed?">
                <label className={`wiz__boardopt ${boardFixed ? "is-on" : ""}`}>
                  <input type="radio" name="board-fixed" checked={boardFixed} onChange={() => answerBoard("fixed")} />
                  <span className="wiz__boardopt-name">Yes, the board is fixed</span>
                  <span className="wiz__boardopt-why">An existing board such as KARNEX Open ECU TC4D7-High, or a board from its HSIS document. Its pins and functions are checked against the H/W signals.</span>
                </label>
                <label className={`wiz__boardopt ${!boardFixed ? "is-on" : ""}`}>
                  <input type="radio" name="board-fixed" checked={!boardFixed} onChange={() => answerBoard("decide")} />
                  <span className="wiz__boardopt-name">No, decide from the system specification</span>
                  <span className="wiz__boardopt-why">Hardware Design picks an existing board or designs a new one from the finalized H/W signals and networks.</span>
                </label>
              </div>
              {!boardFixed && (
                <p className="wiz__hint">
                  No board now. After Analysis finalizes the H/W signals and the networks, Hardware Design → Hardware architecture picks
                  an existing board or designs a new one.{" "}
                  {editing ? "The project keeps its current board until then." : "Connector and pins open once a board is known; you can also confirm one there."}
                </p>
              )}
            </div>
            {(result?.matches ?? []).length === 0 && <p className="wiz__empty wiz__empty--gap">The boards are being matched to this ECU…</p>}
            </>)}
            {stepId === "board" && ecu && !boardLocked && boardFixed && (result?.matches ?? []).length > 0 && (
            <div className="wiz__section">
              <h3 className="wiz__h3">Board</h3>
              {/* the requirements are not known yet: a plain list, no recommendation, no fit or shortfall (KARNEX, 2026-12-08 20:36) */}
              <p className="wiz__hint">
                Pick the board this ECU is built on. The requirements are not known yet, so no board is recommended here;
                its inputs, outputs and networks are compared with the H/W signals later, in HW Signals.
              </p>
              <div className="wiz__boards" role="radiogroup" aria-label="Karnex board">
                {(result?.matches ?? []).map((m) => (
                  <label key={m.variantId} className={`wiz__boardopt ${boardPick === m.variantId ? "is-on" : ""} ${m.status === "not_applicable" ? "is-na" : ""}`}>
                    <input
                      type="radio"
                      name="board"
                      disabled={m.status === "not_applicable"}
                      checked={boardPick === m.variantId}
                      onChange={() => {
                        // from one board to another: asked first; the first pick is taken as it is
                        if (boardPick && boardPick !== m.variantId) setBoardSwap({ from: boardPick, to: m.variantId });
                        else pickBoard(m.variantId);
                      }}
                    />
                    <span className="wiz__boardopt-name">
                      {m.variantName}
                      {isCustomBoard(m.variantId) && <span className="wiz__boardopt-tag">from your HSIS</span>}
                      {schematicOf(m.variantId) && <span className="wiz__boardopt-tag">schematic: {schematicOf(m.variantId)}</span>}
                    </span>
                    <span className="wiz__boardopt-why">
                      {m.status === "not_applicable" ? m.reason : boardSummary(variants.find((v) => v.id === m.variantId), m.mcu)}
                      {isCustomBoard(m.variantId) && !editing && (
                        <>
                          {" "}
                          <button type="button" className="wiz__linkbtn" onClick={(e) => { e.preventDefault(); void removeBoard(m.variantId); }}>
                            Remove this board
                          </button>
                        </>
                      )}
                    </span>
                  </label>
                ))}
              </div>
              {/* the crystal and the MCU peripherals are K-Stack inputs: asked on the K-Stack and IDE step (KARNEX, 2026-12-08) */}
              <HsisBoard onAdded={(id) => boardAdded(id, true)} />
            </div>
            )}
          </>
        );
      }

      case "reqs":
        return (
          <SpecFiles rows={specRows} onAdd={addSpecs} onNewVersion={newSpecVersion} onObsolete={setObsolete}
            onRemove={(n) => changeDocs(reqDocs.filter((x) => x.name !== n))}
            note={(made || !!outcome) ? (
              <p className="wiz__hint" role="note">
                The project exists already. New and changed files are imported with "Update project" on the last step (a changed file as a new version).
              </p>
            ) : undefined}>
            {req && <div className="spec__nets">{netSection()}</div>}
          </SpecFiles>
        );

      case "analyse":
        return (
          <AnalysisScreen rows={specRows} running={editing ? serverRun : reqPhase === "run"} runs={runs} ai={aiRun}
            onStop={() => { ++scanRun.current; setReqPhase(analysis ? "result" : "add"); }}
            onReAnalyse={() => void (editing ? reAnalyseServer() : startAnalysis(true))}
            info={stages.analysis} scan={editing ? null : analysis} nodes={netPick} onNode={(k, v) => setNetPick((cur) => ({ ...cur, [k]: v }))}
            error={scanErr} />
        );

      case "sync":
        return (
          <SyncScreen info={stages.sync} syncing={reqPhase === "sync"} items={syncItems}
            onSynced={editing ? () => { setStageKeys((k) => ({ ...k, synced: k.analysed })); setReqPhase("issues"); } : applyAnalysis}
            onReSync={() => setReqPhase("sync")} canSync={stages.analysis.state === "done" && nodesOpen === 0}
            issues={issues} onIssues={setIssues} scan={editing ? null : scan} runs={runs} took={took} ai={aiRun}
            files={editing ? [] : inScope} ecuName={ecu?.name ?? ""} changes={editing ? undefined : syncChanges} />
        );

      case "io":
        return req && (
          <>
            <h2 className="wiz__q">{showHw ? "Finalize the hardware signals" : "How many inputs and outputs?"}</h2>
            {hwRaw.length > 0 && (
              <div className="wiz__tabs" role="tablist" aria-label="Inputs and outputs">
                <button type="button" role="tab" aria-selected={ioTab === "signals"} className={ioTab === "signals" ? "is-on" : ""} onClick={() => setIoTab("signals")}>
                  H/W Signals ({hwRaw.length})
                </button>
                <button type="button" role="tab" aria-selected={ioTab === "counts"} className={ioTab === "counts" ? "is-on" : ""} onClick={() => setIoTab("counts")}>
                  Counts
                </button>
              </div>
            )}
            {showHw ? (
              <>
                <p className="wiz__help">
                  The documents name some wires more than once. Mark the duplicates of each signal, give the group one name and merge it.
                  The pin counts follow the merged list.
                </p>
                <HwSignals signals={hwRaw} merges={merges} onMerges={setMerges} links={hwLinks} onLinks={setHwLinks} resources={boardOpen ? null : variant?.resources ?? null}
                  boardName={variant?.name ?? "the board"}
                  onUseCounts={(c) => { setReq({ ...req, ...c }); setIoTab("counts"); }} />
              </>
            ) : (
            <>
            <p className="wiz__help">
              Filled in with typical values for the {ecu?.abbr ?? ecu?.name}. Change any count and the board on the right follows.
            </p>
            <div className="wiz__section">
              <h3 className="wiz__h3">Inputs</h3>
              <Counter kind="di" help="Switches, contacts, status lines" value={req.di} cap={cap("di")} onChange={(n) => setCount("di", n)} />
              <Counter kind="ai" help="Sensors read as a voltage or resistance" value={req.ai} cap={cap("ai")} onChange={(n) => setCount("ai", n)} />
              {(req.wss > 0 || (variant?.resources.wss ?? 0) > 0 || ecu?.requirement.wss) ? (
                <Counter kind="wss" help="Inductive wheel-speed sensors" value={req.wss} cap={cap("wss")} onChange={(n) => setCount("wss", n)} />
              ) : null}
            </div>
            <div className="wiz__section">
              <h3 className="wiz__h3">Digital outputs</h3>
              <Counter kind="hsOut" help="Switch the load to battery" value={req.hsOut} cap={cap("hsOut")} onChange={(n) => setCount("hsOut", n)} />
              <Counter kind="lsOut" help="Switch the load to ground" value={req.lsOut} cap={cap("lsOut")} onChange={(n) => setCount("lsOut", n)} />
              <Counter kind="hbridge" help="Drive a DC motor in both directions" value={req.hbridge} cap={cap("hbridge")} onChange={(n) => setCount("hbridge", n)} />
            </div>
            <div className="wiz__section">
              <h3 className="wiz__h3">Analog outputs</h3>
              <Counter kind="pwmOut" help={variant?.pwmDedicated ? "PWM outputs with pins of their own" : "Delivered as PWM on a spare motor driver"} value={req.pwmOut} cap={cap("pwmOut")} onChange={(n) => setCount("pwmOut", n)} />
            </div>
            {ecu && (
              <button className="btn btn--sm" onClick={() => { setReq({ ...req, ...pick(ecu.requirement, ["di", "ai", "wss", "hsOut", "lsOut", "hbridge", "pwmOut"]) }); }}>
                Reset to typical values
              </button>
            )}
            <p className="wiz__hint">MCU peripherals (SPI, I2C, timers) and the crystal are K-Stack inputs: they are asked on the K-Stack and IDE step.</p>
            {boardOpen ? <BoardFit result={result} /> : <FitNote result={result} variant={variant} choice={choice && choice !== result?.recommendedVariantId ? choice : null} />}
            </>
            )}
            {createdId && <RequiredModulesPanel projectId={createdId} wizard />}
          </>
        );

      case "net":
        return netSection();

      case "pins":
        return (
          <>
            {pending && result ? (() => {
              // the board was left open: choose it now, from the inputs, outputs and networks entered
              const picked = pendingBoard && result.matches.some((m) => m.variantId === pendingBoard && m.status !== "not_applicable")
                ? pendingBoard : result.recommendedVariantId;
              return (
                <>
                  <h2 className="wiz__q">Which board?</h2>
                  <p className="wiz__help">Checked against the inputs, outputs and networks you entered. Confirm the board, then name the pins.</p>
                  <p className="wiz__hint">The board was not fixed: Hardware Design → Hardware architecture can pick an existing board or design a new one from these signals. Confirm the board here once it is known.</p>
                  <div className="wiz__boards" role="radiogroup" aria-label="Confirm the Karnex board">
                    {result.matches.map((m) => (
                      <label key={m.variantId} className={`wiz__boardopt ${picked === m.variantId ? "is-on" : ""} ${m.status === "not_applicable" ? "is-na" : ""}`}>
                        <input type="radio" name="board-confirm" disabled={m.status === "not_applicable"} checked={picked === m.variantId}
                          onChange={() => setPendingBoard(m.variantId)} />
                        <span className="wiz__boardopt-name">
                          {m.variantName}{m.recommended ? " (best fit)" : ""}
                          {isCustomBoard(m.variantId) && <span className="wiz__boardopt-tag">from your HSIS</span>}
                        </span>
                        <span className="wiz__boardopt-why">
                          {m.status === "partial" ? `Short on: ${m.gaps.join("; ")}`
                            : m.status === "external" && m.externalNeeds.length ? `${m.reason} Off-board: ${m.externalNeeds.join("; ")}` : m.reason}
                        </span>
                      </label>
                    ))}
                  </div>
                  <HsisBoard onAdded={(id) => boardAdded(id, false)} />
                  {designCard(false)}
                  {result.matches.find((m) => m.variantId === picked)?.status === "partial" && (
                    <p className="wiz__fit wiz__fit--partial" role="status">
                      No board covers everything. What this board is short on has to be added off-board or reduced in the earlier steps.
                    </p>
                  )}
                  <button className="btn btn--primary" disabled={!picked}
                    onClick={() => { setChoice(picked); setConfirmed(true); setPendingBoard(null); }}>
                    Use this board
                  </button>
                </>
              );
            })() : (
            <>
            <h2 className="wiz__q">What is wired to each pin?</h2>
            <p className="wiz__help">
              {proposals.length
                ? "The signals your documents name are placed first; the rest of each count takes pins in board order. "
                : "Pins are taken in board order. "}
              Name each signal and say what is connected; click a pin on the right to find its row.
            </p>
            {variant && (
              <p className="wiz__hint">
                Board: {variant.name}.{" "}
                <button className="wiz__linkbtn" onClick={() => {
                  if (confirmed) { setConfirmed(false); setChoice(null); setLaterPick(true); } else setStep(steps.indexOf("ecu"));
                }}>Change the board</button>
              </p>
            )}

            {variant && (proposals.length > 0 || busRows.length > 0) && (
              <PinMapping variant={variant} proposals={proposals} buses={busRows} pins={pins} typed={sigNames} onChoose={chooseSignal}
                onConfirmAll={confirmAllSignals} onRename={(id, n) => setSigNames((cur) => ({ ...cur, [id]: n }))}
                onBus={pickBus} onBusName={nameBus} />
            )}
            {unconfirmed > 0 && (
              <p className="wiz__fit wiz__fit--partial" role="status">
                Decide the {unconfirmed} open signal{unconfirmed === 1 ? "" : "s"} above to continue: confirm the pin, or choose Do not consider.
              </p>
            )}

            {(variant?.connectors ?? []).map((c) => {
              const rows = channels.filter((ch) => ch.connector === c.id);
              return (
                <div className="wiz__section" key={c.id}>
                  <h3 className="wiz__h3">{c.id}, {c.title.toLowerCase()}</h3>
                  {rows.length === 0 ? (
                    <p className="wiz__empty">Nothing is wired to this connector yet.</p>
                  ) : (
                    <table className="wiz__pins">
                      <thead>
                        <tr><th>Pin</th><th>Board signal</th><th>Your signal name</th><th>Connected to</th></tr>
                      </thead>
                      <tbody>
                        {rows.map((ch) => (
                          <tr
                            key={ch.key}
                            id={`pinrow-${ch.key}`}
                            className={selectedKey === ch.key ? "is-selected" : ""}
                            onFocus={() => setSelectedKey(ch.key)}
                            onMouseEnter={() => setSelectedKey(ch.key)}
                          >
                            <td className="wiz__pins-pin">{ch.pins.join(" / ")}</td>
                            <td>
                              <span className="wiz__swatch" style={{ background: KIND[ch.kind].color }} />
                              {ch.boardSignals.length > 1 ? ch.boardSignals.join(" / ") : ch.boardSignals[0]}
                              <span className="wiz__kind">{KIND[ch.kind].label}</span>
                            </td>
                            <td>
                              <input
                                className="wiz__input wiz__input--sm"
                                aria-label={`Signal name for ${ch.boardSignals[0]}`}
                                placeholder={ch.boardSignals[0]}
                                value={pinEdits[ch.key]?.label ?? ""}
                                onChange={(e) => editPin(ch.key, { label: e.target.value })}
                              />
                            </td>
                            <td>
                              {KIND[ch.kind].options.length > 0 ? (
                                <select
                                  className="wiz__input wiz__input--sm"
                                  aria-label={`Connected to ${ch.boardSignals[0]}`}
                                  value={ch.option}
                                  onChange={(e) => editPin(ch.key, { option: e.target.value })}
                                >
                                  {KIND[ch.kind].options.map((o) => <option key={o}>{o}</option>)}
                                </select>
                              ) : (
                                <span className="wiz__hint">{ch.kind === "can" || ch.kind === "lin" ? "Set under Networks" : "—"}</span>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
              );
            })}
            </>
            )}
          </>
        );

      case "tools":
        return variant && (
          <>
            <h2 className="wiz__q">Which K-Stack and IDE for this Open ECU?</h2>
            <p className="wiz__help">
              {variant.name} uses the {variant.mcu}. The K-Stack project and the workspace project are created for it.
            </p>
            <ProjectSetupFields
              name={name}
              choice={setup}
              onChoice={(c) => { if (c.platformId !== setup.platformId) setPlatformTouched(true); setSetup(c); }}
              options={options}
              vendor={vendorOf(variant.mcu)}
              mcu={boardVariant?.mcu ?? variant.mcu}
              onOptions={setOptions}
              section="tools"
            />
            {mcuInputs()}
          </>
        );

      case "tests":
        return (
          <>
            <h2 className="wiz__q">Test specification and test scripts</h2>
            <p className="wiz__help">One specification per feature, written from its document, the network databases and the HSIS pin mapping.
              Each test names its signals with their message or pin and values, its pass criteria and the requirement it covers.
              The Python (pytest) and CAPL (CANoe) scripts are in their own tab.</p>
            <TestSpecView source={testSource} projectName={name.trim()} />
          </>
        );
      case "ide":
        return createdId ? (
          <div className="wiz__ide">
            <IdeWorkspacePage key={createdId} project={{ id: createdId, name: name.trim() } as unknown as Project} onOpenTab={(tab) => leave(tab)} />
          </div>
        ) : <p className="wiz__help">Create the project on the Review step first.</p>;
      case "review":
        return ecu && req && variant && (
          <>
            <h2 className="wiz__q">{editing ? "Review the hardware" : "Review and create"}</h2>
            <dl className="wiz__review">
              <dt>Project</dt><dd>{name}</dd>
              <dt>ECU</dt><dd>{ecu.name}<span className="wiz__hint"> in {domain}</span></dd>
              <dt>Functions</dt>
              <dd>{fns.filter((f) => f.on && f.text.trim()).map((f) => f.text).join("; ")}</dd>
              <dt>Inputs</dt>
              <dd>{req.di} digital, {req.ai} analog{req.wss ? `, ${req.wss} wheel-speed` : ""}</dd>
              <dt>Outputs</dt>
              <dd>{req.hsOut} high-side, {req.lsOut} low-side, {req.hbridge} H-bridge, {req.pwmOut} analog (PWM)</dd>
              <dt>Networks</dt>
              <dd>
                {[
                  ...can.map((c) => `${c.name || "CAN"} at ${c.bitrate}${c.canFd ? " FD" : ""}`),
                  ...lin.map((c) => `${c.name || "LIN"} (${c.role.toLowerCase()})`),
                  req.ethernet ? "Ethernet" : "", req.flexray ? "FlexRay" : "", req.kline ? "K-Line" : "",
                ].filter(Boolean).join("; ") || "None"}
              </dd>
              <dt>Board</dt>
              <dd>
                {variant.name}{choice && choice !== result?.recommendedVariantId ? " (chosen manually)" : ""}
                <span className="wiz__hint"> {variant.mcu}{variant.mcuAssumed ? ", part number to be confirmed" : ""}</span>
              </dd>
              <dt>Pins in use</dt><dd>{pins.filter((p) => p.used).length} of {pins.filter((p) => p.kind !== "nc").length}</dd>
              {deviations.length > 0 && (
                <>
                  <dt>Differs from the HSIS</dt>
                  <dd>
                    <ul className="review__devs" aria-label="Pins that differ from the HSIS">
                      {deviations.map((d) => (
                        <li key={d.signal} className={`review__dev review__dev--${d.level}`}>
                          <strong>{d.signal}</strong> on {d.pins.join(" / ")}: {d.level === "mismatch" ? "other function, used anyway." : "check."}
                          <span className="wiz__hint"> {d.note}</span>
                        </li>
                      ))}
                    </ul>
                    <span className="wiz__hint">These are saved with the project and written into its AI_ASSISTANT.md.</span>
                  </dd>
                </>
              )}
              {notConsidered.length > 0 && (
                <>
                  <dt>Not considered</dt>
                  <dd>
                    <span aria-label="Signals not considered">{notConsidered.join(", ")}</span>
                    <span className="wiz__hint"> Named in your documents, left out by you: no pin, no configuration.</span>
                  </dd>
                </>
              )}
              <dt>Peripherals</dt>
              <dd>{toPeripheralSetup(periph, variant.peripherals ?? []).map((p) => `${p.count} × ${p.name}`).join("; ") || "None chosen"}</dd>
              {!editing && options && (
                <>
                  <dt>Stored in</dt><dd><code className="wiz__path">{pathCheck?.projectDir || setup.location.replace(/^browser:/, "")}</code></dd>
                  <dt>Workspace</dt>
                  <dd>
                    {options.platforms.find((p) => p.id === setup.platformId)?.label ?? "No platform chosen"}
                    <span className="wiz__hint"> {setup.workspaceLocation.trim() ? `in ${setup.workspaceLocation}` : "in 03_Workspace"}</span>
                  </dd>
                  <dt>K-Stack</dt>
                  <dd>
                    {setup.kstackExe ? <code className="wiz__path">{setup.kstackExe}</code> : "Not chosen. The project is still created."}
                  </dd>
                  {(setup.workspaceVersion || setup.targetDevice || setup.compiler || setup.compilerVersion || setup.sipPath) && (
                    <>
                      <dt>Tool chain</dt>
                      <dd aria-label="Tool chain">
                        {[
                          setup.targetDevice && `Target ${setup.targetDevice}`,
                          setup.workspaceVersion && `workspace version ${setup.workspaceVersion}`,
                          (setup.compiler || setup.compilerVersion) && `compiler ${[setup.compiler, setup.compilerVersion].filter(Boolean).join(" ")}`,
                        ].filter(Boolean).join("; ")}
                        {setup.sipPath && <span className="wiz__hint"> SIP package: {setup.sipPath}</span>}
                      </dd>
                    </>
                  )}
                  <dt>DBC files</dt>
                  <dd>{busFiles(dbc, req.can).map((d) => `${d.file.name} on ${d.channel}`).join("; ") || "None yet"}</dd>
                  {req.lin > 0 && (
                    <>
                      <dt>LDF files</dt>
                      <dd>{busFiles(ldf, req.lin).map((d) => `${d.file.name} on ${d.channel}`).join("; ") || "None yet"}</dd>
                    </>
                  )}
                  <dt>CDD file</dt>
                  <dd>{diagFiles(cdd, req.can).map((d) => (d.channel ? `${d.file.name} on ${d.channel}` : `${d.file.name}, not tied to a bus`)).join("; ") || "None yet"}</dd>
                  {otherFiles.length > 0 && (
                    <>
                      <dt>Other files</dt>
                      <dd>{otherFiles.map((d) => d.file.name).join("; ")}</dd>
                    </>
                  )}
                </>
              )}
            </dl>
            {/* a created project has no K-Stack and IDE step: its crystal and MCU peripherals are changed here */}
            {editing && mcuInputs()}
            {!editing && options && (
              <p className="wiz__hint">
                Creating the project also creates the K-Stack project with the pin mapping, and the workspace project.
              </p>
            )}
            {match && match.gaps.length > 0 && (
              <div className="wiz__warn">
                <strong>This board is short on:</strong>
                <ul>{match.gaps.map((g) => <li key={g}>{g}</li>)}</ul>
              </div>
            )}
            {match && match.externalNeeds.length > 0 && (
              <div className="wiz__note">
                <strong>Needed off-board:</strong>
                <ul>{match.externalNeeds.map((g) => <li key={g}>{g}</li>)}</ul>
              </div>
            )}
          </>
        );
    }
  };

  const page = (
    <div className={inline ? "wiz wiz--inline" : "wiz"} role={inline ? "region" : "dialog"} aria-modal={inline ? undefined : true}
      aria-label={inline ? STEP_LABEL[stepId] : editing ? "Edit ECU hardware" : "New ECU project"}>
      {!inline && <header className="wiz__top">
        <div className="wiz__title">{editing ? `Hardware for ${existing?.name}` : name.trim() || "New ECU project"}</div>
        <ol className="wiz__steps">
          {steps.map((s, i) => (
            <li key={s}>
              <button
                className={`wiz__step ${i === step ? "is-current" : ""} ${i < step ? "is-done" : ""}`}
                aria-current={i === step ? "step" : undefined}
                title={STEP_LABEL[s]}
                disabled={!canGo(i)}
                onClick={() => { if (outcome && s !== "ide" && s !== "review") { setWizardOpen(true); setOutcome(null); } setStep(i); }}
              >
                <span className="wiz__stepno">{i + 1}</span>
                <span className="wiz__steplabel">{STEP_LABEL[s]}</span>
              </button>
            </li>
          ))}
        </ol>
        <SignedInUser />
        <button className="btn btn--sm" title={!outcome && onKeep && !editing ? "The set-up is kept with the project: open it again from Open existing project" : undefined}
          onClick={outcome ? () => leave() : editing ? onCancel : close}>{outcome ? "Close" : onKeep && !editing && (step > 0 || createdId) ? "Save and close" : "Cancel"}</button>
      </header>}

      <ErrorBoundary what="The setup screen" onClose={onCancel}>
      <div className={`wiz__main ${showStage ? "" : "is-wide"}`}>
        <div className="wiz__form">
          <div className="wiz__body" ref={bodyRef}>
            {loadError ? (
              <div className="wiz__warn">
                {loadError === STALE_BACKEND ? (
                  <>
                    <strong>The backend needs a restart.</strong>
                    <p>{STALE_BACKEND}</p>
                  </>
                ) : (
                  <>
                    <strong>The ECU catalogue could not be loaded.</strong>
                    <p>Check that the ECU Backend window is open and shows no error, then reopen this screen. ({loadError})</p>
                  </>
                )}
              </div>
            ) : outcome && stepId !== "ide" ? (
              <>
                <h2 className="wiz__q">{name.trim()} {outcome.workspace && !codeReady && !outcome.workspace.lastGenerate?.ok ? "was created" : "is ready"}</h2>
                {outcome.warning && <p className="wiz__error" role="alert">{outcome.warning}</p>}
                {outcome.workspace ? (
                  <>
                    <p className="wiz__help">{outcome.workspace.hosted
                      ? "The project, its K-Stack project and its workspace were prepared. Save them on this PC below."
                      : "The project, its K-Stack project and its workspace were created. Open K-Stack to carry on with the configuration."}</p>
                    <CreatedSummary workspace={outcome.workspace} summaryOnGenerate onReady={() => setCodeReady(true)} />
                  </>
                ) : (
                  <p className="wiz__help">The project was created. Set up its folder and K-Stack project from the Dashboard.</p>
                )}
              </>
            ) : inline && !steps.includes(inline.step) ? (
              <div className="wiz__prereq" role="status">
                <h2 className="wiz__q">{STEP_LABEL[inline.step]}</h2>
                <p className="wiz__help">Nothing to set here for this project.</p>
              </div>
            ) : inline && !canGo(step) ? (
              (() => {
                // Build waits for the project itself (created on Review) once its ECU is known
                const first = needsOf(step).find((x) => !ready[x]) ?? "review";
                return (
                  <div className="wiz__prereq" role="status">
                    <h2 className="wiz__q">{STEP_LABEL[stepId]}</h2>
                    <p className="wiz__help">This needs <strong>{STEP_LABEL[first]}</strong> to be filled in first.</p>
                    <button type="button" className="btn btn--primary" onClick={() => setStep(steps.indexOf(first))}>Go to {STEP_LABEL[first]}</button>
                  </div>
                );
              })()
            ) : (
              body()
            )}
            {error && <p className="wiz__error" role="alert">{error}</p>}
          </div>
          <footer className="wiz__nav">
            {outcome && stepId !== "ide"
              ? <button className="btn" title="Back to the steps: change something and update the project" onClick={() => { setWizardOpen(true); setOutcome(null); setError(null); }}>Back</button>
              : <button className="btn" disabled={step === 0} onClick={() => setStep(step - 1)}>Back</button>}
            {!wide && stageHas && (
              <button type="button" className="btn btn--sm wiz__viewer" aria-pressed={!viewerOff} onClick={() => setViewerOff((v) => !v)}>
                {viewerOff ? "Show viewer" : "Hide viewer"}
              </button>
            )}
            {stepId === "ide" ? (
              <button className="btn btn--primary" onClick={() => leave("dashboard")}>Go to Dashboard</button>
            ) : outcome && steps.includes("ide") ? (
              <button className="btn btn--primary" onClick={() => setStep(steps.indexOf("ide"))}>Continue to IDE Workspace &amp; Build</button>
            ) : outcome ? (
              <button className="btn btn--primary" onClick={() => leave()}>Go to the project</button>
            ) : stepId === "review" ? (
              <button className="btn btn--primary" disabled={saving || !ready.review} onClick={() => void finish()}>
                {saving ? (editing || made ? "Saving…" : "Creating…") : editing ? "Save hardware" : made ? "Update project" : "Create project"}
              </button>
            ) : (
              <div className="wiz__navend">
                {stepId === "io" && hwPending > 0 && (
                  <button type="button" className="wiz__navnote" onClick={() => setIoTab("signals")}>
                    {hwPending === 1 ? "1 marked group is not merged" : `${hwPending} marked groups are not merged`}: merge or clear the marks on H/W Signals
                  </button>
                )}
                {stepId === "sync" && openIssues > 0 && stages.sync.state !== "off" && (
                  <span className="wiz__navnote">Answer or skip the {openIssues === 1 ? "open issue" : `${openIssues} open issues`} first</span>
                )}
                {stepId === "board" && boardToPick && (
                  <span className="wiz__navnote">Pick the board first, or answer No</span>
                )}
                {stepId === "fns" && inline && stages.sysconfig.state !== "done" && (
                  <span className="wiz__navnote">Finish HW Signals first (merge duplicates and map the connector)</span>
                )}
                {stepId === "analyse" && nodesOpen > 0 && stages.analysis.state === "done" && (
                  <span className="wiz__navnote">Choose the node of this ECU on each network first</span>
                )}
                {stepId === "reqs" ? (
                  <button className={`btn ${nFiles > 0 && stages.analysis.state !== "done" ? "btn--primary" : ""}`} disabled={!ready.reqs} onClick={goAnalysis}>Analysis</button>
                ) : stepId === "analyse" && nFiles > 0 ? (
                  <button className="btn btn--primary" disabled={stages.analysis.state !== "done" || nodesOpen > 0} onClick={syncAll}>Sync All</button>
                ) : (
                  stepId === "fns" && inline ? (
                    // System architecture ends System Engineering: Done approves it and opens Baseline (no Continue;
                    // the stand-alone dialog, which walks every step in one window, keeps Continue)
                    <button className="btn btn--primary" disabled={!ready.fns || saving || !variantId || stages.sysconfig.state !== "done"} onClick={() => void approveArch()}>
                      {saving ? "Saving…" : "Done"}
                    </button>
                  ) : (
                    <button className="btn btn--primary" disabled={!ready[stepId] || (stepId === "board" && boardToPick)} onClick={next}>{stepId === "io" ? "Connector mapping" : "Continue"}</button>
                  )
                )}
              </div>
            )}
          </footer>
        </div>

        {showStage && <BoardStage
          projectName={name}
          ecuName={ecu?.name ?? ""}
          domain={domain}
          variant={variant}
          match={match}
          req={req}
          pins={pins}
          can={can}
          lin={lin}
          view={view}
          onView={setView}
          scene3d={STEP_SCENE[stepId]}
          provisional={boardOpen}
          selectedKey={selectedKey}
          onSelectKey={selectFromStage}
          apps={fnApps}
          hardwareTabs={steps.indexOf(stepId) >= steps.indexOf("io") || editing}
          focus={fnFocus}
          onFocus={setFnFocus}
          onEditFn={editing ? undefined : (id, focus) => setFnEditing({ id, focus })}
        />}
      </div>
      </ErrorBoundary>
      {/* outside the boundary of the 3D view: these must show even when the view cannot draw */}
        {editMsg && (
          <p className="wiz__editmsg" role="status">
            {editMsg} <button type="button" className="wiz__linkbtn" onClick={() => setEditMsg("")}>Dismiss</button>
          </p>
        )}
        {boardSwap && (() => {
          const nameOf = (id: string) => variants.find((v) => v.id === id)?.name ?? result?.matches.find((x) => x.variantId === id)?.variantName ?? id;
          const from = nameOf(boardSwap.from), to = nameOf(boardSwap.to);
          return createPortal(
            <div className="fned__veil" role="presentation">
              <div className="fned fned--small" role="alertdialog" aria-modal="true" aria-label="Change the hardware board">
                <header><h2>Change the hardware board?</h2></header>
                <div className="fned__body fned__review">
                  <p>Change the board from <strong>{from}</strong> to <strong>{to}</strong>. Are you sure?</p>
                </div>
                <footer>
                  <button type="button" className="btn" onClick={() => setBoardSwap(null)}>Cancel</button>
                  <button type="button" className="btn btn--primary" onClick={() => { pickBoard(boardSwap.to); setBoardSwap(null); }}>Change to {to}</button>
                </footer>
              </div>
            </div>,
            document.body,
          );
        })()}
        {fnEditing && fnApps.some((a) => a.id === fnEditing.id) && (
          <FunctionEditor key={fnEditing.id} app={fnApps.find((a) => a.id === fnEditing.id)!} apps={fnApps} network={networkNames}
            focus={fnEditing.focus} onSave={saveFnEdit} onClose={() => setFnEditing(null)} />
        )}
    </div>
  );
  // Over the window: rendered on <body>, so the wizard covers everything even when it is opened from inside a
  // panel with its own stacking context. Inside a project area: where the area puts it.
  return inline ? page : createPortal(page, document.body);
}

function pick<T extends object, K extends keyof T>(obj: T, keys: K[]): Pick<T, K> {
  const out = {} as Pick<T, K>;
  for (const k of keys) out[k] = obj[k];
  return out;
}

function Counter({ kind, help, value, cap, onChange }: {
  kind: Kind; help: string; value: number; cap: number | null; onChange: (n: number) => void;
}) {
  const over = cap != null && value > cap;
  const label = KIND[kind].label + (kind === "can" || kind === "lin" ? " buses" : "s");
  return (
    <div className={`wiz__counter ${over ? "is-over" : ""}`}>
      <span className="wiz__swatch" style={{ background: KIND[kind].color }} />
      <div className="wiz__counter-text">
        <span className="wiz__counter-label">{label}</span>
        <span className="wiz__counter-help">{help}</span>
      </div>
      <div className="wiz__cap">
        {cap != null && (over ? `${value - cap} more than the board has` : `${cap} on this board`)}
      </div>
      <div className="wiz__stepper">
        <button aria-label={`Fewer ${label}`} disabled={value <= 0} onClick={() => onChange(value - 1)}>−</button>
        <input
          aria-label={label}
          inputMode="numeric"
          value={value}
          onChange={(e) => onChange(Number(e.target.value.replace(/\D/g, "")) || 0)}
        />
        <button aria-label={`More ${label}`} onClick={() => onChange(value + 1)}>+</button>
      </div>
    </div>
  );
}

/** While the board is still open: how every board stands against the counts entered so far. */
function BoardFit({ result }: { result: MatchResult | null }) {
  if (!result) return null;
  const text: Record<string, string> = { full: "Fits", external: "Fits with off-board hardware", partial: "Does not fit", not_applicable: "Not offered" };
  return (
    <div className="wiz__section boardfit" role="status" aria-label="Boards that fit">
      <h3 className="wiz__h3">Boards that fit so far</h3>
      <p className="wiz__hint">Updated as you change the counts. You confirm the board before the pin step.</p>
      <ul className="boardfit__list">
        {result.matches.filter((m) => m.status !== "not_applicable").map((m) => (
          <li key={m.variantId} className={`boardfit__row boardfit__row--${m.status}`}>
            <span className="boardfit__name">{m.variantName}</span>
            <span className="boardfit__state">{text[m.status]}</span>
            <span className="boardfit__why">
              {m.status === "partial" ? m.gaps.join("; ") : m.status === "external" ? m.externalNeeds.join("; ") || m.reason : ""}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function FitNote({ result, variant, choice }: { result: MatchResult | null; variant: KarnexVariant | null; choice: string | null }) {
  if (!result || !variant) return null;
  const m = result.matches.find((x) => x.variantId === variant.id);
  if (!m) return null;
  return (
    <div className={`wiz__fit wiz__fit--${m.status}`} role="status">
      <strong>{variant.name}</strong>
      {choice ? " (chosen manually). " : ". "}
      {m.status === "partial" ? `Short on: ${m.gaps.join("; ")}.` : m.reason}
    </div>
  );
}
