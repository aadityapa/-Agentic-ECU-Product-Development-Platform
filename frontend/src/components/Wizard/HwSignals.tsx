import { Fragment, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import type { RequirementSignal } from "../../api/ecuSelectClient";
import { applyMerges, countsOf, defaultKeep, directionOf, groupsOf, redundantPairs, suggestDuplicates, type SignalMerge } from "./hwSignals";
import { KIND, type Kind } from "./wizardModel";

// The hardware signals of the documents, finalized before the pins are mapped: the engineer
// marks which signals are the same wire, gives each group one name and merges it (after a
// confirmation). The pin counts follow the merged list; more than the board has is a warning.

const kindOf = (s: RequirementSignal) => (KIND[s.kind as Kind] ? (s.kind as Kind) : "other");
const where = (s: RequirementSignal) => [s.document, s.source === "table" ? s.quote : ""].filter(Boolean).join(", ");
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function HwSignals({ signals, merges, onMerges, links, onLinks, resources, boardName, onUseCounts }: {
  /** The hardware signals as the documents name them (before any merge). */
  signals: RequirementSignal[];
  merges: SignalMerge[];
  onMerges: (m: SignalMerge[]) => void;
  /** The duplicates marked and not merged yet: kept by the wizard, so a tab change keeps them. */
  links: Record<string, string[]>;
  onLinks: (l: Record<string, string[]>) => void;
  /** What the board has, by kind; null while the board is still open. */
  resources: Record<string, number> | null;
  boardName: string;
  /** "Set the counts to these": the pin counts of the merged list. */
  onUseCounts: (counts: Record<string, number>) => void;
}) {
  const setLinks = (fn: (cur: Record<string, string[]>) => Record<string, string[]>) => onLinks(fn(links));
  const [open, setOpen] = useState<string | null>(null);
  const [names, setNames] = useState<Record<string, string>>({});
  const [ask, setAsk] = useState<string | null>(null);

  const byId = useMemo(() => new Map(signals.map((s) => [s.id, s])), [signals]);
  const gone = useMemo(() => new Set(merges.flatMap((m) => m.members)), [merges]);
  const live = signals.filter((s) => !gone.has(s.id));
  const liveIds = new Set(live.map((s) => s.id));
  const liveKey = live.map((s) => s.id).join("|");
  const suggest = useMemo(() => suggestDuplicates(live), [liveKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const pairs = useMemo(() => redundantPairs(live), [liveKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const groups = groupsOf(links, liveIds).map((g) => g.sort((a, b) => signals.findIndex((s) => s.id === a) - signals.findIndex((s) => s.id === b)));
  const inGroup = new Map<string, string[]>();
  groups.forEach((g) => g.forEach((id) => inGroup.set(id, g)));
  const keyOf = (g: string[]) => g.join("+");
  const nameOf = (g: string[]) => names[keyOf(g)] ?? defaultKeep(g.map((id) => byId.get(id)!)).name;
  const linked = (a: string, b: string) => (links[a] ?? []).includes(b) || (links[b] ?? []).includes(a);
  const toggle = (a: string, b: string) => setLinks((cur) => {
    const next = { ...cur };
    if (linked(a, b)) {
      // out of the group: every link to it goes
      for (const k of Object.keys(next)) next[k] = next[k].filter((x) => x !== b);
      delete next[b];
    } else next[a] = [...(next[a] ?? []), b];
    return next;
  });

  const finalList = applyMerges(signals, merges);
  const counts = countsOf(finalList, resources);
  const over = counts.filter((c) => c.over > 0);
  const suggested = live.filter((s) => (suggest[s.id] ?? []).some((o) => !linked(s.id, o))).length;

  /** The signal a group keeps: the one whose name was chosen, else the one from a table. */
  const keeper = (g: string[]) => {
    const members = g.map((id) => byId.get(id)!);
    return members.find((s) => s.name === nameOf(g).trim()) ?? defaultKeep(members);
  };
  const merge = (g: string[]) => {
    const name = nameOf(g).trim();
    const keep = keeper(g);
    onMerges([...merges, { keep: keep.id, name: name || keep.name, members: g }]);
    setLinks((cur) => {
      const next = { ...cur };
      for (const id of g) delete next[id];
      for (const k of Object.keys(next)) next[k] = next[k].filter((x) => !g.includes(x));
      return next;
    });
    setAsk(null);
    setOpen(null);
  };
  const asked = groups.find((g) => keyOf(g) === ask);

  // rows in document order; a merged group shows once, where its kept signal was
  const rows = signals.filter((s) => !gone.has(s.id) || merges.some((m) => m.keep === s.id));

  return (
    <div className="hws">
      <p className="hws__sum" role="status">
        <span><strong>{signals.length}</strong> hardware signals in the documents</span>
        <span><strong>{suggested}</strong> look like duplicates</span>
        <span><strong>{groups.length}</strong> marked, not merged</span>
        <span><strong>{merges.length}</strong> merged</span>
        <span><strong>{finalList.length}</strong> signals after the merge</span>
      </p>
      <div className="hws__cols">
        <div className="hws__tablewrap">
          <table className="hws__table" aria-label="Hardware signals">
            <thead>
              <tr><th>Signal</th><th>Type</th><th>Details</th><th>Source</th><th>Duplicates</th></tr>
            </thead>
            <tbody>
              {rows.map((s) => {
                const m = merges.find((x) => x.keep === s.id);
                const k = kindOf(s);
                if (m) {
                  const others = m.members.filter((id) => id !== s.id).map((id) => byId.get(id)?.name).filter(Boolean);
                  return (
                    <tr key={s.id} className="is-merged">
                      <td>
                        <div className="hws__name">{m.name}</div>
                        <div className="hws__ok">Merged: {others.join(", ")} removed</div>
                      </td>
                      <td><span className="hws__kind" style={{ borderColor: KIND[k].color }}>{KIND[k].short || "?"}</span></td>
                      <td className="hws__dim">{[s.device, s.option, s.details].filter(Boolean).join(", ") || "—"}</td>
                      <td className="hws__src">{m.members.map((id) => byId.get(id)).filter(Boolean).map((x) => where(x!)).filter((v, i, a) => a.indexOf(v) === i).join("; ")}</td>
                      <td>
                        <button type="button" className="btn btn--sm btn--ghost" aria-label={`Undo the merge of ${m.name}`}
                          onClick={() => onMerges(merges.filter((x) => x !== m))}>Undo merge</button>
                      </td>
                    </tr>
                  );
                }
                const g = inGroup.get(s.id);
                const sug = (suggest[s.id] ?? []).filter((o) => !linked(s.id, o));
                const marked = g ? g.length - 1 : 0;
                const isOpen = open === s.id;
                const options = live.filter((o) => o.id !== s.id && (directionOf(o) === directionOf(s) || !directionOf(s) || !directionOf(o)))
                  .sort((a, b) => Number((suggest[s.id] ?? []).includes(b.id)) - Number((suggest[s.id] ?? []).includes(a.id)));
                return (
                  <Fragment key={s.id}>
                    <tr className={g ? "is-marked" : ""}>
                      <td>
                        <div className="hws__name">{s.name}</div>
                        {sug.length > 0 && <div className="hws__hint">Looks like the same wire as {sug.map((id) => byId.get(id)!.name).join(", ")}</div>}
                        {(pairs[s.id] ?? []).length > 0 && (
                          <div className="hws__note">A numbered pair with {pairs[s.id].map((id) => byId.get(id)!.name).join(", ")}: usually a redundant sensor or a second channel. Keep both unless it is the same wire.</div>
                        )}
                      </td>
                      <td><span className="hws__kind" style={{ borderColor: KIND[k].color }}>{KIND[k].short || "?"}</span></td>
                      <td className="hws__dim">{[s.device, s.option, s.details].filter(Boolean).join(", ") || "—"}</td>
                      <td className="hws__src" title={s.quote}>{where(s) || "—"}</td>
                      <td>
                        <button type="button" className={`btn btn--sm hws__dup ${marked ? "is-on" : sug.length ? "is-sug" : ""}`}
                          aria-expanded={isOpen} aria-label={`Duplicates of ${s.name}`} onClick={() => setOpen(isOpen ? null : s.id)}>
                          {marked ? `${marked} marked` : sug.length ? `Mark duplicates (${sug.length} suggested)` : "Mark duplicates"} ▾
                        </button>
                      </td>
                    </tr>
                    {isOpen && (
                      <tr className="hws__pickrow">
                        <td colSpan={5}>
                          <fieldset className="hws__pick">
                            <legend>Same wire as {s.name}? Signals {directionOf(s) === "in" ? "read by" : directionOf(s) === "out" ? "driven by" : "of"} the ECU are listed.</legend>
                            <div className="hws__opts">
                              {options.map((o) => (
                                <label key={o.id} className={(suggest[s.id] ?? []).includes(o.id) ? "is-sug" : ""}>
                                  <input type="checkbox" checked={!!g?.includes(o.id)} onChange={() => toggle(s.id, o.id)} aria-label={`${o.name} is the same wire as ${s.name}`} />
                                  <span>
                                    <span className="hws__name">{o.name}</span>
                                    <span className="hws__dim">{KIND[kindOf(o)].short || "?"}, {where(o) || "no source"}</span>
                                    {o.kind !== s.kind && <span className="hws__warn">Another type: check before merging</span>}
                                  </span>
                                </label>
                              ))}
                              {options.length === 0 && <span className="hws__dim">No other signal in the same direction.</span>}
                            </div>
                            <button type="button" className="btn btn--sm btn--primary" onClick={() => setOpen(null)}>Done</button>
                          </fieldset>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>

        <aside className="hws__side">
          <section className="hws__box" aria-label="Duplicates to merge">
            <h3 className="wiz__h3">Duplicates to merge</h3>
            <p className="wiz__hint">Each group becomes one signal under the name you choose. The others are removed after you confirm.</p>
            {groups.length > 0 && (
              <p className="hws__pending" role="alert">
                {groups.length === 1 ? "1 group is marked and not merged" : `${groups.length} groups are marked and not merged`}: merge {groups.length === 1 ? "it" : "them"} or clear the marks to go on.
              </p>
            )}
            {groups.length === 0 && <p className="hws__empty">No group yet. Open "Mark duplicates" on a signal; the yellow ones look like duplicates.</p>}
            {groups.map((g) => {
              const key = keyOf(g), name = nameOf(g);
              const kinds = [...new Set(g.map((id) => byId.get(id)!.kind))];
              return (
                <div className="hws__group" key={key} role="group" aria-label={`Group of ${name}`}>
                  <strong>{plural(g.length, "signal")}, one wire</strong>
                  <fieldset>
                    <legend>Common name</legend>
                    {g.map((id) => (
                      <label key={id} className="hws__radio">
                        <input type="radio" name={key} checked={byId.get(id)!.name === name} onChange={() => setNames((n) => ({ ...n, [key]: byId.get(id)!.name }))} />
                        <span className="hws__name">{byId.get(id)!.name}</span> <span className="hws__dim">{byId.get(id)!.document}</span>
                      </label>
                    ))}
                    <label className="wiz__f">
                      <span>Or type a name</span>
                      <input className="wiz__input wiz__input--sm" value={name} aria-label={`Common name for ${g.map((id) => byId.get(id)!.name).join(", ")}`}
                        onChange={(e) => setNames((n) => ({ ...n, [key]: e.target.value }))} />
                    </label>
                  </fieldset>
                  {kinds.length > 1 && <p className="hws__warn">The signals have different types. The merged one takes the type of {name}.</p>}
                  <div className="hws__groupbtns">
                    <button type="button" className="btn btn--sm btn--ghost" aria-label={`Clear the marks of ${name}`}
                      onClick={() => setLinks((cur) => {
                        const next = { ...cur };
                        for (const id of g) delete next[id];
                        for (const k of Object.keys(next)) next[k] = next[k].filter((x) => !g.includes(x));
                        return next;
                      })}>Clear the marks</button>
                    <button type="button" className="btn btn--sm btn--primary" disabled={!name.trim()} onClick={() => setAsk(key)}>Merge into {name.trim() || "…"}</button>
                  </div>
                </div>
              );
            })}
          </section>

          <section className="hws__box" aria-label="Pins needed">
            <h3 className="wiz__h3">Pins needed after the merge</h3>
            <p className="wiz__hint">{resources ? `Against ${boardName}.` : "The board is chosen later: the counts are compared then."}</p>
            <ul className="hws__counts">
              {counts.map((c) => (
                <li key={c.kind}>
                  <div className="hws__count"><span>{c.label}</span><span><strong>{c.n}</strong>{resources ? ` of ${c.cap}` : ""}</span></div>
                  {resources && <div className="hws__bar" aria-hidden="true"><i style={{ width: `${Math.min(100, c.cap ? (c.n / c.cap) * 100 : 100)}%`, background: c.over ? "var(--err)" : KIND[c.kind].color }} /></div>}
                  {c.over > 0 && <div className="hws__over">{c.over} more than the board has</div>}
                </li>
              ))}
            </ul>
            {over.length > 0 && (
              <p className="wiz__fit wiz__fit--partial" role="alert">
                The signals need more pins than {boardName} has ({over.map((c) => `${c.over} ${c.label.toLowerCase()}${c.over === 1 ? "" : "s"}`).join(", ")}).
                You can go on: the signals without a pin are listed on the Pins step, to leave out or to place off-board.
              </p>
            )}
            <button type="button" className="btn btn--sm" disabled={!counts.length}
              onClick={() => onUseCounts(Object.fromEntries(counts.map((c) => [c.kind, c.n])))}>Set the counts to these</button>
          </section>
        </aside>
      </div>

      {asked && createPortal(
        <div className="fned__veil" role="presentation">
          <div className="fned fned--small" role="alertdialog" aria-modal="true" aria-label="Merge duplicate signals">
            <header><h2>Merge into {nameOf(asked).trim()}?</h2></header>
            <div className="fned__body fned__review">
              <section>
                <p>These are one wire. <strong>{nameOf(asked).trim()}</strong> stays; these are removed from the signal list:</p>
                <ul>
                  {asked.map((id) => byId.get(id)!).filter((s) => s.id !== keeper(asked).id)
                    .map((s) => <li key={s.id}><span className="hws__name">{s.name}</span> <span className="hws__dim">from {where(s) || "the documents"}</span></li>)}
                </ul>
                <p className="wiz__hint">The pin step and the project use {nameOf(asked).trim()}. The documents themselves are not changed. You can undo the merge here.</p>
              </section>
            </div>
            <footer>
              <button type="button" className="btn" onClick={() => setAsk(null)}>Cancel</button>
              <button type="button" className="btn btn--primary" autoFocus onClick={() => merge(asked)}>Merge and remove {plural(asked.length - 1, "duplicate")}</button>
            </footer>
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
}
