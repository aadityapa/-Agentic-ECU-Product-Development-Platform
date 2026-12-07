import { useEffect, useRef, useState } from "react";
import { authClient } from "../../api/authClient";
import { baselinesClient, type Baseline, type BaselineState, type Meaning, type Verification } from "../../api/baselinesClient";

// Electronic sign-off of a System Engineering baseline: the signer chooses the meaning (Reviewed / Approved / Rejected
// with a reason), types their password again (with sign-in off: their name) and signs. A signature is a
// password-confirmed electronic record kept with the baseline; it cannot be changed or removed.

const MEANING_TEXT: Record<Meaning, string> = {
  reviewed: "Reviewed: I have reviewed this baseline. It stays in review.",
  approved: "Approved: I approve this baseline for the stages to work on.",
  rejected: "Rejected: this baseline must not be used. It is kept for the record; its version is not used again.",
};

export function SignDialog({ projectId, baseline, onDone, onClose }: {
  projectId: string; baseline: Baseline; onDone: (s: BaselineState) => void; onClose: () => void;
}) {
  const [meaning, setMeaning] = useState<Meaning>("approved");
  const [comment, setComment] = useState("");
  const [secret, setSecret] = useState("");
  const [signIn, setSignIn] = useState<{ enabled: boolean; name: string } | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const first = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let alive = true;
    authClient.status().then((s) => { if (alive) setSignIn({ enabled: !!s.enabled, name: s.user?.name || s.user?.username || "" }); })
      .catch(() => { if (alive) setSignIn({ enabled: false, name: "" }); });
    first.current?.focus();
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", esc);
    return () => { alive = false; window.removeEventListener("keydown", esc); };
  }, [onClose]);

  const needReason = meaning === "rejected" && !comment.trim();
  const submit = async () => {
    setBusy(true); setError("");
    try {
      const r = await baselinesClient.sign(projectId, baseline.id, {
        meaning, comment, ...(signIn?.enabled ? { password: secret } : { name: secret }),
      });
      onDone(r.state);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  };

  return (
    <div className="bl-modal" role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <form className="bl-modal__box" role="dialog" aria-modal="true" aria-label={`Sign ${baseline.label}`}
        onSubmit={(e) => { e.preventDefault(); if (!needReason && secret) void submit(); }}>
        <h3>Sign {baseline.label}</h3>
        <p className="bl-note">
          Your signature is recorded with your name, role, the time and a hash of the baseline's content. It cannot be
          changed or removed. This is a password-confirmed electronic record, not a certificate-based digital signature.
        </p>
        <fieldset className="bl-meanings">
          <legend>Meaning</legend>
          {(Object.keys(MEANING_TEXT) as Meaning[]).map((m, i) => (
            <label key={m} className="bl-meaning">
              <input ref={i === 0 ? first : undefined} type="radio" name="meaning" value={m} checked={meaning === m} onChange={() => setMeaning(m)} />
              <span>{MEANING_TEXT[m]}</span>
            </label>
          ))}
        </fieldset>
        <label className="bl-field">{meaning === "rejected" ? "Reason (required)" : "Comment"}
          <textarea className="bl-input" rows={2} value={comment} onChange={(e) => setComment(e.target.value)} />
        </label>
        {signIn && (signIn.enabled ? (
          <label className="bl-field">Your password ({signIn.name || "signed-in user"})
            <input className="bl-input" type="password" autoComplete="current-password" value={secret} onChange={(e) => setSecret(e.target.value)} />
          </label>
        ) : (
          <label className="bl-field">Your name (sign-in is off on this studio, so no password is asked)
            <input className="bl-input" value={secret} onChange={(e) => setSecret(e.target.value)} />
          </label>
        ))}
        {error && <p className="bl-error" role="alert">{error}</p>}
        <div className="bl-row">
          <button type="submit" className="bl-btn bl-btn--primary" disabled={busy || !secret || needReason || !signIn}>
            Sign: {meaning === "reviewed" ? "Reviewed" : meaning === "approved" ? "Approved" : "Rejected"}
          </button>
          <button type="button" className="bl-btn" onClick={onClose}>Cancel</button>
        </div>
      </form>
    </div>
  );
}

const MEANING_LABEL: Record<Meaning, string> = { reviewed: "Reviewed", approved: "Approved", rejected: "Rejected" };

/** The baseline's signatures, with the verification worked out again on the server. */
export function SignatureList({ projectId, baseline }: { projectId: string; baseline: Baseline }) {
  const sigs = baseline.signatures ?? [];
  const [check, setCheck] = useState<Verification | null>(null);
  useEffect(() => {
    if (!sigs.length) return;
    let alive = true;
    baselinesClient.verify(projectId, baseline.id).then((v) => { if (alive) setCheck(v); }).catch(() => undefined);
    return () => { alive = false; };
  }, [projectId, baseline.id, sigs.length]);
  if (!sigs.length) return null;
  return (
    <div className="bl-sigs" data-testid={`signatures-${baseline.id}`}>
      {check && <span className={`bl-verify bl-verify--${check.status}`} role="status">{check.text}</span>}
      <ul className="bl-crs" aria-label={`Signatures of ${baseline.label}`}>
        {sigs.map((s) => (
          <li key={s.id}>
            <strong>{MEANING_LABEL[s.meaning]}</strong> by {s.signerName} ({s.role}) · {s.at.replace("T", " ").replace("Z", " UTC")}
            {s.comment ? ` · ${s.comment}` : ""} <small title={s.hash}>{s.id} · {s.method} · hash {s.hash.slice(0, 12)}…</small>
          </li>
        ))}
      </ul>
    </div>
  );
}
