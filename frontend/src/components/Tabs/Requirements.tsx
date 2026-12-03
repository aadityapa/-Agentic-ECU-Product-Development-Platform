import { useCallback, useEffect, useRef, useState } from "react";
import type { Project } from "../../types/project";
import type { EcuDocument, ExtractedUnit } from "../../types/document";
import { documentClient } from "../../api/documentClient";
import { analysisClient } from "../../api/analysisClient";
import { useProject } from "../../state/projectStore";
import { AuxUploads } from "../AuxUploads";

// Phase 3 Requirements tab. Left: imported documents + manual editor with a
// drag-and-drop upload zone. Right: extraction preview with source references.
export function Requirements({ project }: { project: Project }) {
  const [docs, setDocs] = useState<EcuDocument[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [units, setUnits] = useState<ExtractedUnit[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [manual, setManual] = useState("");
  const [dragOver, setDragOver] = useState(false);
  const [analyzing, setAnalyzing] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const { refreshProject, setActiveTab } = useProject();

  const refresh = useCallback(async () => {
    try {
      setDocs(await documentClient.list(project.id));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [project.id]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    if (!selected) {
      setUnits([]);
      return;
    }
    documentClient
      .units(project.id, selected)
      .then(setUnits)
      .catch((e) => setError(e instanceof Error ? e.message : String(e)));
  }, [project.id, selected]);

  const doUpload = async (files: FileList | File[]) => {
    setBusy(true);
    setError(null);
    try {
      const added = await documentClient.upload(project.id, files);
      await refresh();
      if (added[0]) setSelected(added[0].id);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const doManual = async () => {
    if (!manual.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const doc = await documentClient.createManual(project.id, manual.trim());
      setManual("");
      await refresh();
      setSelected(doc.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const doAnalyze = async () => {
    setAnalyzing(true);
    setError(null);
    try {
      await analysisClient.analyze(project.id);
      await refreshProject();
      setActiveTab("dashboard");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setAnalyzing(false);
    }
  };

  const hasExtracted = docs.some((d) => d.status === "extracted");

  return (
    <div className="req">
      <div className="req__left">
        <h2 className="req__title">Requirements input</h2>
        {error && <p className="req__error" role="alert">{error}</p>}

        <div
          className={`dropzone ${dragOver ? "is-over" : ""}`}
          onDragOver={(e) => {
            e.preventDefault();
            setDragOver(true);
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragOver(false);
            if (e.dataTransfer.files.length) void doUpload(e.dataTransfer.files);
          }}
          onClick={() => fileRef.current?.click()}
          data-testid="dropzone"
        >
          <span className="dropzone__icon" aria-hidden>⇪</span>
          <span className="dropzone__text">
            Drop requirement files here, or click to browse
          </span>
          <span className="dropzone__hint">
            Excel, PDF, DOCX, TXT, MD, CSV, JSON, XML, ARXML
          </span>
          <input
            ref={fileRef}
            type="file"
            multiple
            hidden
            onChange={(e) => e.target.files && void doUpload(e.target.files)}
          />
        </div>

        <div className="manual">
          <label className="manual__label">Or describe the ECU in plain language</label>
          <textarea
            className="manual__area"
            rows={4}
            placeholder="I need a dashboard ECU that displays vehicle speed, fuel level and warning lamps, receiving most information over two CAN channels."
            value={manual}
            onChange={(e) => setManual(e.target.value)}
          />
          <button className="btn btn--primary" onClick={doManual} disabled={busy || !manual.trim()}>
            Add manual requirement
          </button>
        </div>

        <AuxUploads project={project} />

        {hasExtracted && (
          <div className="analyze-bar">
            <button
              className="btn btn--primary"
              onClick={doAnalyze}
              disabled={analyzing}
              data-testid="analyze-btn"
            >
              {analyzing ? "Analyzing…" : "Analyze requirements"}
            </button>
            <span className="analyze-bar__hint">
              Runs AI extraction, classification and ECU identification.
            </span>
          </div>
        )}

        <div className="doclist">
          <div className="doclist__head">Imported documents ({docs.length})</div>
          {docs.length === 0 && <p className="doclist__empty">Nothing imported yet.</p>}
          {docs.map((d) => (
            <button
              key={d.id}
              className={`doc ${selected === d.id ? "is-active" : ""}`}
              onClick={() => setSelected(d.id)}
            >
              <span className="doc__name">
                {d.kind === "manual" ? "✎ " : "📄 "}
                {d.filename}
              </span>
              <span className={`doc__status doc__status--${d.status}`}>
                {d.status === "error" ? "unreadable" : `${d.unitCount} units`}
                {d.version > 1 ? ` · v${d.version}` : ""}
              </span>
            </button>
          ))}
        </div>
      </div>

      <div className="req__right">
        <div className="preview__head">
          <span>Extraction preview</span>
          <span className="preview__untrusted" title="Uploaded content is treated as untrusted data">
            🛡 untrusted content
          </span>
        </div>
        {!selected && <p className="preview__empty">Select a document to preview its extracted units.</p>}
        {selected && units.length === 0 && (
          <p className="preview__empty">No extractable units (may be unreadable).</p>
        )}
        <ul className="units">
          {units.map((u) => (
            <li key={u.id} className="unit">
              <span className="unit__ref">{refLabel(u)}</span>
              <span className="unit__content">{u.content}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

function refLabel(u: ExtractedUnit): string {
  const r = u.sourceRef;
  if (r.sheet) return `${r.sheet}:${r.row ?? "?"}`;
  if (r.page) return `p.${r.page}`;
  if (r.row) return `row ${r.row}`;
  if (r.paragraph) return `¶${r.paragraph}`;
  return u.kind;
}
