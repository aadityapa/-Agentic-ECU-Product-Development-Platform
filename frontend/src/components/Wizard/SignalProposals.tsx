import type { KarnexVariant } from "../../api/ecuSelectClient";
import { boardChannels, judge, type Proposal, type SignalChoice } from "./signalPins";
import { COUNT_KINDS, KIND, type Kind } from "./wizardModel";

// The signals the requirement documents name, each with the pin proposed for
// it and why. The engineer confirms each proposal or picks another pin.

const HOW_TEXT: Record<Proposal["how"], string> = {
  user: "Your choice", named: "Pin named in the document", mcu: "MCU pin named in the document",
  name: "Name match", order: "Next free pin", substitute: "Spare driver", none: "No pin",
};

export function SignalProposals({ variant, proposals, onChoose, onConfirmAll }: {
  variant: KarnexVariant;
  proposals: Proposal[];
  /** null takes the engineer's decision back: the signal is proposed again. */
  onChoose: (signalId: string, choice: SignalChoice | null) => void;
  onConfirmAll: () => void;
}) {
  const chans = boardChannels(variant);
  const owner = new Map<string, string>();
  for (const p of proposals) if (p.channel && !owner.has(p.channel.id)) owner.set(p.channel.id, p.signal.name);
  const open = proposals.filter((p) => !p.confirmed).length;
  const decide = proposals.filter((p) => !p.confirmed && p.fit === "mismatch").length;
  const plain = open - decide;
  const skipped = proposals.filter((p) => p.skipped).length;
  // signals the board has no pin left for: usually the ones to leave out
  const noPin = proposals.filter((p) => !p.confirmed && !p.channel);
  const skip = (id: string) => onChoose(id, { channel: null, confirmed: true, skipped: true });

  return (
    <div className="wiz__section sigs" aria-label="Signals from your documents">
      <div className="wiz__section-head">
        <h3 className="wiz__h3">Signals from your documents</h3>
        <div className="sigs__bulk">
          {noPin.length > 1 && (
            <button type="button" className="btn btn--sm btn--ghost" onClick={() => noPin.forEach((p) => skip(p.signal.id))}
              title="Leave out every signal the board has no pin for">
              Do not consider the {noPin.length} without a pin
            </button>
          )}
          {plain > 0 && <button type="button" className="btn btn--sm" onClick={onConfirmAll}>Confirm all {plain}</button>}
        </div>
      </div>
      <p className="wiz__hint">
        Each named input and output got a pin, with the reason. Check them: pick another pin where the proposal is wrong.
        {" "}{open > 0 ? `${proposals.length - open} of ${proposals.length} decided.` : `All ${proposals.length} decided.`}
        {skipped > 0 ? ` ${skipped} not considered.` : ""}
        {" "}Moving a signal to a pin of the same kind keeps the HSIS function; a pin of another kind is flagged.
      </p>
      {decide > 0 && (
        <p className="sigs__alert" role="alert">
          {decide} signal{decide === 1 ? " is" : "s are"} on a pin whose HSIS function does not suit {decide === 1 ? "it" : "them"}.
          {" "}Choose another pin, press Use anyway to keep {decide === 1 ? "it" : "them"} there, or Do not consider to leave {decide === 1 ? "it" : "them"} out.
        </p>
      )}
      <table className="wiz__pins sigs__table">
        <thead>
          <tr><th>Signal</th><th>Pin</th><th>Why this pin</th><th aria-label="Confirmed" /></tr>
        </thead>
        <tbody>
          {proposals.map((p) => {
            const s = p.signal;
            const kind = (COUNT_KINDS.includes(s.kind as Kind) ? s.kind : null) as Kind | null;
            const choose = (channel: string | null, reason?: string) => onChoose(s.id, { channel, confirmed: true, ...(reason ? { reason } : {}) });
            // a pin that does not suit the signal is not taken silently: it waits for "Use anyway"
            const pick = (id: string) => {
              const c = chans.find((x) => x.id === id);
              if (c && judge(s, c).fit === "mismatch") onChoose(s.id, { channel: id, confirmed: false });
              else choose(id || null);
            };
            return (
              <tr key={s.id} className={`sigs__row--${p.fit} ${p.skipped ? "is-skipped" : p.confirmed ? "is-ok" : p.channel ? "" : "is-none"}`}>
                <td>
                  <div className="sigs__name">
                    {kind && <span className="wiz__swatch" style={{ background: KIND[kind].color }} />}
                    {s.name}
                  </div>
                  <div className="sigs__meta">
                    {kind ? KIND[kind].label : "Kind not recognised"}
                    {s.device ? `, ${s.device}` : ""}{s.details ? `, ${s.details}` : ""}
                  </div>
                  <div className="sigs__src" title={s.quote}>
                    {s.document}{s.source === "table" && s.quote ? `, ${s.quote}` : ""}{s.pin ? `, asks for ${s.pin}` : ""}{s.mcuPin ? `, MCU ${s.mcuPin}` : ""}
                  </div>
                </td>
                <td>
                  <select
                    className="wiz__input wiz__input--sm"
                    aria-label={`Pin for ${s.name}`}
                    value={p.channel?.id ?? ""}
                    disabled={p.skipped}
                    onChange={(e) => pick(e.target.value)}
                  >
                    <option value="">Not on the board</option>
                    {COUNT_KINDS.filter((k) => chans.some((c) => c.kind === k))
                      .sort((a, b) => Number(b === kind || (kind === "pwmOut" && b === "hbridge")) - Number(a === kind || (kind === "pwmOut" && a === "hbridge")))
                      .map((k) => (
                        <optgroup key={k} label={KIND[k].label}>
                          {chans.filter((c) => c.kind === k).map((c) => {
                            const who = owner.get(c.id);
                            const fit = judge(s, c).fit;
                            return (
                              <option key={c.id} value={c.id}>
                                {c.pins.join(" / ")} {c.boardSignals[0]}
                                {fit === "mismatch" ? " (other function)" : fit === "caution" && s.kind !== "other" ? " (check)" : ""}
                                {who && who !== s.name ? ` (now: ${who})` : ""}
                              </option>
                            );
                          })}
                        </optgroup>
                      ))}
                  </select>
                  {p.channel && p.channel.mcu.length > 0 && (
                    <div className="sigs__mcu">
                      MCU {p.channel.mcu.slice(0, 2).map((m) => `pin ${m.mcuPin}${m.pad ? ` ${m.pad}` : ""} (${m.function})`).join(", ")}
                    </div>
                  )}
                </td>
                <td>
                  <div className="sigs__how">{HOW_TEXT[p.how]}</div>
                  <div className="sigs__why">{p.reason}</div>
                  {p.warning && (
                    <div className={p.fit === "mismatch" ? "sigs__bad" : "sigs__warn"}>
                      {p.fit === "mismatch" ? "Other function. " : p.fit === "caution" ? "Check. " : ""}{p.warning}
                    </div>
                  )}
                </td>
                <td className="sigs__state">
                  {p.skipped ? (
                    <>
                      <span className="sigs__skipped">Not considered</span>
                      <button type="button" className="sigs__undo" onClick={() => onChoose(s.id, null)}
                        aria-label={`Consider ${s.name} again`}>Consider again</button>
                    </>
                  ) : p.confirmed ? (
                    <>
                      <span className={p.fit === "mismatch" ? "sigs__used" : "sigs__ok"}>{p.fit === "mismatch" ? "Used anyway" : "Confirmed"}</span>
                      <button type="button" className="sigs__undo" onClick={() => skip(s.id)}
                        aria-label={`Do not consider ${s.name}`}>Do not consider</button>
                    </>
                  ) : (
                    <div className="sigs__btns">
                      {p.fit === "mismatch" ? (
                        <button type="button" className="btn btn--sm btn--danger" onClick={() => choose(p.channel?.id ?? null, p.reason)}
                          aria-label={`Use anyway for ${s.name}`}>Use anyway</button>
                      ) : (
                        <button type="button" className="btn btn--sm" onClick={() => choose(p.channel?.id ?? null, p.reason)}
                          aria-label={`Confirm ${s.name}`}>Confirm</button>
                      )}
                      <button type="button" className="btn btn--sm btn--ghost" onClick={() => skip(s.id)}
                        aria-label={`Do not consider ${s.name}`}>Do not consider</button>
                    </div>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
