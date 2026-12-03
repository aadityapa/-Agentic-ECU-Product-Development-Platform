import { useEffect, useMemo, useRef, useState } from "react";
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
  type RequirementScan,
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
import { BusFile, DbcPicker, type DbcChoice } from "./DbcPicker";
import { IDLE_SCAN, RequirementDocs, type ScanProgress } from "./RequirementDocs";
import { HsisBoard } from "./HsisBoard";
import { SignalProposals } from "./SignalProposals";
import { deviationsOf, notConsideredOf, placementsOf, proposePins, signalEdits, type SignalChoice } from "./signalPins";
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
}

/** What creating the project produced: shown on the last screen. */
export interface WizardOutcome {
  workspace: ProjectWorkspace | null;
  warning?: string | null;
}

interface Props {
  /** Present when editing an existing project: the name step is skipped. */
  existing?: { name: string; selection: EcuSelection | null };
  onFinish: (result: WizardResult) => Promise<WizardOutcome | void>;
  onCancel: () => void;
  /** Leaves the wizard after the project was created. Defaults to onCancel. */
  onDone?: () => void;
}

type StepId = "name" | "domain" | "ecu" | "io" | "net" | "pins" | "tools" | "review";
const STEP_LABEL: Record<StepId, string> = {
  name: "Project", domain: "Domain", ecu: "ECU and functions", io: "Inputs and outputs",
  net: "Networks", pins: "Connector and pins", tools: "K-Stack and IDE", review: "Review",
};
const STEP_VIEW: Record<StepId, StageView> = {
  name: "3d", domain: "3d", ecu: "3d", io: "3d", net: "wiring", pins: "3d", tools: "3d", review: "3d",
};
// What the 3D model shows at each step: the closed unit, the board with the
// cover lifted, or the connectors face-on for pin work.
const STEP_SCENE: Record<StepId, Scene3D> = {
  name: "closed", domain: "closed", ecu: "closed", io: "open", net: "open", pins: "connectors", tools: "open", review: "closed",
};

interface Fn { text: string; on: boolean }
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const STALE_BACKEND =
  "The backend is running an older version of the app. Close the ECU Backend and ECU Frontend windows, then run start.bat again.";

/** Files of the buses that still exist (the count may have been lowered), in bus order. */
const busFiles = (files: DbcChoice[], count: number) =>
  files
    .filter((f) => Number(f.channel.replace(/\D/g, "")) < count)
    .sort((a, b) => Number(a.channel.replace(/\D/g, "")) - Number(b.channel.replace(/\D/g, "")));

/** Diagnostic files; one bound to a bus that no longer exists becomes unbound. */
const diagFiles = (files: DbcChoice[], canCount: number) =>
  files.map((f) => (f.channel && Number(f.channel.replace(/\D/g, "")) >= canCount ? { ...f, channel: "" } : f));

const vendorOf = (mcu: string | undefined) => (mcu ?? "").split(" ")[0];

export function SetupWizard({ existing, onFinish, onCancel, onDone }: Props) {
  const editing = !!existing;
  const [options, setOptions] = useState<WorkspaceOptions | null>(null);
  // K-Stack and the IDE are chosen once the Open ECU is configured, so the
  // platform can match the board's MCU. Editing changes them on the Dashboard.
  const steps: StepId[] = editing
    ? ["domain", "ecu", "io", "net", "pins", "review"]
    : options
      ? ["name", "domain", "ecu", "io", "net", "pins", "tools", "review"]
      : ["name", "domain", "ecu", "io", "net", "pins", "review"];

  const [catalog, setCatalog] = useState<CatalogEcu[]>([]);
  const [variants, setVariants] = useState<KarnexVariant[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [step, setStep] = useState(0);
  const [name, setName] = useState(existing?.name ?? "");
  const [domain, setDomain] = useState("");
  const [ecuNo, setEcuNo] = useState<number | null>(null);
  const [fns, setFns] = useState<Fn[]>([]);
  // requirement documents: what they ask for replaces the catalogue's typical counts
  const [reqDocs, setReqDocs] = useState<File[]>([]);
  const [scan, setScan] = useState<RequirementScan | null>(null);
  const [scanBusy, setScanBusy] = useState(false);
  const [scanRefining, setScanRefining] = useState(false);   // the AI is still reading; the quick result is shown
  const [scanProg, setScanProg] = useState<ScanProgress>(IDLE_SCAN);
  const [scanErr, setScanErr] = useState("");
  const scanRun = useRef(0);
  const scanRef = useRef<RequirementScan | null>(null);
  scanRef.current = scan;
  const [fnSource, setFnSource] = useState<string>("");
  const [fnBusy, setFnBusy] = useState(false);
  const [newFn, setNewFn] = useState("");
  const [domainQuery, setDomainQuery] = useState("");
  const [ecuQuery, setEcuQuery] = useState("");
  const [req, setReq] = useState<IoRequirement | null>(null);
  const [can, setCan] = useState<CanChannel[]>([]);
  const [lin, setLin] = useState<LinChannel[]>([]);
  const [edits, setEdits] = useState<Record<string, PinEdit>>({});
  // named signals from the documents: the engineer's pin choices, per board
  const [sigChoices, setSigChoices] = useState<{ board: string; map: Record<string, SignalChoice> }>({ board: "", map: {} });
  // channels a saved setup put on particular pins (editing an existing project)
  const [savedPlaced, setSavedPlaced] = useState<Record<string, Kind>>({});
  const [periph, setPeriph] = useState<PeripheralState>(emptyPeripherals);
  const [choice, setChoice] = useState<string | null>(null); // manual board override
  // "Decide after inputs, outputs and networks": null follows the match (decide
  // later when no board fits outright), true/false is the engineer's own pick
  const [laterPick, setLaterPick] = useState<boolean | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [pendingBoard, setPendingBoard] = useState<string | null>(null);
  const [boardsTick, setBoardsTick] = useState(0);        // boards were added or removed: match again
  const [result, setResult] = useState<MatchResult | null>(null);
  const [view, setView] = useState<StageView>("3d");
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // project folder, tools, DBC files, own domains / ECU
  const [platformTouched, setPlatformTouched] = useState(false);
  const [setup, setSetup] = useState<ProjectSetupChoice>(emptyChoice);
  const [pathCheck, setPathCheck] = useState<PathCheck | null>(null);
  const [dbc, setDbc] = useState<DbcChoice[]>([]);
  const [ldf, setLdf] = useState<DbcChoice[]>([]);
  const [cdd, setCdd] = useState<DbcChoice[]>([]);
  const [otherFiles, setOtherFiles] = useState<DbcChoice[]>([]);
  const [suggested, setSuggested] = useState<DomainSuggestion[]>([]);
  const [suggestedFor, setSuggestedFor] = useState("");
  const [suggestedBy, setSuggestedBy] = useState("");
  const [ownDomains, setOwnDomains] = useState<string[]>([]);
  const [newDomain, setNewDomain] = useState("");
  const [custom, setCustom] = useState<CustomEcu | null>(null);
  const [customOpen, setCustomOpen] = useState(false);
  const [customName, setCustomName] = useState("");
  const [customFn, setCustomFn] = useState("");
  const [outcome, setOutcome] = useState<WizardOutcome | null>(null);
  const matchSeq = useRef(0);
  const bodyRef = useRef<HTMLDivElement>(null);

  const stepId = steps[step];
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
          setFns(sel.hardware.functions.map((text) => ({ text, on: true })));
          setFnSource(sel.hardware.functions.length ? "saved" : "");
          setCan(resize(sel.hardware.canChannels, sel.requirement.can, newCan));
          setLin(resize(sel.hardware.linChannels, sel.requirement.lin, newLin));
          setChoice(sel.overridden ? sel.variantId : null);
          setEdits(editsFromSetup(vars.find((v) => v.id === sel.variantId), sel.hardware.pins));
          setSavedPlaced(placementsFromSetup(vars.find((v) => v.id === sel.variantId), completeRequirement(sel.requirement), sel.hardware.pins));
          setPeriph(peripheralsFromSetup(sel.hardware.peripherals));
          setStep(2); // straight to inputs and outputs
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
      .then((o) => { if (alive) { setOptions(o); setSetup((c) => defaultChoice(o, c)); } })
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
      // start on the best guess; the engineer can pick anything else
      setDomain((d) => d || r.suggestions[0]?.domain || "");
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

  const variantId = choice ?? result?.recommendedVariantId ?? null;
  const variant = variants.find((v) => v.id === variantId) ?? null;

  // ---- suggest the IDE platform that suits the configured Open ECU ----
  useEffect(() => {
    if (editing || platformTouched || !variant || !options) return;
    const rec = recommendedPlatform(options, vendorOf(variant.mcu));
    setSetup((c) => (c.platformId === rec ? c : { ...c, platformId: rec, platformExe: "" }));
  }, [editing, platformTouched, variant, options]);
  const match = result?.matches.find((m) => m.variantId === variantId) ?? null;
  const sure = result?.matches.find((m) => m.recommended)?.status === "full";
  const later = !editing && choice === null && (laterPick ?? (result ? !sure : false));
  /** The board is still open: steps 4 and 5 show every board's fit, the pin step asks first. */
  const pending = later && !confirmed;
  // every signal the documents name gets a proposed pin; the engineer confirms or changes it
  const choices = sigChoices.board === (variant?.id ?? "") ? sigChoices.map : {};
  const proposals = useMemo(
    () => (!editing && variant && reqDocs.length ? proposePins(variant, scan?.signals ?? [], choices) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [editing, variant, scan, reqDocs.length, sigChoices],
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
  const unconfirmed = proposals.filter((p) => !p.confirmed).length;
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
  const pins = useMemo(() => assignPins(variant, req, can, lin, pinEdits, placed), [variant, req, can, lin, pinEdits, placed]);
  const channels = useMemo(() => channelsOf(pins), [pins]);

  useEffect(() => { setView(STEP_VIEW[stepId]); if (bodyRef.current) bodyRef.current.scrollTop = 0; }, [stepId]);

  // ---- actions ----
  const suggest = async (no: number, own: CustomEcu | null = no === 0 ? custom : null) => {
    setFnBusy(true);
    try {
      const s = await ecuSelectClient.suggestFunctions(no, own);
      const fromDocs = (scanRef.current?.functions ?? []).filter((t) => !s.functions.some((x) => x.toLowerCase() === t.toLowerCase()));
      setFns([...s.functions, ...fromDocs].map((text) => ({ text, on: true })));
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

  /** Counts stated in the documents win over the typical ones. */
  const withDocs = (base: IoRequirement, s: RequirementScan | null): IoRequirement =>
    s ? { ...base, ...s.requirement } : base;

  const changeDocs = async (files: File[]) => {
    setReqDocs(files);
    setScanErr("");
    const run = ++scanRun.current;
    // back to the typical counts of the ECU, then the documents on top
    const typical = ecu && ecu.no !== 0 ? completeRequirement(ecu.requirement) : null;
    if (!files.length) {
      setScan(null);
      setScanProg(IDLE_SCAN);
      if (typical && scan) { setReq(typical); setCan((c) => resize(c, typical.can, newCan)); setLin((l) => resize(l, typical.lin, newLin)); setChoice(null); }
      return;
    }
    const apply = (s: RequirementScan) => {
      setScan(s);
      const base = typical ?? req;
      if (base) {
        const next = withDocs(base, s);
        setReq(next);
        setCan((c) => resize(c, next.can, newCan));
        setLin((l) => resize(l, next.lin, newLin));
        setChoice(null);                          // let the board follow the documents
      }
      if (s.functions.length)
        setFns((cur) => [...cur, ...s.functions.filter((t) => !cur.some((x) => x.text.toLowerCase() === t.toLowerCase())).map((text) => ({ text, on: true }))]);
    };
    setScanBusy(true);
    setScanRefining(false);
    const t0 = Date.now();
    const mine = () => run === scanRun.current;
    const step = (p: Partial<ScanProgress>) => { if (mine()) setScanProg((cur) => ({ ...cur, ...p })); };
    setScanProg({ ...IDLE_SCAN, phase: "send", started: t0, phaseStarted: t0 });
    let aiStarted = false;
    let ai: ScanProgress["ai"] = "skipped";
    let readFailed = false;
    try {
      // first what the text itself states, which takes a moment; then the AI's reading replaces it
      const quick = await ecuSelectClient.scanRequirements(files, ecu?.name ?? "", true, (f) => {
        if (mine()) setScanProg((cur) => cur.phase === "send"
          ? (f >= 1 ? { ...cur, sent: 1, phase: "read", phaseStarted: Date.now() } : { ...cur, sent: f }) : cur);
      });
      if (!mine()) return;
      apply(quick);
      setScanBusy(false);
      if (!quick.documents.some((d) => d.ok)) { readFailed = true; return; }
      setScanRefining(true);
      aiStarted = true;
      step({ sent: 1, phase: "ai", phaseStarted: Date.now() });
      const full = await ecuSelectClient.scanRequirements(files, ecu?.name ?? "");
      if (!mine()) return;
      if (full.provider.startsWith("openai")) { apply(full); ai = "done"; }
    } catch (e) {
      if (mine()) setScanErr(e instanceof Error ? e.message : "The documents could not be read.");
      if (aiStarted) ai = "failed"; else readFailed = true;
    } finally {
      if (mine()) {
        setScanBusy(false); setScanRefining(false);
        setScanProg((cur) => ({ ...cur, sent: 1, phase: "done", ai, readFailed, took: Date.now() - t0 }));
      }
    }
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
    if (!variant || pending) return null;        // no board yet: nothing to count against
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

  const finish = async () => {
    if (!ecu || !req || !variantId) return;
    setSaving(true);
    setError(null);
    try {
      const out = await onFinish({
        name: name.trim(), ecuNo: ecu.no, requirement: req, variantId,
        hardware: {
          domain, functions: fns.filter((f) => f.on && f.text.trim()).map((f) => f.text.trim()),
          canChannels: can, linChannels: lin, pins: toPinSetup(pins),
          peripherals: toPeripheralSetup(periph, variant?.peripherals ?? []),
          // editing keeps the deviations accepted when the project was made
          deviations: editing ? (existing?.selection?.hardware.deviations ?? []) : deviations,
          notConsidered: editing ? (existing?.selection?.hardware.notConsidered ?? []) : notConsidered,
        },
        custom: ecu.no === 0 ? custom : null,
        setup: editing ? null : setup,
        dbc: editing ? [] : [...busFiles(dbc, req.can), ...busFiles(ldf, req.lin), ...diagFiles(cdd, req.can), ...otherFiles],
        docs: editing ? [] : reqDocs,
      });
      if (out && typeof out === "object") { setOutcome(out); setSaving(false); }
    } catch (e) {
      setError(errText(e));
      setSaving(false);
    }
  };

  const ready: Record<StepId, boolean> = {
    // without the folder options (older backend) only the name is asked
    name: name.trim().length > 0 && (!options || pathCheck?.ok === true),
    domain: !!domain,
    ecu: !!ecu && fns.some((f) => f.on && f.text.trim()),
    io: !!req && !!variant,
    net: !!req,
    pins: !!variant && !pending && unconfirmed === 0,
    tools: !!variant,
    review: !!variant && !!ecu,
  };
  const canGo = (i: number) => steps.slice(0, i).every((s) => ready[s]);
  const next = () => { if (ready[stepId] && step < steps.length - 1) setStep(step + 1); };

  // ---- step bodies ----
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
            {!editing && (
              <RequirementDocs files={reqDocs} onFiles={(f) => void changeDocs(f)} scan={scan} busy={scanBusy} refining={scanRefining} error={scanErr} progress={scanProg} />
            )}
          </>
        );
      }

      case "ecu": {
        const q = ecuQuery.trim();
        const here = (domains.find((d) => d.name === domain)?.ecus ?? []).filter((e) => ecuMatches(e, q));
        const elsewhere = q ? catalog.filter((e) => e.category !== domain && ecuMatches(e, q)) : [];
        return (
          <>
            <h2 className="wiz__q">Which ECU, and what should it do?</h2>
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
                  {ecuNo === 0 && custom && <span className="wiz__hint"> Using “{custom.name}”. Set its inputs and outputs in the next step.</span>}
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

            {ecu && scan && scan.evidence.length > 0 && reqDocs.length > 0 && (
              <p className="wiz__hint reqdocs__used">
                Using {scan.evidence.length} count{scan.evidence.length === 1 ? "" : "s"} from your requirement document{reqDocs.length === 1 ? "" : "s"} ({scan.evidence.map((e) => `${e.value} ${e.label}`).join(", ")}).{" "}
                <button className="wiz__linkbtn" onClick={() => setStep(steps.indexOf("domain"))}>Change the documents</button>
              </p>
            )}

            {ecu && (result?.matches ?? []).length > 0 && (
            <div className="wiz__section">
              <h3 className="wiz__h3">Board</h3>
              <p className="wiz__hint">
                {scan && scan.evidence.length > 0 && reqDocs.length > 0
                  ? "Chosen from what your requirement documents ask for, with the typical needs of this ECU for the rest."
                  : "Chosen from the inputs, outputs and networks this ECU needs."}
                {" "}It is checked again as you change the counts in the next steps.
              </p>
              <div className="wiz__boards" role="radiogroup" aria-label="Karnex board">
                {(result?.matches ?? []).map((m) => (
                  <label key={m.variantId} className={`wiz__boardopt ${!later && variantId === m.variantId ? "is-on" : ""} ${m.status === "not_applicable" ? "is-na" : ""}`}>
                    <input
                      type="radio"
                      name="board"
                      disabled={m.status === "not_applicable"}
                      checked={!later && variantId === m.variantId}
                      onChange={() => { setLaterPick(false); setChoice(m.variantId === result?.recommendedVariantId ? null : m.variantId); }}
                    />
                    <span className="wiz__boardopt-name">
                      {m.variantName}{m.recommended ? " (recommended)" : ""}
                      {isCustomBoard(m.variantId) && <span className="wiz__boardopt-tag">from your HSIS</span>}
                    </span>
                    <span className="wiz__boardopt-why">
                      {m.status === "partial" ? m.gaps.join("; ") : m.reason}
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
                {!editing && (
                  <label className={`wiz__boardopt ${later ? "is-on" : ""}`}>
                    <input
                      type="radio"
                      name="board"
                      checked={later}
                      onChange={() => { setLaterPick(true); setChoice(null); setConfirmed(false); }}
                    />
                    <span className="wiz__boardopt-name">Decide after inputs, outputs and networks{!sure && laterPick === null ? " (suggested)" : ""}</span>
                    <span className="wiz__boardopt-why">
                      {sure
                        ? "The next two steps show which boards fit as you enter the counts. You confirm the board before the pins."
                        : "No board covers the typical needs outright. Enter your real counts first, then confirm the board before the pins."}
                    </span>
                  </label>
                )}
              </div>
              {!editing && <HsisBoard onAdded={(id) => boardAdded(id, true)} />}
            </div>
            )}
            {ecu && (
              <div className="wiz__section">
                <div className="wiz__section-head">
                  <h3 className="wiz__h3">Functions of the {ecu.abbr ?? ecu.name}</h3>
                  <button className="btn btn--sm" disabled={fnBusy} onClick={() => void suggest(ecu.no)}>
                    {fnBusy ? "Asking…" : "Suggest again"}
                  </button>
                </div>
                <p className="wiz__source">{fnBusy ? "Asking the AI for typical functions…" : fnSource === "saved" ? "Saved with this project" : fnSource}</p>
                <ul className="wiz__fns">
                  {fns.map((f, i) => (
                    <li key={i} className={`wiz__fn ${f.on ? "" : "is-off"}`}>
                      <input
                        type="checkbox"
                        aria-label={`Include ${f.text}`}
                        checked={f.on}
                        onChange={(e) => setFns(fns.map((x, j) => (j === i ? { ...x, on: e.target.checked } : x)))}
                      />
                      <input
                        className="wiz__fn-text"
                        aria-label={`Function ${i + 1}`}
                        value={f.text}
                        onChange={(e) => setFns(fns.map((x, j) => (j === i ? { ...x, text: e.target.value } : x)))}
                      />
                      <button className="wiz__fn-x" aria-label={`Remove ${f.text}`} onClick={() => setFns(fns.filter((_, j) => j !== i))}>×</button>
                    </li>
                  ))}
                </ul>
                <form
                  className="wiz__addfn"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (newFn.trim()) { setFns([...fns, { text: newFn.trim(), on: true }]); setNewFn(""); }
                  }}
                >
                  <input className="wiz__input" aria-label="Add a function" placeholder="Add your own function" value={newFn} onChange={(e) => setNewFn(e.target.value)} />
                  <button className="btn" type="submit" disabled={!newFn.trim()}>Add</button>
                </form>
              </div>
            )}
          </>
        );
      }

      case "io":
        return req && (
          <>
            <h2 className="wiz__q">How many inputs and outputs?</h2>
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
            {pending && (
              <p className="wiz__hint">MCU peripherals (SPI, I2C, timers) depend on the board. They are asked for once the board is confirmed.</p>
            )}
            {variant && !pending && (
              <div className="wiz__section periph__section">
                <h3 className="wiz__h3">MCU peripherals</h3>
                <p className="wiz__hint">
                  Peripherals of the {variant.mcu} that your software uses. They are added to the K-Stack project. The connector pins stay as they are.
                </p>
                <PeripheralPicker catalog={variant.peripherals ?? []} state={periph} onState={setPeriph} />
              </div>
            )}
            {pending ? <BoardFit result={result} /> : <FitNote result={result} variant={variant} choice={choice} />}
          </>
        );

      case "net":
        return req && (
          <>
            <h2 className="wiz__q">Which networks does it connect to?</h2>
            <p className="wiz__help">Set how many buses are wired and how each one runs.</p>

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
            {pending ? <BoardFit result={result} /> : <FitNote result={result} variant={variant} choice={choice} />}
          </>
        );

      case "pins":
        return (
          <>
            {pending && result ? (() => {
              // the board was left open: choose it now, from the counts entered in the last two steps
              const picked = pendingBoard && result.matches.some((m) => m.variantId === pendingBoard && m.status !== "not_applicable")
                ? pendingBoard : result.recommendedVariantId;
              return (
                <>
                  <h2 className="wiz__q">Which board?</h2>
                  <p className="wiz__help">Checked against the inputs, outputs and networks you entered. Confirm the board, then name the pins.</p>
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
                  {result.matches.find((m) => m.variantId === picked)?.status === "partial" && (
                    <p className="wiz__fit wiz__fit--partial" role="status">
                      No board covers everything. What this board is short on has to be added off-board or reduced in the earlier steps.
                    </p>
                  )}
                  <button className="btn btn--primary" disabled={!picked}
                    onClick={() => { setChoice(picked === result.recommendedVariantId ? null : picked); setConfirmed(true); setPendingBoard(null); }}>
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
            {variant && confirmed && (
              <div className="wiz__section periph__section">
                <h3 className="wiz__h3">MCU peripherals</h3>
                <p className="wiz__hint">
                  Peripherals of the {variant.mcu} that your software uses. They are added to the K-Stack project. The connector pins stay as they are.
                </p>
                <PeripheralPicker catalog={variant.peripherals ?? []} state={periph} onState={setPeriph} />
              </div>
            )}

            {variant && proposals.length > 0 && (
              <SignalProposals variant={variant} proposals={proposals} onChoose={chooseSignal} onConfirmAll={confirmAllSignals} />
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
              section="tools"
            />
          </>
        );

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
                {variant.name}{choice ? " (chosen manually)" : ""}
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
                  <dt>Stored in</dt><dd><code className="wiz__path">{pathCheck?.projectDir || setup.location}</code></dd>
                  <dt>Workspace</dt>
                  <dd>
                    {options.platforms.find((p) => p.id === setup.platformId)?.label ?? "No platform chosen"}
                    <span className="wiz__hint"> {setup.workspaceLocation.trim() ? `in ${setup.workspaceLocation}` : "in 03_Workspace"}</span>
                  </dd>
                  <dt>K-Stack</dt>
                  <dd>
                    {setup.kstackExe ? <code className="wiz__path">{setup.kstackExe}</code> : "Not chosen. The project is still created."}
                  </dd>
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

  // Rendered on <body>: the wizard covers the whole window even when it is
  // opened from inside a panel that has its own stacking context.
  return createPortal(
    <div className="wiz" role="dialog" aria-modal="true" aria-label={editing ? "Edit ECU hardware" : "New ECU project"}>
      <header className="wiz__top">
        <div className="wiz__title">{editing ? `Hardware for ${existing?.name}` : name.trim() || "New ECU project"}</div>
        <ol className="wiz__steps">
          {steps.map((s, i) => (
            <li key={s}>
              <button
                className={`wiz__step ${i === step ? "is-current" : ""} ${i < step ? "is-done" : ""}`}
                aria-current={i === step ? "step" : undefined}
                disabled={!canGo(i) || !!outcome}
                onClick={() => setStep(i)}
              >
                <span className="wiz__stepno">{i + 1}</span>
                <span className="wiz__steplabel">{STEP_LABEL[s]}</span>
              </button>
            </li>
          ))}
        </ol>
        <button className="btn btn--sm" onClick={outcome ? onDone ?? onCancel : onCancel}>{outcome ? "Close" : "Cancel"}</button>
      </header>

      <ErrorBoundary what="The setup screen" onClose={onCancel}>
      <div className="wiz__main">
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
            ) : outcome ? (
              <>
                <h2 className="wiz__q">{name.trim()} is ready</h2>
                {outcome.warning && <p className="wiz__error" role="alert">{outcome.warning}</p>}
                {outcome.workspace ? (
                  <>
                    <p className="wiz__help">The project, its K-Stack project and its workspace were created. Open K-Stack to carry on with the configuration.</p>
                    <CreatedSummary workspace={outcome.workspace} />
                  </>
                ) : (
                  <p className="wiz__help">The project was created. Set up its folder and K-Stack project from the Dashboard.</p>
                )}
              </>
            ) : (
              body()
            )}
            {error && <p className="wiz__error" role="alert">{error}</p>}
          </div>
          <footer className="wiz__nav">
            {outcome ? <span /> : <button className="btn" disabled={step === 0} onClick={() => setStep(step - 1)}>Back</button>}
            {outcome ? (
              <button className="btn btn--primary" onClick={onDone ?? onCancel}>Go to the project</button>
            ) : stepId === "review" ? (
              <button className="btn btn--primary" disabled={saving || !ready.review} onClick={() => void finish()}>
                {saving ? (editing ? "Saving…" : "Creating…") : editing ? "Save hardware" : "Create project"}
              </button>
            ) : (
              <button className="btn btn--primary" disabled={!ready[stepId]} onClick={next}>Continue</button>
            )}
          </footer>
        </div>

        <BoardStage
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
          provisional={pending}
          selectedKey={selectedKey}
          onSelectKey={selectFromStage}
        />
      </div>
      </ErrorBoundary>
    </div>,
    document.body,
  );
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
