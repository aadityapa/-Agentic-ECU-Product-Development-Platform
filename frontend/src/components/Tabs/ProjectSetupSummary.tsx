import type { SetupFacts } from "../Wizard/SetupWizard";

// Project setup once the ECU is set: the project's name, its domain (chosen at creation) and its ECU (Change shows
// the ECU step again), nothing more. The engineer decided against the project-information cards
// (2026-12-07); what they saved is kept on the server (/info, /project-docs) and the cards can come back from git.

interface Props {
  name: string;
  facts: SetupFacts | null;
  onChangeEcu?: () => void;
}

export function ProjectSetupSummary({ name, facts, onChangeEcu }: Props) {
  return (
    <section className="pi" aria-label="Project summary">
      <div className="pi-strip">
        <div className="pi-fact"><span>Project</span><strong>{name}</strong></div>
        <div className="pi-fact"><span>Domain</span><strong>{facts?.domain || "Not set"}</strong><small>Chosen at creation</small></div>
        <div className="pi-fact">
          <span>ECU</span><strong>{facts?.ecu || "Not set"}</strong>
          {onChangeEcu && <button type="button" className="pi-link" onClick={onChangeEcu}>Change</button>}
        </div>
      </div>
    </section>
  );
}
