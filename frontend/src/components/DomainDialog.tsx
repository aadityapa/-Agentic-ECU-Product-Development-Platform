import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ecuSelectClient, type CatalogEcu } from "../api/ecuSelectClient";
import { workspaceClient, type DomainSuggestion } from "../api/workspaceClient";
import { domainsOf, ecuMatches } from "./Wizard/wizardModel";

// "Which vehicle domain is this ECU in?" asked once, in a pop-up, when a project is made (engineer, 2026-12-07);
// also once for an older project that has no domain yet. The picker is the set-up's Domain step: suggestions from
// the project name, search over domains and ECU names, the domain list, and a domain of the engineer's own.

interface Props {
  /** the project's name: the suggestions come from it */
  name: string;
  /** a domain picked: its name, and whether it is the engineer's own (not in the catalogue) */
  onPick: (domain: string, own: boolean) => void;
  onCancel: () => void;
  /** the domain already chosen, if any */
  value?: string;
}

export function DomainDialog({ name, onPick, onCancel, value = "" }: Props) {
  const [catalog, setCatalog] = useState<CatalogEcu[]>([]);
  const [failed, setFailed] = useState("");
  const [suggested, setSuggested] = useState<DomainSuggestion[]>([]);
  const [suggestedBy, setSuggestedBy] = useState("");
  const [q, setQ] = useState("");
  const [own, setOwn] = useState("");
  const box = useRef<HTMLDivElement>(null);
  const domains = useMemo(() => domainsOf(catalog), [catalog]);

  useEffect(() => {
    let alive = true;
    ecuSelectClient.catalog().then((c) => { if (alive) setCatalog(c); })
      .catch((e) => { if (alive) setFailed(e instanceof Error ? e.message : String(e)); });
    const n = name.trim();
    if (n) {
      workspaceClient.suggestDomain(n)
        .then((r) => {
          if (!alive) return;
          setSuggested(r.suggestions); setSuggestedBy(r.provider);
          return workspaceClient.suggestDomain(n, true).then((ai) => {
            if (alive && ai.provider === "openai") { setSuggested(ai.suggestions); setSuggestedBy(ai.provider); }
          });
        })
        .catch(() => undefined);
    }
    return () => { alive = false; };
  }, [name]);

  // a real dialog: focus starts inside, Tab stays inside, Esc closes
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    box.current?.querySelector<HTMLElement>("input")?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.preventDefault(); onCancel(); return; }
      if (e.key !== "Tab" || !box.current) return;
      const f = [...box.current.querySelectorAll<HTMLElement>("button:not([disabled]), input:not([disabled])")];
      if (!f.length) return;
      const first = f[0], last = f[f.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    };
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("keydown", onKey); prev?.focus?.(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const query = q.trim();
  const hits = query ? catalog.filter((e) => ecuMatches(e, query)) : [];
  const shown = query
    ? domains.filter((d) => d.name.toLowerCase().includes(query.toLowerCase()) || hits.some((e) => e.category === d.name))
    : domains;
  const pickOwn = () => {
    const d = own.trim();
    if (!d) return;
    const known = domains.find((x) => x.name.toLowerCase() === d.toLowerCase())?.name;
    onPick(known ?? d, !known);
  };

  return createPortal(
    <div className="modal__backdrop domdlg__veil" onClick={onCancel}>
      <div ref={box} className="modal modal--wide domdlg" role="dialog" aria-modal="true" aria-labelledby="domdlg-h"
        onClick={(e) => e.stopPropagation()}>
        <h3 id="domdlg-h" className="modal__title">Which vehicle domain is this ECU in?</h3>
        <p className="modal__muted">Asked once for the project. Pick a domain, or search for the ECU by name.</p>
        <input
          className="wiz__input wiz__search"
          type="search"
          aria-label="Search domains and ECUs"
          placeholder="Search domains and ECUs, for example ABS, cluster or gateway"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <div className="domdlg__body">
          {failed && <p className="wiz__error" role="alert">The domains could not be loaded. ({failed})</p>}
          {!query && suggested.length > 0 && (
            <div className="wiz__suggest">
              <div className="wiz__suggest-head">
                <h4 className="wiz__h3">Suggested for “{name.trim()}”</h4>
                <span className="wiz__hint">{suggestedBy === "openai" ? "AI suggestion" : "From the project name"}</span>
              </div>
              <div className="wiz__suggest-list">
                {suggested.map((sg) => (
                  <button key={sg.domain} type="button" className={`wiz__sugg ${value === sg.domain ? "is-on" : ""}`}
                    onClick={() => onPick(sg.domain, false)}>
                    <span>{sg.domain}</span>
                    {sg.reason && <small>{sg.reason}</small>}
                  </button>
                ))}
              </div>
            </div>
          )}
          {query && shown.length === 0 && hits.length === 0 && (
            <p className="wiz__empty">Nothing matches “{query}”. Try an ECU name such as ABS, or a domain such as body.</p>
          )}
          {hits.length > 0 && (
            <div className="wiz__section">
              <h4 className="wiz__h3">ECUs matching “{query}”</h4>
              <ul className="wiz__ecus" aria-label="Matching ECUs">
                {hits.slice(0, 8).map((e) => (
                  <li key={e.no}>
                    <button type="button" className="wiz__ecu" onClick={() => onPick(e.category, false)}>
                      <span className="wiz__ecu-name">{e.name}</span>
                      <span className="wiz__ecu-fn">{e.category}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <div className="wiz__domains" role="group" aria-label="Vehicle domains">
            {shown.map((d) => (
              <button key={d.name} type="button" className={`wiz__domain ${value === d.name ? "is-on" : ""}`}
                onClick={() => onPick(d.name, false)}>
                <span className="wiz__domain-name">{d.name}</span>
                <span className="wiz__domain-eg">
                  {d.ecus.slice(0, 3).map((e) => e.abbr ?? e.name.replace(/ (ECU|Module|Control Module)$/, "")).join(", ")
                    + (d.ecus.length > 3 ? ` and ${d.ecus.length - 3} more` : "")}
                </span>
              </button>
            ))}
          </div>
        </div>
        <form className="wiz__own" onSubmit={(e) => { e.preventDefault(); pickOwn(); }}>
          <input className="wiz__input" aria-label="Add your own domain" placeholder="Domain not listed? Type your own"
            maxLength={60} value={own} onChange={(e) => setOwn(e.target.value)} />
          <button className="btn btn--sm" type="submit" disabled={!own.trim()}>Use this domain</button>
        </form>
        <div className="modal__actions">
          <button type="button" className="btn" onClick={onCancel}>Cancel</button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
