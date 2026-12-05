import { useState } from "react";
import type { BoardPeripheral, PeripheralSetup } from "../../api/ecuSelectClient";

// MCU peripherals the software uses (SPI, I2C, FTM timers …): a count per
// peripheral the board's MCU offers, plus peripherals the engineer adds.

const clamp = (n: number) => Math.max(0, Math.min(99, n));

/** Counts of the catalogue peripherals (by id) and the engineer's own. */
export interface PeripheralState {
  counts: Record<string, number>;
  own: { name: string; count: number }[];
}
export const emptyPeripherals: PeripheralState = { counts: {}, own: [] };

/** What is saved: only peripherals in use, named as on the chosen board. */
export function toPeripheralSetup(state: PeripheralState, catalog: BoardPeripheral[]): PeripheralSetup[] {
  const listed = catalog
    .filter((p) => (state.counts[p.id] ?? 0) > 0)
    .map((p) => ({ id: p.id, name: p.label, count: state.counts[p.id], custom: false, note: p.instances }));
  const own = state.own
    .filter((p) => p.name.trim() && p.count > 0)
    .map((p) => ({ id: "", name: p.name.trim(), count: p.count, custom: true, note: "" }));
  return [...listed, ...own];
}

export function peripheralsFromSetup(saved: PeripheralSetup[] | undefined): PeripheralState {
  const state: PeripheralState = { counts: {}, own: [] };
  for (const p of saved ?? []) {
    if (p.custom || !p.id) state.own.push({ name: p.name, count: p.count });
    else state.counts[p.id] = p.count;
  }
  return state;
}

function Stepper({ label, value, onChange }: { label: string; value: number; onChange: (n: number) => void }) {
  return (
    <div className="wiz__stepper">
      <button aria-label={`Fewer ${label}`} disabled={value <= 0} onClick={() => onChange(clamp(value - 1))}>−</button>
      <input
        aria-label={label}
        inputMode="numeric"
        value={value}
        onChange={(e) => onChange(clamp(Number(e.target.value.replace(/\D/g, "")) || 0))}
      />
      <button aria-label={`More ${label}`} onClick={() => onChange(clamp(value + 1))}>+</button>
    </div>
  );
}

/** Peripherals the entered hardware calls for: analog inputs need the ADC, PWM outputs a timer, and so on. */
export function recommendedPeripherals(needs?: { ai?: number; pwmOut?: number; wss?: number; hbridge?: number; lin?: number; can?: number }): string[] {
  const out: string[] = [];
  if (needs?.ai) out.push("adc");
  if (needs?.pwmOut || needs?.wss || needs?.hbridge) out.push("timer");
  if (needs?.hbridge) out.push("spi");
  if (needs?.lin) out.push("uart");
  if (needs?.can) out.push("eeprom");      // diagnostics and network management keep data over power cycles
  out.push("watchdog");
  return out;
}

export function PeripheralPicker({ catalog, state, onState, needs }: {
  catalog: BoardPeripheral[];
  state: PeripheralState;
  onState: (s: PeripheralState) => void;
  needs?: Parameters<typeof recommendedPeripherals>[0];
}) {
  const [name, setName] = useState("");
  const [showAll, setShowAll] = useState(false);

  const add = () => {
    const n = name.trim();
    if (!n) return;
    // a name the board already lists (SPI, I2C …) raises that one instead
    const listed = catalog.find((p) => p.label.toLowerCase() === n.toLowerCase() || p.id === n.toLowerCase());
    const mine = state.own.findIndex((p) => p.name.toLowerCase() === n.toLowerCase());
    if (listed) {
      onState({ ...state, counts: { ...state.counts, [listed.id]: (state.counts[listed.id] ?? 0) + 1 } });
      setShowAll(true);
    } else if (mine >= 0) {
      onState({ ...state, own: state.own.map((p, i) => (i === mine ? { ...p, count: clamp(p.count + 1) } : p)) });
    } else {
      onState({ ...state, own: [...state.own, { name: n, count: 1 }] });
    }
    setName("");
  };

  // the common ones first; the rest behind "Show all"
  const main = ["spi", "i2c", "uart", "timer", "adc"];
  const shown = catalog.filter((p) => showAll || main.includes(p.id) || (state.counts[p.id] ?? 0) > 0);
  const hidden = catalog.length - shown.length;

  const rec = recommendedPeripherals(needs);
  const open = catalog.filter((p) => (state.counts[p.id] ?? 0) === 0)
    .sort((a, b) => Number(rec.includes(b.id)) - Number(rec.includes(a.id)));
  return (
    <div className="periph">
      {open.length > 0 && (
        <label className="periph__pick">
          <span>Add a peripheral of this controller</span>
          <select className="wiz__input" aria-label="Peripherals of this controller" value=""
            onChange={(e) => { if (e.target.value) { onState({ ...state, counts: { ...state.counts, [e.target.value]: 1 } }); setShowAll(true); } }}>
            <option value="">Choose a peripheral…</option>
            {open.map((p) => (
              <option key={p.id} value={p.id}>{p.label} ({p.instances}){rec.includes(p.id) ? " - recommended for your inputs and outputs" : ""}</option>
            ))}
          </select>
        </label>
      )}
      {catalog.length === 0 && (
        <p className="wiz__hint" role="status">No peripheral list is known for this controller. Type the peripherals you use below.</p>
      )}
      {catalog[0]?.source && <p className="wiz__hint periph__source">Reference: {catalog[0].source}</p>}
      {shown.map((p) => {
        const value = state.counts[p.id] ?? 0;
        const over = p.max != null && value > p.max;
        return (
          <div key={p.id} className={`wiz__counter ${over ? "is-over" : ""}`}>
            <span className="wiz__swatch periph__swatch" />
            <div className="wiz__counter-text">
              <span className="wiz__counter-label">{p.label}</span>
              <span className="wiz__counter-help">{p.instances}. {p.help}</span>
            </div>
            <div className="wiz__cap">
              {p.max != null && (over ? `${value - p.max} more than the MCU has` : `${p.max} on this MCU`)}
            </div>
            <Stepper label={p.label} value={value} onChange={(n) => onState({ ...state, counts: { ...state.counts, [p.id]: n } })} />
          </div>
        );
      })}
      {state.own.map((p, i) => (
        <div key={p.name} className="wiz__counter">
          <span className="wiz__swatch periph__swatch periph__swatch--own" />
          <div className="wiz__counter-text">
            <span className="wiz__counter-label">{p.name}</span>
            <span className="wiz__counter-help">Added by you</span>
          </div>
          <button className="wiz__fn-x" aria-label={`Remove ${p.name}`} onClick={() => onState({ ...state, own: state.own.filter((_, j) => j !== i) })}>×</button>
          <Stepper label={p.name} value={p.count} onChange={(n) => onState({ ...state, own: state.own.map((q, j) => (j === i ? { ...q, count: n } : q)) })} />
        </div>
      ))}
      {(hidden > 0 || showAll) && catalog.some((p) => !main.includes(p.id)) && (
        <button className="wiz__linkbtn periph__more" onClick={() => setShowAll(!showAll)}>
          {showAll ? "Show fewer peripherals" : `Show all peripherals (${hidden} more)`}
        </button>
      )}
      <form className="wiz__own" onSubmit={(e) => { e.preventDefault(); add(); }}>
        <input
          className="wiz__input"
          aria-label="Add a peripheral"
          placeholder="Peripheral not listed? Type its name, for example SENT"
          maxLength={40}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <button className="btn btn--sm" type="submit" disabled={!name.trim()}>Add peripheral</button>
      </form>
    </div>
  );
}
