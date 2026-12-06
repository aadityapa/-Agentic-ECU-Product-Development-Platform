import { useMemo, useState } from "react";
import type { KarnexVariant } from "../../api/ecuSelectClient";
import { boardChannels, judge, type BoardChannel, type Proposal, type SignalChoice } from "./signalPins";
import { COUNT_KINDS, KIND, type AssignedPin, type Kind } from "./wizardModel";

// The final pin mapping: every finalized hardware signal and every network bus, with the
// connector drawn beside the list. A pin takes only what its HSIS function allows: a pin of
// another function is not offered (it is shown with the reason), so an ADC input never ends up
// driving a digital output. Signals the board has no pin left for are a warning, not a stop.

export interface BusRow { key: string; kind: "can" | "lin"; name: string; channel: string | null }

const HOW_TEXT: Record<Proposal["how"], string> = {
  user: "Your choice", named: "Pin named in the document", mcu: "MCU pin named in the document",
  name: "Name match", order: "Next free pin", substitute: "Spare driver", none: "No pin",
};
const WHAT: Partial<Record<Kind, string>> = {
  power: "a battery supply pin", gnd: "a ground pin", supply: "a sensor supply output", nc: "not connected on this board", ign: "the ignition input",
};
const pinsText = (c: BoardChannel) => c.pins.join(" / ");

export function PinMapping({ variant, proposals, buses, pins, typed = {}, onChoose, onConfirmAll, onRename, onBus, onBusName }: {
  variant: KarnexVariant;
  proposals: Proposal[];
  buses: BusRow[];
  /** Every connector pin as it is used now (for the drawing). */
  pins: AssignedPin[];
  /** Names as typed (an empty field stays empty while typing; the signal keeps its name meanwhile). */
  typed?: Record<string, string>;
  /** null takes the engineer's decision back: the signal is proposed again. */
  onChoose: (signalId: string, choice: SignalChoice | null) => void;
  onConfirmAll: () => void;
  onRename: (signalId: string, name: string) => void;
  onBus: (key: string, channel: string) => void;
  onBusName: (key: string, name: string) => void;
}) {
  const chans = useMemo(() => boardChannels(variant), [variant]);
  const byId = useMemo(() => new Map(chans.map((c) => [c.id, c])), [chans]);
  const [sel, setSel] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ text: string; bad: boolean } | null>(null);

  // who is on each channel: a named signal or a bus
  const owner = new Map<string, string>();
  for (const p of proposals) if (p.channel && !p.skipped && !owner.has(p.channel.id)) owner.set(p.channel.id, p.signal.name);
  for (const b of buses) if (b.channel && !owner.has(b.channel)) owner.set(b.channel, b.name);

  const selSig = proposals.find((p) => p.signal.id === sel) ?? null;
  const selBus = buses.find((b) => b.key === sel) ?? null;
  /** May the selected row go on channel c? */
  const allows = (c: BoardChannel): { ok: boolean; why: string } => {
    if (selBus) return c.kind === selBus.kind ? { ok: true, why: "" }
      : { ok: false, why: `${pinsText(c)} is ${KIND[c.kind].label.toLowerCase()} in the HSIS: ${selBus.name} needs a ${KIND[selBus.kind].label} pin.` };
    if (selSig) {
      const j = judge(selSig.signal, c);
      return j.fit === "mismatch" ? { ok: false, why: j.note } : { ok: true, why: j.note };
    }
    return { ok: true, why: "" };
  };

  const open = proposals.filter((p) => !p.confirmed && p.channel && !p.skipped).length;
  const noPin = proposals.filter((p) => !p.channel && !p.skipped);
  const busNoPin = buses.filter((b) => !b.channel);
  const skip = (id: string) => onChoose(id, { channel: null, confirmed: true, skipped: true });
  const skipped = proposals.filter((p) => p.skipped).length;
  const placed = proposals.filter((p) => p.channel && !p.skipped).length + buses.filter((b) => b.channel).length;
  const freePins = chans.filter((c) => COUNT_KINDS.includes(c.kind) && !owner.has(c.id)
    && !pins.some((x) => `${x.nativeKind}:${x.group}` === c.id && x.used)).length;
  // pins the documents name on a connector this board does not have: said once, not on every row
  const foreign = proposals.filter((p) => p.foreignPin && !p.skipped);
  const foreignConns = [...new Set(foreign.map((p) => (p.foreignPin ?? "").split(/[.:-]/)[0].toUpperCase()).filter(Boolean))];

  const clickPin = (p: AssignedPin) => {
    const where = `${p.connector}.${p.pin} (${p.boardSignal || "not connected"})`;
    const id = `${p.nativeKind}:${p.group}`;
    const c = byId.get(id);
    if (!COUNT_KINDS.includes(p.nativeKind) || !c) {
      setMsg({ text: `${where} is ${WHAT[p.nativeKind] ?? KIND[p.nativeKind].label.toLowerCase()}: no signal can be mapped to it.`, bad: true });
      return;
    }
    if (!sel) {
      setMsg({ text: `${where}: ${KIND[c.kind].label}${owner.get(id) ? `, used by ${owner.get(id)}` : ", free"}. Pick a signal on the left first.`, bad: false });
      return;
    }
    const a = allows(c);
    if (!a.ok) { setMsg({ text: `${where} cannot take it. ${a.why}`, bad: true }); return; }
    const was = owner.get(id);
    if (selBus) {
      onBus(selBus.key, id);
      setMsg({ text: `${selBus.name} → ${pinsText(c)}${was && was !== selBus.name ? `. ${was} goes to another ${KIND[c.kind].label} pin.` : ""}`, bad: false });
    } else if (selSig) {
      onChoose(selSig.signal.id, { channel: id, confirmed: true });
      setMsg({ text: `${selSig.signal.name} → ${pinsText(c)}${was && was !== selSig.signal.name ? `. ${was} gets another pin.` : ""}${a.why ? ` Check: ${a.why}` : ""}`, bad: false });
    }
  };

  // the connector drawing: each block as the board has it, row by row
  const drawing = (variant.connectors ?? []).map((c) => ({
    id: c.id, title: c.title,
    blocks: c.blocks.map((b) => {
      const cells = pins.filter((p) => p.connector === c.id && p.block === b.prefix);
      return { prefix: b.prefix, cols: Math.max(1, ...cells.map((x) => x.col + 1)), cells };
    }),
  }));
  const selChannel = selSig?.channel?.id ?? selBus?.channel ?? null;

  const pinSelect = (label: string, value: string, disabled: boolean, onPick: (id: string) => void,
    test: (c: BoardChannel) => { ok: boolean; why: string }, preferred: Kind[], me: string) => (
    <select className="wiz__input wiz__input--sm" aria-label={label} value={value} disabled={disabled} onChange={(e) => onPick(e.target.value)}>
      <option value="">Not on the board</option>
      {COUNT_KINDS.filter((k) => chans.some((c) => c.kind === k))
        .sort((a, b) => Number(preferred.includes(b)) - Number(preferred.includes(a)))
        .map((k) => (
          <optgroup key={k} label={KIND[k].label}>
            {chans.filter((c) => c.kind === k).map((c) => {
              const t = test(c), who = owner.get(c.id);
              return (
                <option key={c.id} value={c.id} disabled={!t.ok}>
                  {pinsText(c)} {c.boardSignals[0]}{!t.ok ? " (not allowed by the HSIS)" : t.why ? " (check)" : ""}{who && who !== me ? ` (now: ${who})` : ""}
                </option>
              );
            })}
          </optgroup>
        ))}
    </select>
  );

  return (
    <div className="pmap">
      <p className="pmap__sum" role="status" aria-label="Pin mapping summary">
        <span><strong>{placed}</strong> of {proposals.length + buses.length} placed</span>
        <span className={noPin.length + busNoPin.length ? "is-bad" : ""}><strong>{noPin.length + busNoPin.length}</strong> not placed</span>
        {skipped > 0 && <span><strong>{skipped}</strong> not considered</span>}
        <span><strong>{proposals.filter((p) => p.confirmed).length}</strong> of {proposals.length} decided</span>
        <span><strong>{freePins}</strong> signal pins left free</span>
      </p>
      <section className="pmap__list sigs" aria-label="Signals from your documents">
        <div className="wiz__section-head">
          <h3 className="wiz__h3">Signal to pin</h3>
          <div className="sigs__bulk">
            {noPin.length > 1 && (
              <button type="button" className="btn btn--sm btn--ghost" onClick={() => noPin.forEach((p) => skip(p.signal.id))}
                title="Leave out every signal the board has no pin for">Do not consider the {noPin.length} without a pin</button>
            )}
            {open > 0 && <button type="button" className="btn btn--sm" onClick={onConfirmAll}>Confirm all {open}</button>}
          </div>
        </div>
        <p className="wiz__hint">
          Rename a signal in its row. Pick its pin in the list, or select the row and click a pin on the connector: only the pins its HSIS
          function allows are offered. {proposals.length ? `${proposals.filter((p) => p.confirmed).length} of ${proposals.length} decided.` : ""}
        </p>
        {foreign.length > 0 && (
          <p className="pmap__foreign" role="note">
            Your documents name {foreign.length === 1 ? "a pin" : `${foreign.length} pins`} of connector{foreignConns.length === 1 ? "" : "s"}{" "}
            {foreignConns.join(", ")} ({foreign.slice(0, 3).map((p) => p.foreignPin).join(", ")}{foreign.length > 3 ? ", …" : ""}), which {variant.name} does not have:
            probably another harness. Those signals were placed by their function instead; check them before you confirm.
          </p>
        )}
        {(noPin.length > 0 || busNoPin.length > 0) && (
          <p className="wiz__fit wiz__fit--partial" role="alert">
            {noPin.length + busNoPin.length} {noPin.length + busNoPin.length === 1 ? "signal has" : "signals have"} no pin on {variant.name}:{" "}
            {[...noPin.map((p) => p.signal.name), ...busNoPin.map((b) => b.name)].join(", ")}. You can go on: {noPin.length + busNoPin.length === 1 ? "it stays" : "they stay"} off
            the board (wire {noPin.length + busNoPin.length === 1 ? "it" : "them"} off-board), or free a pin, or choose Do not consider.
          </p>
        )}
        <div className="pmap__tablewrap">
          <table className="wiz__pins sigs__table pmap__table">
            <thead><tr><th>Signal</th><th>Pin</th><th>Why this pin</th><th aria-label="Decision" /></tr></thead>
            <tbody>
              {proposals.map((p) => {
                const s = p.signal;
                const kind = (COUNT_KINDS.includes(s.kind as Kind) ? s.kind : null) as Kind | null;
                const choose = (channel: string | null, reason?: string) => onChoose(s.id, { channel, confirmed: true, ...(reason ? { reason } : {}) });
                return (
                  <tr key={s.id} className={`${p.skipped ? "is-skipped" : p.confirmed ? "is-ok" : p.channel ? "" : "is-none"} ${sel === s.id ? "is-selected" : ""}`}
                    onClick={() => setSel(s.id)} onFocus={() => setSel(s.id)}>
                    <td>
                      <div className="pmap__name">
                        {kind && <span className="wiz__swatch" style={{ background: KIND[kind].color }} />}
                        <input className="wiz__input wiz__input--sm" aria-label={`Name of ${s.name}`} value={typed[s.id] ?? s.name} disabled={p.skipped}
                          onChange={(e) => onRename(s.id, e.target.value)} />
                      </div>
                      <div className="sigs__meta">{kind ? KIND[kind].label : "Kind not recognised"}{s.device ? `, ${s.device}` : ""}{s.details ? `, ${s.details}` : ""}</div>
                      <div className="sigs__src" title={s.quote}>{s.document}{s.source === "table" && s.quote ? `, ${s.quote}` : ""}{s.pin ? `, asks for ${s.pin}` : ""}</div>
                    </td>
                    <td>
                      {pinSelect(`Pin for ${s.name}`, p.channel?.id ?? "", !!p.skipped, (id) => choose(id || null),
                        (c) => { const j = judge(s, c); return { ok: j.fit !== "mismatch", why: j.note }; },
                        kind === "pwmOut" ? ["pwmOut", "hbridge"] : kind ? [kind] : [], s.name)}
                      {p.channel && p.channel.mcu.length > 0 && (
                        <div className="sigs__mcu">MCU {p.channel.mcu.slice(0, 2).map((m) => `pin ${m.mcuPin}${m.pad ? ` ${m.pad}` : ""} (${m.function})`).join(", ")}</div>
                      )}
                    </td>
                    <td>
                      <div className="sigs__how">{HOW_TEXT[p.how]}</div>
                      <div className="sigs__why">{p.reason}</div>
                      {p.warning && <div className={p.channel ? "sigs__warn" : "sigs__bad"}>{p.fit === "caution" ? "Check. " : ""}{p.warning}</div>}
                    </td>
                    <td className="sigs__state">
                      {p.skipped ? (
                        <>
                          <span className="sigs__skipped">Not considered</span>
                          <button type="button" className="sigs__undo" onClick={() => onChoose(s.id, null)} aria-label={`Consider ${s.name} again`}>Consider again</button>
                        </>
                      ) : p.confirmed ? (
                        <>
                          <span className="sigs__ok">Confirmed</span>
                          <button type="button" className="sigs__undo" onClick={() => skip(s.id)} aria-label={`Do not consider ${s.name}`}>Do not consider</button>
                        </>
                      ) : (
                        <div className="sigs__btns">
                          {p.channel && <button type="button" className="btn btn--sm" onClick={() => choose(p.channel!.id, p.reason)} aria-label={`Confirm ${s.name}`}>Confirm</button>}
                          <button type="button" className="btn btn--sm btn--ghost" onClick={() => skip(s.id)} aria-label={`Do not consider ${s.name}`}>Do not consider</button>
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
              {buses.length > 0 && (
                <tr className="pmap__sep"><th colSpan={4} scope="rowgroup">Network pins (set up on the Networks step)</th></tr>
              )}
              {buses.map((b) => {
                const c = b.channel ? byId.get(b.channel) : null;
                return (
                  <tr key={b.key} className={`${c ? "is-ok" : "is-none"} ${sel === b.key ? "is-selected" : ""}`} onClick={() => setSel(b.key)} onFocus={() => setSel(b.key)}>
                    <td>
                      <div className="pmap__name">
                        <span className="wiz__swatch" style={{ background: KIND[b.kind].color }} />
                        <input className="wiz__input wiz__input--sm" aria-label={`Name of ${b.key.replace(":", " ").toUpperCase()}`} value={b.name}
                          onChange={(e) => onBusName(b.key, e.target.value)} />
                      </div>
                      <div className="sigs__meta">{b.kind === "can" ? "CAN H and CAN L" : "LIN"}</div>
                    </td>
                    <td>
                      {pinSelect(`Pin for ${b.key.replace(":", " ").toUpperCase()}`, b.channel ?? "", false, (id) => id && onBus(b.key, id),
                        (x) => ({ ok: x.kind === b.kind, why: "" }), [b.kind], b.name)}
                    </td>
                    <td><div className="sigs__why">{c ? `${KIND[b.kind].label} transceiver ${c.group} on ${pinsText(c)}` : `No ${KIND[b.kind].label} transceiver left on this board`}</div></td>
                    <td className="sigs__state">{c ? <span className="sigs__ok">On the board</span> : <span className="sigs__bad">No pin</span>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <section className={`pmap__missing ${noPin.length + busNoPin.length ? "" : "is-none"}`} aria-label="Not placed">
          <h4>Not placed: {noPin.length + busNoPin.length}</h4>
          {noPin.length + busNoPin.length === 0 ? <p>Every signal has a pin.</p> : (
            <ul>
              {noPin.map((p) => (
                <li key={p.signal.id}>
                  <button type="button" className="pmap__goto" onClick={() => setSel(p.signal.id)}>{p.signal.name}</button>: {p.reason}{p.warning ? `. ${p.warning}` : ""}
                </li>
              ))}
              {busNoPin.map((b) => (
                <li key={b.key}>
                  <button type="button" className="pmap__goto" onClick={() => setSel(b.key)}>{b.name}</button>: no {KIND[b.kind].label} transceiver left on {variant.name}
                </li>
              ))}
            </ul>
          )}
        </section>
      </section>

      <aside className="pmap__conn" aria-label="Connectors">
        <div className="pmap__sel" role="status">
          {selSig ? <>Mapping <strong>{selSig.signal.name}</strong>: green pins are allowed and free, dimmed pins are not allowed by the HSIS.</>
            : selBus ? <>Mapping <strong>{selBus.name}</strong>: choose a {KIND[selBus.kind].label} transceiver.</>
              : "Select a row to see the pins it may use."}
        </div>
        {msg && <p className={`pmap__msg ${msg.bad ? "is-bad" : ""}`} role="alert">{msg.text}</p>}
        {drawing.map((c) => (
          <section key={c.id} className="pmap__connector" aria-label={`Connector ${c.id}`}>
            <h4>{c.id} <span>{c.title}</span></h4>
            {c.blocks.map((b) => (
              <div key={b.prefix} className="pmap__grid" style={{ gridTemplateColumns: `repeat(${b.cols}, minmax(54px, 1fr))` }}>
                {b.cells.map((p) => {
                  const id = `${p.nativeKind}:${p.group}`;
                  const c2 = byId.get(id);
                  const usable = COUNT_KINDS.includes(p.nativeKind) && !!c2;
                  const a = sel && usable ? allows(c2!) : null;
                  const who = usable ? owner.get(id) : undefined;
                  const state = !sel ? "" : !usable || !a?.ok ? "is-no" : selChannel === id ? "is-mine" : who ? "is-taken" : "is-free";
                  return (
                    <button key={p.pin} type="button" className={`pmap__pin ${state} ${p.used ? "is-used" : ""}`}
                      style={{ gridRow: p.row + 1, gridColumn: p.col + 1, ["--k" as string]: KIND[p.nativeKind]?.color ?? "#556" }}
                      aria-label={`${p.connector}.${p.pin} ${p.boardSignal || "not connected"}${who ? `, ${who}` : ""}`}
                      title={[`${p.connector}.${p.pin} ${p.boardSignal || "not connected"}`, who, a && !a.ok ? a.why : ""].filter(Boolean).join("\n")} onClick={() => clickPin(p)}>
                      <span className="pmap__pinid">{p.pin}</span>
                      <span className="pmap__fn">{p.boardSignal || "—"}</span>
                      {(who || (p.used && COUNT_KINDS.includes(p.kind))) && <span className="pmap__sig">{who ?? p.label}</span>}
                    </button>
                  );
                })}
              </div>
            ))}
          </section>
        ))}
        <ul className="pmap__legend" aria-label="Pin functions">
          {(["di", "ai", "wss", "hsOut", "lsOut", "hbridge", "pwmOut", "can", "lin"] as Kind[]).filter((k) => chans.some((c) => c.kind === k)).map((k) => (
            <li key={k}><i style={{ background: KIND[k].color }} />{KIND[k].label}</li>
          ))}
          <li><i style={{ background: "#3a4350" }} />Supply, ground, not connected</li>
        </ul>
      </aside>
    </div>
  );
}
