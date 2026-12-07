import { useEffect, useState } from "react";
import type { Project, ProjectSnapshot } from "../../types/project";
import { projectClient } from "../../api/projectClient";
import { projectInfoClient } from "../../api/projectInfoClient";
import { serverDraft } from "../Wizard/wizardDraft";
import { useProject } from "../../state/projectStore";
import { AnalysisPanel } from "./AnalysisPanel";
import { EcuSelectPanel } from "./EcuSelectPanel";
import { WorkspacePanel } from "./WorkspacePanel";
import { PeripheralSettingsPanel } from "./PeripheralSettingsPanel";
import { ApplicationDiagramPanel } from "./ApplicationDiagramPanel";
import { ValidationDrawer } from "../ValidationDrawer";
import { validationClient } from "../../api/validationClient";
import type { ValidationIssue } from "../../types/validation";
import { requirementClient } from "../../api/requirementClient";
import { analysisClient } from "../../api/analysisClient";
import { AiLogPanel } from "../AiLogPanel";
import { AiProgress } from "../AiProgress";

// Phase 2.2 project snapshot. Cards derive from server-computed snapshot;
// the "next action" nudges the engineer toward the first incomplete step.
export function Dashboard({ project }: { project: Project }) {
  const { setActiveTab, refreshProject } = useProject();
  const [snap, setSnap] = useState<ProjectSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [issues, setIssues] = useState<ValidationIssue[] | null>(null);
  const [drawer, setDrawer] = useState(false);
  const [validating, setValidating] = useState(false);
  const [analyzing, setAnalyzing] = useState(false);
  const [showLog, setShowLog] = useState(false);

  useEffect(() => {
    let alive = true;
    projectClient
      .snapshot(project.id)
      .then((s) => alive && setSnap(s))
      .catch((e) => alive && setError(e instanceof Error ? e.message : String(e)));
    return () => {
      alive = false;
    };
  }, [project.id, project.updatedAt]);

  // the customer from Project setup's Customer card; an older project's set-up value until the card is filled
  const [oem, setOem] = useState("");
  useEffect(() => {
    let alive = true;
    projectInfoClient.get(project.id).then((i) => { if (alive) setOem(i.customer.oem); }).catch(() => undefined);
    return () => { alive = false; };
  }, [project.id, project.updatedAt]);
  const customer = oem || project.setup.customer || "";
  const platform = project.setup.vehiclePlatform || "";
  // Project setup is name, domain (asked at creation) and ECU: done once the ECU is chosen (saved on the project,
  // or picked in the set-up that is still going on)
  const [draftEcu, setDraftEcu] = useState(false);
  useEffect(() => {
    let alive = true;
    void serverDraft(project.id).then((d) => { if (alive) setDraftEcu(!!d && (d.ecuNo != null || !!d.custom)); });
    return () => { alive = false; };
  }, [project.id, project.updatedAt]);
  const setupDone = !!(project.ecuType || project.setup.ecuType || draftEcu);
  const canValidate = snap?.analysisStatus === "complete";
  const hasFiles = (snap?.importedFiles ?? 0) > 0;
  const canAnalyze = hasFiles && snap?.analysisStatus !== "complete";

  const runAnalyze = async () => {
    setAnalyzing(true);
    setError(null);
    try {
      await analysisClient.analyze(project.id);
      setShowLog(true);
      await refreshProject();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setShowLog(true);
      await refreshProject();
    } finally {
      setAnalyzing(false);
    }
  };

  const runValidate = async () => {
    setValidating(true);
    setError(null);
    try {
      const found = await validationClient.validate(project.id);
      setIssues(found);
      setDrawer(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setValidating(false);
    }
  };

  type NextStep = {
    title: string;
    body: string;
    actionLabel: string;
    run: () => void;
    primary?: boolean;
    disabled?: boolean;
  };

  const nextStep: NextStep | null = (() => {
    if (!setupDone) {
      return {
        title: "Next: choose the ECU",
        body: "Pick the ECU in Project setup; the board, pins and K-Stack steps follow from it.",
        actionLabel: "Open Project setup",
        run: () => setActiveTab("settings"),
      };
    }
    if (!hasFiles) {
      return {
        title: "Next: add requirements",
        body: "Import documents or write requirements before AI can identify the ECU.",
        actionLabel: "Go to Requirements",
        run: () => setActiveTab("requirements"),
      };
    }
    if (canAnalyze) {
      return {
        title: "Next: analyze with AI",
        body: "Extract statements, classify them, and identify the ECU type from your sources.",
        actionLabel: analyzing ? "Analyzing…" : "Analyze requirements with AI",
        run: () => void runAnalyze(),
        primary: true,
        disabled: analyzing,
      };
    }
    if (canValidate) {
      return {
        title: "Next: validate the project",
        body: "Run rule checks, resolve open issues, then generate structured requirements.",
        actionLabel: validating ? "Validating…" : "Validate project",
        run: () => void runValidate(),
        disabled: validating,
      };
    }
    return null;
  })();

  return (
    <div className="dash">
      <div className="dash__head">
        <div>
          <h2 className="dash__title">{project.name}</h2>
          {(customer || platform) && (
            <p className="dash__sub">{[customer, platform].filter(Boolean).join(" · ")}</p>
          )}
        </div>
        <div className="dash__head-actions">
          {canAnalyze && (
            <button
              className="btn btn--primary btn--ai"
              onClick={runAnalyze}
              disabled={analyzing}
              title="Runs AI extraction, classification and ECU identification."
            >
              <span className="btn__spark" aria-hidden>✦</span>
              {analyzing ? "Analyzing with AI…" : "Analyze requirements with AI"}
            </button>
          )}
          {hasFiles && (
            <button className="btn" onClick={() => setShowLog((v) => !v)}>
              {showLog ? "Hide AI log" : "AI log"}
            </button>
          )}
          {canValidate && (
            <button className="btn" onClick={runValidate} disabled={validating}>
              {validating ? "Validating…" : "Validate project"}
            </button>
          )}
          {canValidate && (
            <button
              className="btn btn--primary"
              onClick={async () => {
                try {
                  await requirementClient.generate(project.id);
                  await refreshProject();
                  // Stay on the dashboard: the AI ECU identification/confirmation
                  // panel (AnalysisPanel) and generated-requirement cards live here.
                  setActiveTab("dashboard");
                } catch (e) {
                  setError(e instanceof Error ? e.message : String(e));
                }
              }}
            >
              Generate requirements
            </button>
          )}
        </div>
      </div>

      {nextStep && (
        <div className="nextstep" role="status">
          <div className="nextstep__copy">
            <strong className="nextstep__title">{nextStep.title}</strong>
            <p className="nextstep__body">{nextStep.body}</p>
          </div>
          <button
            className={`btn ${nextStep.primary ? "btn--primary btn--ai" : "btn--primary"}`}
            onClick={nextStep.run}
            disabled={nextStep.disabled}
          >
            {nextStep.primary && <span className="btn__spark" aria-hidden>✦</span>}
            {nextStep.actionLabel}
          </button>
        </div>
      )}

      {drawer && issues && (
        <ValidationDrawer
          projectId={project.id}
          issues={issues}
          onClose={() => {
            setDrawer(false);
            void refreshProject();
          }}
          onChanged={setIssues}
        />
      )}

      {showLog && (
        <AiLogPanel
          projectId={project.id}
          refreshKey={project.updatedAt}
          onClose={() => setShowLog(false)}
        />
      )}

      {error && <p className="dash__error">{error}</p>}

      {analyzing && <AiProgress label="Analyzing requirements with AI…" expectedMs={30000} />}

      <div className="cards">
        <SnapCard label="Imported files" value={snap?.importedFiles ?? "—"} />
        <SnapCard label="Requirements" value={snap?.requirementCount ?? "—"} />
        <SnapCard
          label="Open questions"
          value={snap?.openQuestions ?? "—"}
          tone={snap && snap.openQuestions > 0 ? "warn" : undefined}
        />
        <SnapCard label="Validation" value={statusText(snap?.validationStatus)} />
        <SnapCard label="Architecture" value={statusText(snap?.architectureStatus)} />
        <SnapCard label="Generation" value={statusText(snap?.generationStatus)} />
        <SnapCard label="Build" value={statusText(snap?.buildStatus)} />
        <SnapCard label="Tests" value={statusText(snap?.testStatus)} />
      </div>

      <EcuSelectPanel project={project} />
      <WorkspacePanel project={project} />
      <ApplicationDiagramPanel project={project} />
      <PeripheralSettingsPanel project={project} />

      <AnalysisPanel project={project} />

      <div className="dash__row">
        <div className="dash__panel">
          <h3 className="dash__panel-title">Identified ECU</h3>
          <p className="dash__ecu" data-testid="dash-ecu">
            {snap?.identifiedEcu ?? "Not identified"}
          </p>
          <p className="dash__hint">
            Analysis status: {statusText(snap?.analysisStatus)}
          </p>
        </div>
        <div className="dash__panel">
          <h3 className="dash__panel-title">Latest activity</h3>
          <p className="dash__activity">{snap?.latestActivity ?? "—"}</p>
        </div>
      </div>
    </div>
  );
}

function SnapCard({
  label,
  value,
  tone,
}: {
  label: string;
  value: string | number;
  tone?: "warn";
}) {
  return (
    <div className="card">
      <div className="card__label">{label}</div>
      <div className={`card__value ${tone === "warn" ? "card__value--warn" : ""}`}>
        {value}
      </div>
    </div>
  );
}

function statusText(s?: string): string {
  if (!s) return "—";
  return s.replace(/_/g, " ");
}
