import type { NetworkChoice, RequirementIssue, RequirementScan } from "../../api/ecuSelectClient";
import { KIND, type Kind } from "./wizardModel";

// Issues the engineer should look at after the requirement documents were
// analysed. They are worked out from the analysis itself, so they follow any
// set of documents.

export const GENERAL = "General";
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "");
const kindName = (k: string) => KIND[k as Kind]?.label.toLowerCase() ?? k;

/** The application (feature) that uses a signal, by name. */
function featureOf(scan: RequirementScan, signal: string): string {
  const key = slug(signal);
  if (!key) return GENERAL;
  for (const a of scan.applications ?? [])
    if ([...a.inputs, ...a.outputs].some((n) => { const k = slug(n); return k === key || (k.length > 5 && (k.includes(key) || key.includes(k))); }))
      return a.name;
  return GENERAL;
}

/** A document inside a package is named "Package.zip › folder › file": the File filter groups it under the package. */
const PKG = " \u203a ";
const topFile = (name: string) => name.split(PKG)[0];

export function buildIssues(scan: RequirementScan, aiFailed = false, nets: NetworkChoice[] = []): RequirementIssue[] {
  const out: RequirementIssue[] = [];
  const add = (i: Omit<RequirementIssue, "id" | "status" | "response">) =>
    out.push({ ...i, file: topFile(i.file), id: `i${out.length + 1}-${slug(i.title).slice(0, 24)}`, status: "open", response: "" });
  const signals = scan.signals ?? [];

  for (const d of scan.documents)
    if (!d.ok && !d.skipped)
      add({ severity: "must", title: `${d.name} could not be read`, file: d.name, feature: GENERAL,
        detail: `${d.error || "The file could not be opened."} Nothing from this file is used. Save it in another format and analyse again, or skip it.` });
  // files that hold no text (compiled output, videos): one note per uploaded file, not one issue each
  const quiet = new Map<string, typeof scan.documents>();
  for (const d of scan.documents) if (d.skipped) quiet.set(topFile(d.name), [...(quiet.get(topFile(d.name)) ?? []), d]);
  for (const [file, list] of quiet)
    add({ severity: "check", title: list.length === 1 && list[0].name === file ? `${file} holds no text and was skipped`
        : `${list.length} file${list.length === 1 ? "" : "s"} in ${file} hold${list.length === 1 ? "s" : ""} no text and ${list.length === 1 ? "was" : "were"} skipped`,
      file, feature: GENERAL,
      detail: (list.length === 1 ? list[0].error : `${list.slice(0, 6).map((d) => d.name.split(PKG).pop()).join(", ")}${list.length > 6 ? ` and ${list.length - 6} more` : ""}. `
        + "They are compiled output, media or other binary data.") + " Nothing is lost if they hold no requirements; skip this, or say if one should have been read." });

  // two signals that ask for the same connector pin
  const byPin = new Map<string, typeof signals>();
  for (const s of signals) if (s.pin.trim()) byPin.set(slug(s.pin), [...(byPin.get(slug(s.pin)) ?? []), s]);
  for (const list of byPin.values())
    if (new Set(list.map((s) => slug(s.name))).size > 1)
      add({ severity: "must", title: `${list.length} signals ask for pin ${list[0].pin}`, file: list[0].document, feature: featureOf(scan, list[0].name),
        detail: `${list.map((s) => s.name).join(", ")} are all placed on pin ${list[0].pin} in the documents. Decide which one keeps it; the others get another pin on the Connector and pins step.` });

  // one signal listed with two different types
  const byName = new Map<string, typeof signals>();
  for (const s of signals) byName.set(slug(s.name), [...(byName.get(slug(s.name)) ?? []), s]);
  for (const list of byName.values()) {
    const kinds = [...new Set(list.map((s) => s.kind).filter((k) => k && k !== "other"))];
    if (kinds.length > 1)
      add({ severity: "check", title: `${list[0].name} is listed with different types`, file: list[0].document, feature: featureOf(scan, list[0].name),
        detail: `The documents call it ${kinds.map(kindName).join(" and ")}. Say which is right.` });
  }

  for (const s of signals)
    if (s.kind === "other")
      add({ severity: "check", title: `The type of ${s.name} is not clear`, file: s.document, feature: featureOf(scan, s.name),
        detail: `${s.quote ? `The document says: "${s.quote}". ` : ""}Say whether it is an input or an output, and of which type.` });

  for (const e of scan.evidence)
    if (e.assumed)
      add({ severity: "check", title: `${e.label} named without a number`, file: e.document, feature: GENERAL,
        detail: `${e.quote ? `"${e.quote}". ` : ""}One channel was assumed. Say how many are needed.` });

  for (const a of scan.applications ?? [])
    if (a.note.trim())
      add({ severity: "check", title: `Open point for ${a.name}`, file: a.document, feature: a.name, detail: a.note.trim() });

  if (scan.documents.some((d) => d.ok) && scan.evidence.length === 0 && signals.length === 0)
    add({ severity: "check", title: "No inputs, outputs or networks were found", file: "", feature: GENERAL,
      detail: "The documents could be read, but they name no counts or signals. The typical needs of the ECU are used instead. Enter the real counts on the Inputs and outputs step." });

  // the networks: the node the engineer chose, and signals no node is said to send
  for (const d of scan.networks ?? []) {
    const c = nets.find((x) => x.document === d.document && x.where === d.where);
    const where = d.where ? `${d.document} (${d.where})` : d.document;
    if (c?.node && !c.tx.length && !c.rx.length)
      add({ severity: "check", title: `${c.node} sends and receives nothing in ${where}`, file: d.document, feature: GENERAL,
        detail: `No signal in this ${d.kind === "matrix" ? "matrix" : d.kind.toUpperCase()} names ${c.node} as transmitter or receiver. Check that it is the right node.` });
    // a matrix row without a transmitter is taken as this ECU's; only a DBC / LDF is asked about
    const orphan = d.kind === "matrix" ? [] : d.signals.filter((s) => !s.sender);
    if (orphan.length)
      add({ severity: "check", title: `${orphan.length} signal${orphan.length === 1 ? "" : "s"} in ${where} name${orphan.length === 1 ? "s" : ""} no transmitter`, file: d.document, feature: GENERAL,
        detail: `${orphan.slice(0, 6).map((s) => s.name).join(", ")}${orphan.length > 6 ? ` and ${orphan.length - 6} more` : ""}. Without a sender they count as Tx for no node. Say which node sends them.` });
  }

  // two sheets of one workbook that describe the same bus must agree on what this ECU sends and receives
  const byDoc = new Map<string, NetworkChoice[]>();
  for (const c of nets) if (c.node && c.where) byDoc.set(`${c.document}|${c.bus}`, [...(byDoc.get(`${c.document}|${c.bus}`) ?? []), c]);
  for (const list of byDoc.values())
    for (let i = 0; i < list.length; i++)
      for (let j = i + 1; j < list.length; j++) {
        const a = list[i], b = list[j];
        if (a.tx.length === b.tx.length && a.rx.length === b.rx.length) continue;
        const only = (x: string[], y: string[]) => x.filter((n) => !y.includes(n));
        const diff = [...only(a.tx, b.tx), ...only(b.tx, a.tx), ...only(a.rx, b.rx), ...only(b.rx, a.rx)];
        add({ severity: "check", title: `${a.where} and ${b.where} disagree on what ${a.node} sends and receives`, file: a.document, feature: GENERAL,
          detail: `${a.where}: Tx ${a.tx.length}, Rx ${a.rx.length}. ${b.where}: Tx ${b.tx.length}, Rx ${b.rx.length}. `
            + (diff.length ? `Signals not the same in both: ${[...new Set(diff)].slice(0, 8).join(", ")}${new Set(diff).size > 8 ? ` and ${new Set(diff).size - 8} more` : ""}. ` : "")
            + "Both counts are kept as they are; say which sheet is right." });
      }

  if (aiFailed)
    add({ severity: "check", title: "The AI check did not finish", file: "", feature: GENERAL,
      detail: "Only the search of the text and tables was used, so details written in sentences may be missing. Analyse again to retry." });

  return out;
}

export interface IssueFilter { file: string; feature: string; status: string }
export const NO_FILTER: IssueFilter = { file: "", feature: "", status: "" };
export const filterIssues = (list: RequirementIssue[], f: IssueFilter) =>
  list.filter((i) => (!f.file || i.file === f.file) && (!f.feature || i.feature === f.feature) && (!f.status || i.status === f.status));

/** Choices of one dropdown with the number of issues each would show, given the other two filters. */
export function options(list: RequirementIssue[], f: IssueFilter, key: keyof IssueFilter): { value: string; n: number }[] {
  const rest = filterIssues(list, { ...f, [key]: "" });
  const m = new Map<string, number>();
  for (const i of rest) { const v = i[key]; if (v) m.set(v, (m.get(v) ?? 0) + 1); }
  return [...m.entries()].map(([value, n]) => ({ value, n })).sort((a, b) => b.n - a.n || a.value.localeCompare(b.value));
}
