import { useState } from "react";

// The clock tree the project's peripherals need: crystal → PLL → clock domains → each peripheral's
// clock, prescaler and timing, every value against the MCU's data sheet limit, with the sources.

type Timing = { prescaler: number; tq: number; tseg1: number; tseg2: number; sjw: number; samplePoint: number };
export interface ClockPlan {
  device: string; family: string | null; vendor?: string; note?: string; error?: string;
  crystal?: number;
  /** "engineer" | "hsis: <document> (<quote>)" | "kstack" | "assumed" */
  crystalSource?: string;
  crystalRange?: [number, number];
  pll?: { name: string; inputDivider: number; multiplier: number; outputDivider: number; reference: number; vco: number; output: number;
    peripheral?: { pll1: number; pll2: number; pvco: number; pre2: number; mult2: number; k1: number; k2: number } };
  domains?: { id: string; label: string; frequency: number; divider: number; max: number; basis: string }[];
  can?: { clock: number; domain: string; divider: number; channels: { name: string; nominal: number; data: number | null; source: string; timing: Timing | null; dataTiming: Timing | null; ok: boolean }[] };
  lin?: { clock: number; domain: string; channels: { name: string; baud: number; ok: boolean; divider: { oversampling: number; divider: number; error: number; baud: number } | null }[] };
  adc?: { clock: number; domain: string; divider: number; adcDivider: number; inputs: number };
  pwm?: { clock: number; domain: string; outputs: { name: string; hz: number; steps: number; source: string; setting: { prescaler: number; period: number; resolution: number; error: number } | null }[] };
  met?: number; needed?: number;
  checks?: { what: string; value: number; limit: string; ok: boolean; basis: string }[];
  assumptions?: string[];
  sources?: { doc: string; url: string; what: string }[];
  review?: { available: boolean; issues: { severity: string; item: string; note: string }[]; note: string };
}

const mhz = (f: number) => `${+(f / 1e6).toFixed(4)} MHz`;
const rate = (b: number) => (b >= 1e6 ? `${b / 1e6} Mbit/s` : `${b / 1e3} kbit/s`);
const timing = (t: Timing) => `prescaler ${t.prescaler}, ${t.tq} time quanta (${t.tseg1} + ${t.tseg2}, SJW ${t.sjw}), sample point ${t.samplePoint} %`;

function CrystalLine({ plan, onSave }: { plan: ClockPlan; onSave: (hz: number) => Promise<string | null> }) {
  const src = plan.crystalSource ?? "";
  const assumed = src === "assumed" || !!plan.error;
  const [open, setOpen] = useState(assumed);
  const [mhzText, setMhz] = useState("");
  const [err, setErr] = useState("");
  const [saving, setSaving] = useState(false);
  const where = src.startsWith("hsis:") ? `from the HSIS (${src.slice(5).trim()})` : src === "engineer" ? "entered by you"
    : src === "kstack" ? "as K-Stack's Mcu states it" : "assumed: neither the HSIS nor you have stated it";
  const save = async () => {
    const hz = Number(mhzText.replace(",", ".")) * 1e6;
    const [lo, hi] = plan.crystalRange ?? [1e6, 100e6];
    if (!Number.isFinite(hz) || hz < lo || hz > hi) { setErr(`Give a crystal between ${lo / 1e6} and ${hi / 1e6} MHz (${plan.family}).`); return; }
    setSaving(true);
    const e = await onSave(hz);
    setSaving(false);
    if (e) setErr(e); else { setOpen(false); setErr(""); }
  };
  return (
    <div className={`clk__crystal ${assumed ? "is-assumed" : ""}`} role="group" aria-label="Crystal">
      <span>Crystal {plan.crystal ? <b>{mhz(plan.crystal)}</b> : null}, {where}.</span>{" "}
      {!open && <button type="button" className="wiz__linkbtn" onClick={() => setOpen(true)}>Change</button>}
      {open && (
        <span className="clk__crystalform">
          <label>
            <span>{assumed ? "The crystal fitted on your board" : "Another crystal"}</span>{" "}
            <input className="wiz__input wiz__input--sm" inputMode="decimal" aria-label="Crystal frequency in MHz" placeholder="MHz"
              value={mhzText} onChange={(e) => setMhz(e.target.value.replace(/[^0-9.,]/g, ""))} /> MHz
          </label>{" "}
          <button type="button" className="btn btn--sm btn--primary" disabled={!mhzText || saving} onClick={() => void save()}>
            {saving ? "Planning…" : "Plan the clock from it"}
          </button>
          {!assumed && <button type="button" className="wiz__linkbtn" onClick={() => setOpen(false)}>Cancel</button>}
        </span>
      )}
      {err && <p className="wiz__error" role="alert">{err}</p>}
    </div>
  );
}

export function ClockPlanView({ plan: initial, projectId }: { plan: ClockPlan; projectId: string }) {
  const [plan, setPlan] = useState(initial);
  const [busy, setBusy] = useState(false);
  /** The engineer's crystal: kept with the project, and the plan made again from it. */
  const saveCrystal = async (hz: number): Promise<string | null> => {
    const r = await fetch(`/api/projects/${projectId}/workspace/clock-plan`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ crystal: hz, save: true }),
    });
    if (!r.ok) return `AI Studio answered ${r.status}`;
    setPlan(await r.json());
    return null;
  };
  if (!plan.family) return <p className="wiz__hint">{plan.note ?? `No clock data for ${plan.device}.`}</p>;
  if (plan.error) return (
    <section className="clk" aria-label="Clock plan">
      <p className="wiz__error" role="alert">{plan.error}</p>
      <CrystalLine plan={plan} onSave={saveCrystal} />
    </section>
  );
  /** "PPLLCLK2 (clkc)", or "fMCAN ÷2" where the peripheral divides that domain's clock further. */
  const from = (id: string, f: number) => {
    const d = plan.domains?.find((x) => x.id === id);
    if (!d) return id;
    const k = Math.round(d.frequency / f);
    return k > 1 && Math.abs(d.frequency / k - f) < 1 ? `${d.label} ÷${k}` : d.label;
  };
  const review = async () => {
    setBusy(true);
    try {
      const r = await fetch(`/api/projects/${projectId}/workspace/clock-plan`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ review: true }),
      });
      if (r.ok) setPlan(await r.json());
    } finally { setBusy(false); }
  };
  const p = plan.pll!;
  return (
    <section className="clk" aria-label="Clock plan">
      <h4>Clock plan for {plan.device} <span className="wiz__hint">({plan.family})</span></h4>
      <p className="ksv__sum" role="status">
        {plan.met === plan.needed ? `Every peripheral gets its clock: ${plan.needed} needs met.` : `${plan.met} of ${plan.needed} needs met.`}
      </p>
      <CrystalLine key={`${plan.crystal}-${plan.crystalSource}`} plan={plan} onSave={saveCrystal} />
      <p className="clk__tree" aria-label="Clock tree">
        Crystal <b>{mhz(plan.crystal!)}</b> → ÷{p.inputDivider} → {mhz(p.reference)} → ×{p.multiplier} → {p.name} VCO <b>{mhz(p.vco)}</b> → ÷{p.outputDivider} → <b>{mhz(p.output)}</b>
        {p.peripheral && <> · Peripheral PLL: ÷{p.peripheral.pre2} ×{p.peripheral.mult2} → {mhz(p.peripheral.pvco)} → ÷{p.peripheral.k1} fPLL1 <b>{mhz(p.peripheral.pll1)}</b>, ÷{p.peripheral.k2} fPLL2 <b>{mhz(p.peripheral.pll2)}</b></>}
      </p>
      <table className="ksv__table clk__table">
        <caption>Clock domains</caption>
        <thead><tr><th>Clock</th><th>Frequency</th><th>Divider</th><th>Limit</th><th>Basis</th></tr></thead>
        <tbody>
          {plan.domains!.map((d) => (
            <tr key={d.id}><td>{d.label}</td><td>{mhz(d.frequency)}</td><td>÷{d.divider}</td><td>≤ {mhz(d.max)}</td><td>{d.basis === "datasheet" ? "data sheet" : "assumed"}</td></tr>
          ))}
        </tbody>
      </table>
      <table className="ksv__table clk__table">
        <caption>Peripherals</caption>
        <thead><tr><th>Peripheral</th><th>Needs</th><th>Clock</th><th>Setting</th></tr></thead>
        <tbody>
          {plan.can?.channels.map((c) => (
            <tr key={`can-${c.name}`} className={c.ok ? "" : "is-error"}>
              <td>CAN {c.name}</td><td>{rate(c.nominal)}{c.data ? ` / data ${rate(c.data)}` : ""}</td>
              <td>{mhz(plan.can!.clock)} ({from(plan.can!.domain, plan.can!.clock)})</td>
              <td>{c.timing ? timing(c.timing) : "no exact timing"}{c.dataTiming && <><br />data phase: {timing(c.dataTiming)}</>}</td>
            </tr>
          ))}
          {plan.lin?.channels.map((c) => (
            <tr key={`lin-${c.name}`} className={c.ok ? "" : "is-error"}>
              <td>LIN {c.name}</td><td>{c.baud} baud</td><td>{mhz(plan.lin!.clock)} ({from(plan.lin!.domain, plan.lin!.clock)})</td>
              <td>{c.divider ? `oversampling ${c.divider.oversampling} × divider ${c.divider.divider} = ${c.divider.baud.toFixed(1)} baud, ${(c.divider.error * 100).toFixed(3)} % off (LIN allows 0.5 %)` : "no divider within 0.5 %"}</td>
            </tr>
          ))}
          {plan.adc && (
            <tr><td>ADC</td><td>{plan.adc.inputs} analog input{plan.adc.inputs === 1 ? "" : "s"}</td>
              <td>{mhz(plan.adc.clock)} ({from(plan.adc.domain, plan.adc.clock * plan.adc.adcDivider)}{plan.adc.adcDivider > 1 ? `, ADC divider ÷${plan.adc.adcDivider}` : ""})</td><td>the fastest conversion clock the data sheet allows</td></tr>
          )}
          {plan.pwm?.outputs.map((o) => (
            <tr key={`pwm-${o.name}`} className={o.setting ? "" : "is-error"}>
              <td>PWM {o.name}</td><td>{o.hz >= 1000 ? `${o.hz / 1000} kHz` : `${o.hz} Hz`}, {o.steps} steps</td>
              <td>{mhz(plan.pwm!.clock)} ({from(plan.pwm!.domain, plan.pwm!.clock)})</td>
              <td>{o.setting ? `prescaler ${o.setting.prescaler}, period ${o.setting.period} counts, duty in steps of ${o.setting.resolution} %` : "no prescaler fits the counter"}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <details className="ksa__findings">
        <summary>Against the data sheet: {plan.checks!.filter((c) => c.ok).length} of {plan.checks!.length} limits kept</summary>
        <table className="ksv__table clk__table">
          <thead><tr><th>Value</th><th>Plan</th><th>Limit</th><th>Basis</th><th /></tr></thead>
          <tbody>
            {plan.checks!.map((c, i) => (
              <tr key={i} className={c.ok ? "is-fixed" : "is-error"}><td>{c.what}</td><td>{mhz(c.value)}</td><td>{c.limit}</td><td>{c.basis === "datasheet" ? "data sheet" : "assumed"}</td><td>{c.ok ? "kept" : "exceeded"}</td></tr>
            ))}
          </tbody>
        </table>
      </details>
      {(plan.assumptions?.length ?? 0) > 0 && (
        <div className="clk__assume" role="note">
          <strong>Assumed, to confirm</strong>
          <ul>{plan.assumptions!.map((a) => <li key={a}>{a}</li>)}</ul>
        </div>
      )}
      <details className="ksa__findings">
        <summary>Sources</summary>
        <ul className="clk__src">{plan.sources!.map((s) => <li key={s.doc}><a href={s.url} target="_blank" rel="noreferrer">{s.doc}</a>: {s.what}</li>)}</ul>
      </details>
      {plan.review ? (
        <div className="clk__review" role="status" aria-label="AI review">
          <strong>AI review</strong> {plan.review.note}
          {plan.review.issues.length > 0 && <ul>{plan.review.issues.map((x, i) => <li key={i} className={x.severity === "error" ? "is-error" : ""}><b>{x.item}</b>: {x.note}</li>)}</ul>}
          {plan.review.available && plan.review.issues.length === 0 && <p className="hws__ok">The AI found nothing that disagrees with the data sheet.</p>}
        </div>
      ) : (
        <div className="made__actions">
          <button type="button" className="btn btn--sm" disabled={busy} onClick={() => void review()}>
            {busy ? "The AI is checking…" : "Ask the AI to re-check against the data sheet"}
          </button>
        </div>
      )}
    </section>
  );
}
