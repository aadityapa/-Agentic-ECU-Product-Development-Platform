import { useState } from "react";

interface Props {
  onSubmit: (text: string, name?: string) => void;
  onCancel: () => void;
}

// "Create Requirements Manually": collect the requirement text (and optional
// project name) first — a draft project is then auto-created from it.
export function ManualRequirementPrompt({ onSubmit, onCancel }: Props) {
  const [text, setText] = useState("");
  const [name, setName] = useState("");
  const valid = text.trim().length > 0;

  return (
    <div className="modal__backdrop" onClick={onCancel}>
      <div
        className="modal modal--wide"
        role="dialog"
        aria-modal="true"
        aria-label="Create requirements manually"
        onClick={(e) => e.stopPropagation()}
      >
        <h3 className="modal__title">Describe your ECU requirements</h3>
        <p className="modal__muted">
          Write in plain language — incomplete or informal is fine. A draft
          project is created from this automatically.
        </p>

        <label className="mrp__label">Requirements</label>
        <textarea
          className="mrp__area"
          autoFocus
          rows={7}
          placeholder="I need a dashboard ECU that displays vehicle speed, fuel level and warning lamps, receiving most information over two CAN channels."
          value={text}
          onChange={(e) => setText(e.target.value)}
        />

        <label className="mrp__label">Project name (optional)</label>
        <input
          className="modal__input"
          placeholder="Derived from your text if left blank"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />

        <div className="modal__actions">
          <button className="btn" onClick={onCancel}>Cancel</button>
          <button
            className="btn btn--primary"
            disabled={!valid}
            onClick={() => onSubmit(text.trim(), name.trim() || undefined)}
          >
            Create project
          </button>
        </div>
      </div>
    </div>
  );
}
