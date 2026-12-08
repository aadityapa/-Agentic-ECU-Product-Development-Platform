// The System Engineering stages as one chain (KARNEX, 2026-12-08, "Make System Engineering stages state-driven"):
// Collect system specifications -> Analysis -> Sync -> HW Signals -> System Architecture. Each stage has one state,
// worked out from what was done and for WHICH input it was done: a stage counts as done only while the stage
// before it is unchanged since. A change upstream therefore sends every stage after it back to Pending 0 %, and
// the work done there is kept (it is only to be reviewed again). Pure functions; the set-up steps (SetupWizard)
// fill in the facts, the area tabs and their progress read the result.

export type SysStageId = "specs" | "analysis" | "sync" | "sysconfig" | "sysarch";
export const SYS_STAGES: SysStageId[] = ["specs", "analysis", "sync", "sysconfig", "sysarch"];

/** off: cannot run yet (Sync before anything is analysed); pending: 0 %; active: in progress; done: 100 %. */
export type StageState = "off" | "pending" | "active" | "done";
export interface StageInfo { state: StageState; done: number; total: number; text: string }

/** Which input each stage last finished for ("" = never). Kept with the set-up draft, or on the server. */
export interface StageKeys {
  /** the in-scope specification files the last complete analysis read (docKeys joined) */
  analysed?: string;
  /** the analysis the last finished sync took over (equals `analysed` when synced after it) */
  synced?: string;
  /** H/W Signals: duplicates merged for this sync + merges ("Connector mapping" pressed) */
  merged?: string;
  /** H/W Signals: pins and connectors confirmed for this signal list + pin choices */
  pinned?: string;
  /** System Architecture: approved (Done) for these hardware signals + functions */
  arch?: string;
}

export interface StageFacts {
  /** in-scope specification files (obsolete ones left out) and how many of those the analysis read as they are now */
  files: { inScope: number; obsolete: number; analysed: number };
  /** the key of the in-scope files now (see `docsKeyOf`) */
  docsKey: string;
  /** the analysis is running, and how many files it finished */
  analysing?: { done: number; total: number } | null;
  /** the sync animation is running */
  syncing?: boolean;
  /** the issues of the last sync */
  issues: { total: number; open: number };
  /** what H/W Signals and System Architecture are confirmed against now (fingerprints of their inputs) */
  hwMergeKey: string;
  hwPinKey: string;
  archKey: string;
  /** H/W Signals work started (a merge or a pin chosen), features ticked */
  hwStarted?: boolean;
  functions: number;
  keys: StageKeys;
  /** the latest System Engineering baseline (not rejected) and whether the saved draft changed since it;
   * null: no baseline yet; undefined: not known (the baselines were not read) */
  baseline?: { label: string; changed: boolean } | null;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const info = (state: StageState, done: number, total: number, text: string): StageInfo => ({ state, done, total, text });

/** Every stage's state from the facts. */
export function stageStates(f: StageFacts): Record<SysStageId, StageInfo> {
  const k = f.keys;
  const n = f.files.inScope;

  // ---- Collect system specifications: the in-scope files and whether the analysis read them as they are ----
  const analysedNow = n > 0 && !!k.analysed && k.analysed === f.docsKey;
  const specs = n === 0
    ? info("pending", 0, 1, f.files.obsolete ? "Every specification file is obsolete" : "No specification added yet")
    : analysedNow ? info("done", n, n, `${plural(n, "specification file")} analysed`)
      : info("active", Math.min(f.files.analysed, n - 1), n,
        `${f.files.analysed} of ${plural(n, "file")} analysed · press Analysis`);

  // ---- Analysis ----
  const analysis = f.analysing
    ? info("active", f.analysing.done, Math.max(1, f.analysing.total), `Analysing: ${f.analysing.done} of ${plural(f.analysing.total, "file")} done`)
    : n === 0 ? info("pending", 0, 1, k.analysed ? "Every file is obsolete · press Analysis to update" : "Nothing to analyse yet")
      : analysedNow ? info("done", n, n, `${plural(n, "file")} analysed`)
        : info("pending", 0, n, k.analysed ? "Specifications changed · analyse again" : "Not analysed yet");

  // ---- Sync: only the analysed specifications; off while nothing is analysed ----
  const syncedNow = analysedNow && !f.analysing && k.synced === k.analysed;
  const open = f.issues.open;
  const sync = f.syncing
    ? info("active", 1, 2, "Syncing")
    : !analysedNow || f.analysing ? info(n === 0 ? "off" : "pending", 0, 1, n === 0 ? "Nothing analysed to sync" : "Waits for the analysis")
      : !syncedNow ? info("pending", 0, 1, k.synced ? "New analysis results · sync again" : "Analysed, not synced yet")
        : open > 0 ? info("active", 1 + f.issues.total - open, 1 + f.issues.total, `Synced · ${plural(open, "issue")} open`)
          : info("done", 1, 1, f.issues.total ? `Synced · ${plural(f.issues.total, "issue")} answered or skipped` : "Synced · no issues");
  const syncDone = sync.state === "done";
  // without any specification there is nothing to sync: H/W Signals goes on from the counts (once Analysis has
  // taken note that the files analysed before are all obsolete now)
  const syncOk = syncDone || (n === 0 && !f.analysing && !k.analysed);

  // ---- HW Signals: merge duplicates, then connector mapping ----
  const merged = syncOk && k.merged === f.hwMergeKey;
  const pinned = merged && k.pinned === f.hwPinKey;
  const sysconfig = !syncOk
    ? info("pending", 0, 2, f.hwStarted || k.merged ? "Sync changed · review the signals again" : "Waits for the sync")
    : pinned ? info("done", 2, 2, "Signals merged and pins mapped")
      : merged ? info("active", 1, 2, "Signals merged · connector mapping open")
        : info(f.hwStarted ? "active" : "pending", 0, 2, k.merged ? "Signals changed · merge and map again" : "Duplicates not merged yet");

  // ---- System Architecture ----
  const hwDone = sysconfig.state === "done";
  const archOk = hwDone && k.arch === f.archKey;
  const bl = f.baseline;
  const sysarch0 = !hwDone
    ? info("pending", 0, 2, k.arch ? "H/W Signals changed · review the features again" : "Waits for HW Signals")
    : archOk ? info("done", 2, 2, bl === undefined ? `System architecture approved · ${plural(f.functions, "feature")}`
      : !bl ? "System architecture approved · not in a baseline yet"
        : bl.changed ? `Approved in ${bl.label} · new changes approved, not in a baseline yet`
          : `System architecture approved · ${bl.label}`)
      : f.functions > 0 ? info("active", 1, 2, `${plural(f.functions, "feature")} · not confirmed yet`)
        : info("pending", 0, 2, "No feature ticked yet");
  // approved in a baseline and changed since: say which baseline it was approved in (KARNEX, 2026-12-08)
  const sysarch = bl && sysarch0.state !== "done" ? { ...sysarch0, text: `Approved in ${bl.label} · new changes in progress` } : sysarch0;

  return { specs, analysis, sync, sysconfig, sysarch };
}

/** A short, stable fingerprint of any value (for "confirmed for this input"). */
export function fingerprint(v: unknown): string {
  const s = typeof v === "string" ? v : JSON.stringify(v ?? null);
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return `${(h >>> 0).toString(36)}.${s.length.toString(36)}`;
}

/** Key of one specification file version. */
export const fileKey = (f: { name: string; size: number; lastModified: number }) => `${f.name}|${f.size}|${f.lastModified}`;
/** Key of a set of files: order does not matter. */
export const docsKeyOf = (files: { name: string; size: number; lastModified: number }[]) => files.map(fileKey).sort().join("\n");

// ---- a stage button pressed on a screen that does not own the work (the older Requirements screen of a
// created project): the set-up steps listen and start it ----
type Listener = (action: "analyse") => void;
const listeners = new Set<Listener>();
let queued: "analyse" | null = null;
export function requestStageAction(action: "analyse"): void {
  if (listeners.size === 0) { queued = action; return; }
  listeners.forEach((l) => l(action));
}
export function onStageAction(l: Listener): () => void {
  listeners.add(l);
  if (queued) { const q = queued; queued = null; l(q); }
  return () => { listeners.delete(l); };
}
