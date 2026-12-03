import { useEffect, useState } from "react";
import type { Project } from "../types/project";
import { inputsClient, type AuxInput } from "../api/inputsClient";

const KINDS: { kind: string; label: string; hint: string; accept: string }[] = [
  { kind: "dbc", label: "CAN database (DBC)", hint: "Signals & PDUs → Communication", accept: ".dbc,.txt" },
  { kind: "did", label: "DID list", hint: "Diagnostic identifiers → Diagnostics", accept: ".csv,.txt,.json" },
  { kind: "dtc", label: "DTC list", hint: "Trouble codes → Diagnostics", accept: ".csv,.txt,.json" },
  { kind: "datasheet", label: "Controller datasheet (PDF)", hint: "Peripherals → MCAL", accept: ".pdf" },
];

// Optional auxiliary inputs on the Requirements page. If provided they feed
// communication (DBC), diagnostics (DID/DTC) and MCAL (datasheet) downstream.
export function AuxUploads({ project }: { project: Project }) {
  const [items, setItems] = useState<AuxInput[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    inputsClient.list(project.id).then(setItems).catch(() => {});
  }, [project.id]);

  const onFile = async (kind: string, file?: File) => {
    if (!file) return;
    setBusy(kind);
    setError(null);
    try {
      await inputsClient.upload(project.id, kind, file);
      setItems(await inputsClient.list(project.id));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const byKind: Record<string, AuxInput> = Object.fromEntries(items.map((i) => [i.kind, i]));

  return (
    <div className="aux">
      <div className="aux__title">Optional inputs — DBC · DID · DTC · datasheet</div>
      <p className="aux__sub">Upload if available; they feed communication, diagnostics and the MCAL.</p>
      {error && <p className="an__error">{error}</p>}
      <div className="aux__grid">
        {KINDS.map((k) => (
          <label key={k.kind} className="aux__card">
            <div className="aux__label">{k.label}</div>
            <div className="aux__hint">{k.hint}</div>
            <input
              type="file"
              accept={k.accept}
              disabled={busy === k.kind}
              onChange={(e) => onFile(k.kind, e.target.files?.[0] ?? undefined)}
            />
            {busy === k.kind && <div className="aux__have">Uploading…</div>}
            {busy !== k.kind && byKind[k.kind] && (
              <div className="aux__have">✓ {byKind[k.kind].filename} ({byKind[k.kind].textChars} chars read)</div>
            )}
          </label>
        ))}
      </div>
    </div>
  );
}
