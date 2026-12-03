import { KIND, type Channel, type Kind } from "../Wizard/wizardModel";
import type { KarnexVariant } from "../../api/ecuSelectClient";
import {
  BUS_FAULT_LABEL,
  FAULT_LABEL,
  SHOCK_PRESETS,
  supplyLimits, isDamaged, PROTECTION, PART_NAME, type PhysState,
  type BusFault,
  type ChannelResult,
  type Fault,
  type SimResult,
  type SimState,
} from "./simModel";

// Controls for the simulation: power, what is switched on, which faults are
// injected, and the mechanical test. What the ECU makes of it is shown per
// row and on the 3D model beside it.

interface Props {
  variant: KarnexVariant;
  channels: Channel[];
  state: SimState;
  result: SimResult;
  onChange: (next: SimState) => void;
  onShock: () => void;
  /** Temperatures and damage of the supply parts. */
  phys?: PhysState | null;
  onRepair?: () => void;
}

const INPUTS: Kind[] = ["di", "ai", "wss"];
const lim0 = (variant: KarnexVariant) => supplyLimits(variant).high;
const OUTPUTS: Kind[] = ["hsOut", "lsOut", "hbridge", "pwmOut"];
const BUSES: Kind[] = ["can", "lin", "kline", "flexray"];
const SUPPLY_TEXT = { off: "Off", under: "Under-voltage", ok: "In range", over: "Over-voltage" } as const;

export function SimPanel({ variant, channels, state, result, onChange, onShock, phys, onRepair }: Props) {
  const damaged = !!phys && isDamaged(phys);
  const K = PROTECTION;
  const v = state.battery;
  // what the present voltage means for the parts, in one line
  const stress =
    Math.abs(v) > K.tvsBreakdown && state.protection ? `Above ${K.tvsBreakdown} V the TVS diode conducts. It is made for pulses: held here it overheats.`
    : v < -0.5 && !state.protection ? "Reversed with no protection: the capacitors and the ICs take the current."
    : !state.protection && v > K.regMax ? `Above ${K.regMax} V the regulator's input rating is exceeded.`
    : !state.protection && v > K.capRating ? `Above ${K.capRating} V the capacitors are over their rating.`
    : v < -0.5 ? "Reversed: blocked by the reverse-polarity switch, nothing is harmed."
    : v > K.tvsStandoff ? "Above the TVS stand-off voltage: no harm yet."
    : v >= lim0(variant) ? "Up to 36 V (jump start) the board survives without damage."
    : "";
  const lim = supplyLimits(variant);
  const set = (patch: Partial<SimState>) => onChange({ ...state, ...patch });
  const setIn = (key: string, v: number) => set({ input: { ...state.input, [key]: v } });
  const setOut = (key: string, v: number) => set({ output: { ...state.output, [key]: v } });
  const setFault = (key: string, f: Fault) => set({ fault: { ...state.fault, [key]: f } });
  const setBus = (key: string, f: BusFault) => set({ bus: { ...state.bus, [key]: f } });
  // by kind, then in signal order (IP-1, IP-2, ... rather than connector order)
  const num = (c: Channel) => Number((c.boardSignals[0] ?? "").match(/\d+/g)?.pop() ?? 0);
  const of = (kinds: Kind[]) =>
    channels
      .filter((c) => kinds.includes(c.kind))
      .sort((a, b) => kinds.indexOf(a.kind) - kinds.indexOf(b.kind) || num(a) - num(b) || a.label.localeCompare(b.label));
  const outputs = of(OUTPUTS);
  const preset = SHOCK_PRESETS.find((p) => p.id === state.mech.preset) ?? SHOCK_PRESETS[0];

  const faultSelect = (c: Channel) => (
    <select
      className="sim__fault"
      aria-label={`Fault on ${c.label}`}
      value={state.fault[c.key] ?? "none"}
      onChange={(e) => setFault(c.key, e.target.value as Fault)}
    >
      {(Object.keys(FAULT_LABEL) as Fault[]).map((f) => <option key={f} value={f}>{FAULT_LABEL[f]}</option>)}
    </select>
  );

  return (
    <aside className="sim" aria-label="Simulation controls">
      <section className={`sim__faults ${result.faults.length ? "has-faults" : ""}`} aria-live="polite">
        <h4 className="sim__h">{result.faults.length ? `Faults the ECU detects (${result.faults.length})` : "No fault detected"}</h4>
        {result.faults.map((f) => (
          <p key={f.key} className="sim__faultline"><strong>{f.label}</strong> {f.text}</p>
        ))}
      </section>

      <section className="sim__sec">
        <h4 className="sim__h">Power</h4>
        <label className="sim__switch">
          <input type="checkbox" checked={state.ignition} onChange={(e) => set({ ignition: e.target.checked })} />
          Ignition on
        </label>
        <label className="sim__slider">
          <span>Battery</span>
          <input
            type="range" min={-40} max={80} step={0.5} value={state.battery}
            aria-label="Battery voltage"
            onChange={(e) => set({ battery: Number(e.target.value) })}
          />
          <output>{state.battery.toFixed(1)} V</output>
        </label>
        <p className={`sim__note sim__note--${result.supply}`}>
          {SUPPLY_TEXT[result.supply]}. {result.supplyNote}. Outputs work from {lim.low} V up to {lim.high} V.
        </p>
        <div className="sim__quick sim__quick--volts" role="group" aria-label="Set the battery voltage">
          {[-28, 24, 36, 45, 58].map((x) => (
            <button key={x} onClick={() => set({ battery: x })}>{x} V</button>
          ))}
        </div>
        <label className="sim__switch">
          <input type="checkbox" checked={!state.protection} onChange={(e) => set({ protection: !e.target.checked })} />
          Bridge the input protection (bench experiment)
        </label>
      </section>

      {phys && (
        <section className={`sim__sec sim__cond ${damaged ? "is-damaged" : ""}`} aria-live="polite">
          <div className="sim__sechead">
            <h4 className="sim__h">{damaged ? "Board damaged" : "Board condition"}</h4>
            {damaged && onRepair && <button className="btn btn--sm btn--primary" onClick={onRepair}>Fit new parts</button>}
          </div>
          {stress && !damaged && <p className="sim__note sim__note--over">{stress}</p>}
          <dl className="sim__parts">
            <div><dt>{PART_NAME.fuse} ({K.fuse} A)</dt><dd className={phys.fuseBlown ? "is-bad" : ""}>{phys.fuseBlown ? "Blown" : `${phys.current.toFixed(1)} A`}</dd></div>
            <div><dt>{PART_NAME.tvs}</dt><dd className={phys.failed.tvs ? "is-bad" : phys.temp.tvs > 150 ? "is-hot" : ""}>{phys.failed.tvs ? "Shorted" : `${Math.round(phys.temp.tvs)} °C`}</dd></div>
            <div><dt>{PART_NAME.cap}</dt><dd className={phys.failed.cap ? "is-bad" : phys.temp.cap > 85 ? "is-hot" : ""}>{phys.failed.cap ? "Vented" : `${Math.round(phys.temp.cap)} °C`}</dd></div>
            <div><dt>{PART_NAME.reg}</dt><dd className={phys.failed.reg ? "is-bad" : phys.temp.reg > 125 ? "is-hot" : ""}>{phys.failed.reg ? "Destroyed" : `${Math.round(phys.temp.reg)} °C`}</dd></div>
            {phys.failed.mcu && <div><dt>{PART_NAME.mcu}</dt><dd className="is-bad">Destroyed</dd></div>}
          </dl>
          {phys.events.filter((ev) => ev.text).length > 0 && (
            <ol className="sim__log" aria-label="What happened">
              {phys.events.filter((ev) => ev.text).map((ev) => (
                <li key={ev.id}><span>{ev.t.toFixed(1)} s</span>{ev.text}</li>
              ))}
            </ol>
          )}
          <p className="sim__fb">
            Part values are typical for a 24 V automotive input (36 V stand-off TVS, 50 V capacitors, 60 V regulator, {K.fuse} A fuse),
            not taken from Karnex drawings. Test levels follow ISO 16750-2.
          </p>
        </section>
      )}

      {of(INPUTS).length > 0 && (
        <section className="sim__sec">
          <h4 className="sim__h">Inputs</h4>
          {of(INPUTS).map((c) => (
            <Row key={c.key} c={c} r={result.channels[c.key]}>
              {c.kind === "di" ? (
                <button
                  className={`sim__toggle ${state.input[c.key] ? "is-on" : ""}`}
                  aria-pressed={!!state.input[c.key]}
                  aria-label={`${c.label} switch`}
                  onClick={() => setIn(c.key, state.input[c.key] ? 0 : 1)}
                >
                  {state.input[c.key] ? "Closed" : "Open"}
                </button>
              ) : (
                <input
                  className="sim__range"
                  type="range"
                  aria-label={`${c.label} ${c.kind === "ai" ? "voltage" : "speed"}`}
                  min={0} max={c.kind === "ai" ? 5 : 120} step={c.kind === "ai" ? 0.05 : 1}
                  value={state.input[c.key] ?? 0}
                  onChange={(e) => setIn(c.key, Number(e.target.value))}
                />
              )}
              {faultSelect(c)}
            </Row>
          ))}
        </section>
      )}

      {outputs.length > 0 && (
        <section className="sim__sec">
          <div className="sim__sechead">
            <h4 className="sim__h">Outputs</h4>
            <div className="sim__quick">
              <button onClick={() => set({ output: Object.fromEntries(outputs.map((c) => [c.key, c.kind === "pwmOut" ? 60 : 1])) })}>All on</button>
              <button onClick={() => set({ output: {} })}>All off</button>
            </div>
          </div>
          {outputs.map((c) => {
            const v = state.output[c.key] ?? 0;
            return (
              <Row key={c.key} c={c} r={result.channels[c.key]}>
                {c.kind === "hbridge" ? (
                  <div className="sim__tri" role="group" aria-label={`${c.label} direction`}>
                    {([[-1, "Rev"], [0, "Stop"], [1, "Fwd"]] as const).map(([d, text]) => (
                      <button key={d} className={v === d ? "is-on" : ""} aria-pressed={v === d} onClick={() => setOut(c.key, d)}>{text}</button>
                    ))}
                  </div>
                ) : c.kind === "pwmOut" ? (
                  <input className="sim__range" type="range" aria-label={`${c.label} duty`} min={0} max={100} step={5} value={v} onChange={(e) => setOut(c.key, Number(e.target.value))} />
                ) : (
                  <button className={`sim__toggle ${v ? "is-on" : ""}`} aria-pressed={!!v} aria-label={`${c.label} output`} onClick={() => setOut(c.key, v ? 0 : 1)}>
                    {v ? "On" : "Off"}
                  </button>
                )}
                {faultSelect(c)}
              </Row>
            );
          })}
        </section>
      )}

      {of(BUSES).length > 0 && (
        <section className="sim__sec">
          <h4 className="sim__h">Networks</h4>
          {of(BUSES).map((c) => (
            <Row key={c.key} c={c} r={result.channels[c.key]}>
              <select className="sim__fault sim__fault--wide" aria-label={`Fault on ${c.label}`} value={state.bus[c.key] ?? "none"} onChange={(e) => setBus(c.key, e.target.value as BusFault)}>
                {(Object.keys(BUS_FAULT_LABEL) as BusFault[]).map((f) => <option key={f} value={f}>{BUS_FAULT_LABEL[f]}</option>)}
              </select>
            </Row>
          ))}
        </section>
      )}

      <section className="sim__sec">
        <h4 className="sim__h">Shock and vibration</h4>
        <div className="sim__tri sim__tri--full" role="group" aria-label="Mechanical test">
          {(["off", "vibration", "shock"] as const).map((m) => (
            <button key={m} className={state.mech.mode === m ? "is-on" : ""} aria-pressed={state.mech.mode === m} onClick={() => set({ mech: { ...state.mech, mode: m } })}>
              {m === "off" ? "Off" : m === "vibration" ? "Vibration" : "Shock"}
            </button>
          ))}
        </div>
        {state.mech.mode === "vibration" && (
          <>
            <label className="sim__slider">
              <span>Frequency</span>
              <input type="range" min={10} max={500} step={10} value={state.mech.freq} aria-label="Vibration frequency" onChange={(e) => set({ mech: { ...state.mech, freq: Number(e.target.value) } })} />
              <output>{state.mech.freq} Hz</output>
            </label>
            <label className="sim__slider">
              <span>Level</span>
              <input type="range" min={10} max={300} step={10} value={state.mech.accel} aria-label="Vibration acceleration" onChange={(e) => set({ mech: { ...state.mech, accel: Number(e.target.value) } })} />
              <output>{state.mech.accel} m/s²</output>
            </label>
          </>
        )}
        {state.mech.mode === "shock" && (
          <>
            <div className="sim__shockrow">
              <select className="sim__fault sim__fault--wide" aria-label="Shock pulse" value={state.mech.preset} onChange={(e) => set({ mech: { ...state.mech, preset: e.target.value } })}>
                {SHOCK_PRESETS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
              </select>
              <button className="btn btn--sm btn--primary" onClick={onShock}>Fire shock</button>
            </div>
            <svg className="sim__pulse" viewBox="0 0 240 78" role="img" aria-label={`Half-sine pulse, ${preset.accel} metres per second squared for ${preset.ms} milliseconds`}>
              <path d="M10 62 H50" /><path d="M190 62 H230" />
              <path d={`M50 62 ${Array.from({ length: 29 }, (_, i) => `L${50 + i * 5} ${62 - 48 * (preset.accel / 500) * Math.sin((Math.PI * i) / 28)}`).join(" ")}`} className="sim__pulse-curve" />
              <text x="120" y="10" textAnchor="middle">{preset.accel} m/s² ({Math.round(preset.accel / 9.81)} g)</text>
              <text x="120" y="75" textAnchor="middle">{preset.ms} ms, half sine</text>
            </svg>
          </>
        )}
        {state.mech.mode !== "off" && (
          <p className="sim__note">
            Shown in slow motion with the movement exaggerated. It illustrates the test; it does not calculate stress or predict a pass.
          </p>
        )}
      </section>

      <button className="btn btn--sm sim__reset" onClick={() => set({ fault: {}, bus: {}, output: {}, mech: { ...state.mech, mode: "off" } })}>
        Clear faults and outputs
      </button>
    </aside>
  );
}

function Row({ c, r, children }: { c: Channel; r: ChannelResult | undefined; children: React.ReactNode }) {
  return (
    <div className={`sim__row ${r ? `is-${r.state}` : ""}`}>
      <div className="sim__rowhead">
        <span className="sim__dot" style={{ background: KIND[c.kind].color }} />
        <span className="sim__name" title={`${c.connector} ${c.pins.join(" / ")}`}>{c.label}</span>
        <span className="sim__reading">{r?.reading}</span>
      </div>
      <div className="sim__ctrl">{children}</div>
      {r?.diag && <p className="sim__diag">{r.diag}</p>}
      {r?.latent && <p className="sim__latent">A fault is present but cannot be seen in this state.</p>}
      {r?.feedback && <p className="sim__fb">HSIS: {r.feedback}</p>}
    </div>
  );
}
