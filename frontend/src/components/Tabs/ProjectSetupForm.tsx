import { useState } from "react";
import type {
  Project,
  ProjectSetup,
  DevelopmentStandard,
  Confidentiality,
} from "../../types/project";
import { useProject } from "../../state/projectStore";
import { AiSuggestButton } from "../AiSuggestButton";
import { ProjectAgentSettingsCard } from "../Agent/AgentModelField";

// Phase 2.1 setup form. Every field is optional (the project name lives on the
// project header and is set at creation). Saving flows ecuType to the header.
export function ProjectSetupForm({ project }: { project: Project }) {
  const { updateSetup, busy } = useProject();
  const [form, setForm] = useState<ProjectSetup>(project.setup);
  const [saved, setSaved] = useState(false);

  const set = <K extends keyof ProjectSetup>(key: K, value: ProjectSetup[K]) => {
    setForm((f) => ({ ...f, [key]: value }));
    setSaved(false);
  };

  const onSave = async () => {
    await updateSetup(form);
    setSaved(true);
  };

  const text = (
    key: keyof ProjectSetup,
    label: string,
    placeholder = "",
    ai = false,
  ) => (
    <label className="field">
      <span className="field__label">
        {label}
        {ai && (
          <AiSuggestButton
            projectId={project.id}
            field={String(key)}
            label={label}
            currentValue={(form[key] as string | null) ?? ""}
            onApply={(v) => set(key, v as ProjectSetup[typeof key])}
          />
        )}
      </span>
      <input
        className="field__input"
        value={(form[key] as string | null) ?? ""}
        placeholder={placeholder}
        onChange={(e) => set(key, (e.target.value || null) as ProjectSetup[typeof key])}
      />
    </label>
  );

  return (
    <div className="setup">
      <div className="setup__head">
        <div>
          <h2 className="setup__title">Project setup</h2>
          <p className="setup__sub">
            All fields optional except the project name. Fill in what you know —
            the rest can be inferred or added later.
          </p>
        </div>
        <div className="setup__actions">
          {saved && <span className="chip chip--ok">Saved</span>}
          <button className="btn btn--primary" onClick={onSave} disabled={busy}>
            {busy ? "Saving…" : "Save setup"}
          </button>
        </div>
      </div>

      <fieldset className="setup__section">
        <legend>Identity</legend>
        <div className="setup__grid">
          <label className="field">
            <span className="field__label">Project name</span>
            <input className="field__input" value={project.name} disabled />
          </label>
          {text("customer", "Customer / organization")}
          {text("vehiclePlatform", "Vehicle platform")}
          {text("ecuName", "ECU name", "if known", true)}
          {text("ecuType", "ECU type", "e.g. IPC, ABS, BCM", true)}
          {text("vehicleSegment", "Target vehicle segment")}
        </div>
        <label className="field">
          <span className="field__label">Project description</span>
          <textarea
            className="field__input field__input--area"
            rows={3}
            value={form.description ?? ""}
            onChange={(e) => set("description", e.target.value || null)}
          />
        </label>
      </fieldset>

      <fieldset className="setup__section">
        <legend>Standard & platform</legend>
        <div className="setup__grid">
          <label className="field">
            <span className="field__label">Development standard</span>
            <select
              className="field__input"
              value={form.developmentStandard}
              onChange={(e) =>
                set("developmentStandard", e.target.value as DevelopmentStandard)
              }
            >
              <option value="unknown">Unknown</option>
              <option value="autosar_classic">AUTOSAR Classic</option>
              <option value="autosar_adaptive">AUTOSAR Adaptive</option>
              <option value="non_autosar">Non-AUTOSAR</option>
            </select>
          </label>
          {text("targetOS", "Target operating system", "", true)}
          {text("microcontroller", "Preferred microcontroller / SoC", "", true)}
          {text("compiler", "Preferred compiler", "", true)}
          {text("ide", "Preferred IDE", "", true)}
          {text("simulationTool", "Simulation tool", "", true)}
        </div>
      </fieldset>

      <fieldset className="setup__section">
        <legend>Integration & storage</legend>
        <div className="setup__grid">
          {text("kstackLocation", "KStack install / service location")}
          {text("outputDir", "Output directory")}
          {text("sourceDir", "Source-code project directory")}
          {text("vcsRepo", "Version-control repository")}
          <label className="field">
            <span className="field__label">Confidentiality level</span>
            <select
              className="field__input"
              value={form.confidentiality}
              onChange={(e) =>
                set("confidentiality", e.target.value as Confidentiality)
              }
            >
              <option value="public">Public</option>
              <option value="internal">Internal</option>
              <option value="confidential">Confidential</option>
              <option value="restricted">Restricted</option>
            </select>
          </label>
        </div>
      </fieldset>
      <ProjectAgentSettingsCard projectId={project.id} />
    </div>
  );
}
