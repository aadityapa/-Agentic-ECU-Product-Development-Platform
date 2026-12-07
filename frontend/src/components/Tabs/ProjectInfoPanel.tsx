import { useEffect, useMemo, useRef, useState } from "react";
import type { Project } from "../../types/project";
import type { SetupFacts } from "../Wizard/SetupWizard";
import { ProjectAgentSettingsCard } from "../Agent/AgentModelField";
import {
  DOC_SLOTS, NETWORKS, STATUSES, projectInfoClient,
  type DocSlot, type ProjectDocuments, type ProjectInfo,
} from "../../api/projectInfoClient";

// Project setup's project information (approved mock-up, 2026-12-07): once name, domain and ECU are set, a summary
// strip (name, domain, ECU, project code, project status) and small cards: Customer, Contacts, Commercial,
// Milestones, Technical baseline, Compliance, Documents, Studio settings. Every field is optional and saves itself;
// the MCU and the networks come from the ECU set-up when it has them (not stored twice).

type Section = "customer" | "contacts" | "commercial" | "milestones" | "technical" | "compliance";
type Field = { key: string; label: string; kind?: "date" | "choice"; options?: readonly string[] };

const CARDS: { id: Section; title: string; fields: Field[] }[] = [
  { id: "customer", title: "Customer", fields: [
    { key: "oem", label: "OEM / customer" }, { key: "plant", label: "Plant" },
    { key: "partNumber", label: "Customer part number" }, { key: "projectCode", label: "Customer project code" },
  ] },
  { id: "contacts", title: "Contacts", fields: [
    { key: "customerTechLead", label: "Customer technical lead" }, { key: "customerPurchasing", label: "Customer purchasing contact" },
    { key: "ourProjectManager", label: "Our project manager" }, { key: "ourSystemLead", label: "Our system lead" },
    { key: "ourQualityLead", label: "Our quality lead" }, { key: "ourSales", label: "Our sales person" },
  ] },
  { id: "commercial", title: "Commercial", fields: [
    { key: "rfiNumber", label: "RFI number" }, { key: "rfiDate", label: "RFI date", kind: "date" },
    { key: "rfqNumber", label: "RFQ number" }, { key: "rfqDate", label: "RFQ date", kind: "date" },
    { key: "quoteRef", label: "Quote reference" }, { key: "targetPrice", label: "Target piece price" },
    { key: "annualVolumes", label: "Annual volumes" }, { key: "poRef", label: "PO or nomination letter" },
  ] },
  { id: "milestones", title: "Milestones", fields: [
    { key: "kickoff", label: "Kickoff", kind: "date" }, { key: "aSample", label: "A sample", kind: "date" },
    { key: "bSample", label: "B sample", kind: "date" }, { key: "cSample", label: "C sample", kind: "date" },
    { key: "dv", label: "DV", kind: "date" }, { key: "pv", label: "PV", kind: "date" },
    { key: "ppap", label: "PPAP", kind: "date" }, { key: "sop", label: "SOP", kind: "date" },
  ] },
  { id: "compliance", title: "Compliance", fields: [
    { key: "asil", label: "ASIL (ISO 26262)", kind: "choice", options: ["QM", "A", "B", "C", "D"] },
    { key: "cybersecurity", label: "Cybersecurity (ISO/SAE 21434)", kind: "choice", options: ["Required", "Not required"] },
    { key: "aspice", label: "ASPICE target", kind: "choice", options: ["Level 1", "Level 2", "Level 3"] },
    { key: "customerStandards", label: "Customer standards" },
  ] },
];
const DOC_LABEL: Record<DocSlot, string> = {
  customer_specs: "Customer specifications", sor: "SOR (statement of requirements)", nda: "NDA", change_requests: "Change requests",
};

const empty = (): ProjectInfo => ({
  projectCode: "", status: "",
  customer: { oem: "", plant: "", partNumber: "", projectCode: "" },
  contacts: { customerTechLead: "", customerPurchasing: "", ourProjectManager: "", ourSystemLead: "", ourQualityLead: "", ourSales: "" },
  commercial: { rfiNumber: "", rfiDate: "", rfqNumber: "", rfqDate: "", quoteRef: "", targetPrice: "", annualVolumes: "", poRef: "" },
  milestones: { kickoff: "", aSample: "", bSample: "", cSample: "", dv: "", pv: "", ppap: "", sop: "" },
  technical: { mcu: "", autosar: "", networks: [], supplyVoltage: "", temperatureRange: "" },
  compliance: { asil: "", cybersecurity: "", aspice: "", customerStandards: "" },
  updatedAt: "",
});

/** KX-<yy>-<short ECU tag>-001, offered until the engineer types a code of their own. */
export function suggestCode(ecu: string, abbr: string, now = new Date()): string {
  const tag = (abbr || ecu.split(/[\s–-]+/).filter((w) => /^[A-Za-z]/.test(w)).map((w) => w[0]).join(""))
    .replace(/[^A-Za-z0-9]/g, "").toUpperCase().slice(0, 4) || "ECU";
  return `KX-${String(now.getFullYear()).slice(2)}-${tag}-001`;
}

function Count({ n, of }: { n: number; of: number }) {
  return (
    <span className="pi-count">
      <span>{n === of ? "Complete" : `${n} of ${of}`}</span>
      <span className="pi-bar" aria-hidden><i style={{ width: `${of ? Math.round((n / of) * 100) : 0}%` }} /></span>
    </span>
  );
}

interface Props {
  project: Pick<Project, "id" | "name">;
  facts: SetupFacts | null;
  /** shows the ECU step again, to change the ECU */
  onChangeEcu?: () => void;
}

export function ProjectInfoPanel({ project, facts, onChangeEcu }: Props) {
  const [info, setInfo] = useState<ProjectInfo | null>(null);
  const [docs, setDocs] = useState<ProjectDocuments | null>(null);
  const [state, setState] = useState<"" | "saving" | "saved" | "error">("");
  const [error, setError] = useState("");
  const [removing, setRemoving] = useState<{ slot: DocSlot; name: string } | null>(null);
  const dirty = useRef(false);
  const latest = useRef<ProjectInfo | null>(null);
  latest.current = info;

  useEffect(() => {
    let alive = true;
    projectInfoClient.get(project.id).then((i) => { if (alive) setInfo(i); }).catch(() => { if (alive) setInfo(empty()); });
    projectInfoClient.documents(project.id).then((d) => { if (alive) setDocs(d); }).catch(() => undefined);
    return () => { alive = false; };
  }, [project.id]);

  const save = async () => {
    const now = latest.current;
    if (!now || !dirty.current) return;
    dirty.current = false;
    setState("saving");
    try {
      await projectInfoClient.save(project.id, now);
      setState("saved"); setError("");
    } catch (e) {
      dirty.current = true;
      setState("error"); setError(e instanceof Error ? e.message : String(e));
    }
  };
  // saves itself a moment after a change, on leaving a field, and when the area closes
  useEffect(() => {
    if (!dirty.current) return;
    const t = setTimeout(() => void save(), 700);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [info]);
  useEffect(() => () => { void save(); }, []);   // eslint-disable-line react-hooks/exhaustive-deps

  const change = (fn: (i: ProjectInfo) => ProjectInfo) => {
    dirty.current = true;
    setInfo((i) => (i ? fn(i) : i));
  };
  const setField = (section: Section, key: string, value: string | string[]) =>
    change((i) => ({ ...i, [section]: { ...i[section], [key]: value } }));

  const code = useMemo(() => suggestCode(facts?.ecu ?? "", facts?.ecuAbbr ?? ""), [facts?.ecu, facts?.ecuAbbr]);
  const mcuKnown = !!facts?.mcu;
  const netsKnown = (facts?.networks.length ?? 0) > 0;

  if (!info) return <p className="pi-note">Loading the project information…</p>;

  const filled = (section: Section, f: Field) => !!String((info[section] as Record<string, unknown>)[f.key] ?? "").trim();
  const cardCounts = CARDS.map((c) => ({ id: c.id, n: c.fields.filter((f) => filled(c.id, f)).length, of: c.fields.length }));
  const tech = info.technical;
  const techN = [mcuKnown || !!tech.mcu, !!tech.autosar, netsKnown || tech.networks.length > 0, !!tech.supplyVoltage, !!tech.temperatureRange]
    .filter(Boolean).length;
  const docN = docs ? DOC_SLOTS.filter((s) => docs[s].length > 0).length : 0;
  const total = cardCounts.reduce((a, c) => a + c.of, 0) + 5 + DOC_SLOTS.length + 2;
  const done = cardCounts.reduce((a, c) => a + c.n, 0) + techN + docN + (info.projectCode ? 1 : 0) + (info.status ? 1 : 0);

  const input = (section: Section, f: Field) => {
    const v = String((info[section] as Record<string, unknown>)[f.key] ?? "");
    const id = `pinfo-${section}-${f.key}`;
    return (
      <label className="pi-field" key={f.key} htmlFor={id}>
        <span>{f.label}</span>
        {f.kind === "choice" ? (
          <select id={id} className="pi-input" value={v} onChange={(e) => setField(section, f.key, e.target.value)} onBlur={() => void save()}>
            <option value="">Not set</option>
            {f.options!.map((o) => <option key={o} value={o}>{o}</option>)}
          </select>
        ) : (
          <input id={id} className="pi-input" type={f.kind === "date" ? "date" : "text"} maxLength={300} value={v}
            onChange={(e) => setField(section, f.key, e.target.value)} onBlur={() => void save()} />
        )}
      </label>
    );
  };

  const addDocs = async (slot: DocSlot, files: FileList | null) => {
    if (!files?.length) return;
    try {
      await projectInfoClient.addDocuments(project.id, slot, [...files]);
      setDocs(await projectInfoClient.documents(project.id));
      setError("");
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  };
  const removeDoc = async (slot: DocSlot, name: string) => {
    setRemoving(null);
    try {
      await projectInfoClient.removeDocument(project.id, slot, name);
      setDocs(await projectInfoClient.documents(project.id));
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  };

  return (
    <section className="pi" aria-label="Project information">
      <div className="pi-strip">
        <div className="pi-fact"><span>Project</span><strong>{project.name}</strong></div>
        <div className="pi-fact"><span>Domain</span><strong>{facts?.domain || "Not set"}</strong><small>Chosen at creation</small></div>
        <div className="pi-fact">
          <span>ECU</span><strong>{facts?.ecu || "Not set"}</strong>
          {onChangeEcu && <button type="button" className="pi-link" onClick={onChangeEcu}>Change</button>}
        </div>
        <label className="pi-fact pi-fact--code" htmlFor="pinfo-code">
          <span>Project code</span>
          <input id="pinfo-code" className="pi-input" maxLength={300} placeholder={code} value={info.projectCode}
            onChange={(e) => change((i) => ({ ...i, projectCode: e.target.value }))} onBlur={() => void save()} />
          {!info.projectCode && (
            <button type="button" className="pi-link" onClick={() => change((i) => ({ ...i, projectCode: code }))}>Use {code}</button>
          )}
        </label>
        <div className="pi-fact pi-fact--status">
          <span id="pinfo-status">Project status</span>
          <div className="pi-chips" role="radiogroup" aria-labelledby="pinfo-status">
            {STATUSES.map((s) => (
              <button key={s} type="button" role="radio" aria-checked={info.status === s}
                className={`pi-chip ${info.status === s ? "is-on" : ""}`}
                onClick={() => change((i) => ({ ...i, status: i.status === s ? "" : s }))}>{s}</button>
            ))}
          </div>
          {!info.status && <small>Not set</small>}
        </div>
        <span className={`pi-saved pi-saved--${state || "idle"}`} role="status">
          {state === "saving" ? "Saving…" : state === "saved" ? "Saved" : state === "error" ? "Not saved" : ""}
        </span>
      </div>
      {error && <p className="pi-error" role="alert">{error}</p>}

      <div className="pi-grid">
        {CARDS.map((c) => {
          const cc = cardCounts.find((x) => x.id === c.id)!;
          return (
            <section key={c.id} className="pi-card" aria-labelledby={`pinfo-h-${c.id}`}>
              <header className="pi-card__head"><h3 id={`pinfo-h-${c.id}`}>{c.title}</h3><Count n={cc.n} of={cc.of} /></header>
              <div className="pi-card__body">{c.fields.map((f) => input(c.id, f))}</div>
            </section>
          );
        })}

        <section className="pi-card" aria-labelledby="pinfo-h-technical">
          <header className="pi-card__head"><h3 id="pinfo-h-technical">Technical baseline</h3><Count n={techN} of={5} /></header>
          <div className="pi-card__body">
            {mcuKnown ? (
              <div className="pi-field"><span>MCU</span><output className="pi-ro">{facts!.mcu}</output><small>From the chosen board</small></div>
            ) : input("technical", { key: "mcu", label: "MCU (planned)" })}
            {input("technical", { key: "autosar", label: "AUTOSAR version" })}
            <div className="pi-field">
              <span id="pinfo-nets">Networks</span>
              {netsKnown ? (
                <><output className="pi-ro">{facts!.networks.join(", ")}</output><small>From the Networks step</small></>
              ) : (
                <div className="pi-chips" role="group" aria-labelledby="pinfo-nets">
                  {NETWORKS.map((n) => {
                    const on = tech.networks.includes(n);
                    return (
                      <button key={n} type="button" aria-pressed={on} className={`pi-chip ${on ? "is-on" : ""}`}
                        onClick={() => setField("technical", "networks", on ? tech.networks.filter((x) => x !== n) : [...tech.networks, n])}>{n}</button>
                    );
                  })}
                </div>
              )}
            </div>
            {input("technical", { key: "supplyVoltage", label: "Supply voltage", kind: "choice", options: ["12 V", "24 V", "48 V"] })}
            {input("technical", { key: "temperatureRange", label: "Temperature range" })}
          </div>
        </section>

        <section className="pi-card" aria-labelledby="pinfo-h-docs">
          <header className="pi-card__head"><h3 id="pinfo-h-docs">Documents</h3><Count n={docN} of={DOC_SLOTS.length} /></header>
          <div className="pi-card__body">
            {DOC_SLOTS.map((slot) => (
              <div key={slot} className="pi-doc">
                <div className="pi-doc__head">
                  <span>{DOC_LABEL[slot]}</span>
                  <label className="pi-link pi-upload">
                    Add files
                    <input type="file" multiple aria-label={`Add files to ${DOC_LABEL[slot]}`}
                      onChange={(e) => { void addDocs(slot, e.target.files); e.target.value = ""; }} />
                  </label>
                </div>
                <ul className="pi-doc__list" aria-label={DOC_LABEL[slot]}>
                  {(docs?.[slot] ?? []).map((d) => (
                    <li key={d.name}>
                      <span className="pi-doc__name">{d.name}</span>
                      <small>{new Date(d.addedAt).toLocaleDateString()}</small>
                      {removing?.slot === slot && removing.name === d.name ? (
                        <span className="pi-doc__confirm">
                          Remove?
                          <button type="button" className="pi-link" onClick={() => void removeDoc(slot, d.name)}>Yes, remove</button>
                          <button type="button" className="pi-link" onClick={() => setRemoving(null)}>Keep</button>
                        </span>
                      ) : (
                        <button type="button" className="pi-link" aria-label={`Remove ${d.name}`} onClick={() => setRemoving({ slot, name: d.name })}>Remove</button>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            ))}
            <small className="pi-note">Kept with the project as they are; not read as requirements.</small>
          </div>
        </section>

        <section className="pi-card" aria-labelledby="pinfo-h-studio">
          <header className="pi-card__head"><h3 id="pinfo-h-studio">Studio settings</h3></header>
          <div className="pi-card__body">
            <div className="pi-field"><span>Storage folder</span><output className="pi-ro pi-ro--path">{facts?.folder || "Not set"}</output></div>
            <ProjectAgentSettingsCard projectId={project.id} />
          </div>
        </section>
      </div>

      <footer className="pi-foot">
        <span>{done} of {total} fields filled</span>
        <span className="pi-bar pi-bar--wide" aria-hidden><i style={{ width: `${Math.round((done / total) * 100)}%` }} /></span>
      </footer>
    </section>
  );
}
