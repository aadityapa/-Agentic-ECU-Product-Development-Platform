import { useEffect, useState } from "react";
import type { Project } from "../../types/project";
import { artifactClient, type ArtifactSet } from "../../api/artifactClient";

// Phase 12 artifact generation surface (ARXML / XML / JSON / matrices) with
// per-file validation status and download.
export function ConfigurationPanel({ project }: { project: Project }) {
  const [set, setSet] = useState<ArtifactSet | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    artifactClient
      .get(project.id)
      .then(setSet)
      .catch((e) => setError(e instanceof Error ? e.message : String(e)));
  }, [project.id]);

  const generate = async () => {
    setBusy(true);
    setError(null);
    try {
      setSet(await artifactClient.generate(project.id));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="cfg">
      <div className="cfg__head">
        <div>
          <h2 className="cfg__title">Configuration &amp; artifacts</h2>
          <p className="cfg__sub">
            AUTOSAR ARXML, KStack XML, JSON project model and matrices — validated
            on generation.
          </p>
        </div>
        <button className="btn btn--primary" onClick={generate} disabled={busy}>
          {busy ? "Generating…" : set ? "Regenerate" : "Generate artifacts"}
        </button>
      </div>

      {error && <p className="cfg__error">{error}</p>}

      <ul className="cfg__list">
        {set?.artifacts.map((a) => (
          <li key={a.name} className="artifact">
            <div className="artifact__main">
              <span className="artifact__name">{a.name}</span>
              <span className="artifact__desc">{a.description}</span>
              {a.validation.issues.length > 0 && (
                <span className="artifact__issues">⚠ {a.validation.issues.join("; ")}</span>
              )}
            </div>
            <span className={`artifact__valid ${a.validation.valid ? "is-ok" : "is-bad"}`}>
              {a.validation.valid ? "valid" : "invalid"}
            </span>
            <button className="btn" onClick={() => artifactClient.download(project.id, a.name)}>
              Download
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
