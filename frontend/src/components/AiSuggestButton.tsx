// P9 — reusable "AI suggest" control. Drops next to any field; asks the backend
// for a suggested value and hands it back via onApply. The user always chooses
// to apply — suggestions never overwrite silently.
import { useState } from "react";
import { suggestionClient } from "../api/suggestionClient";

export function AiSuggestButton({
  projectId,
  field,
  label,
  currentValue,
  onApply,
}: {
  projectId: string;
  field: string;
  label?: string;
  currentValue?: string;
  onApply: (value: string, rationale: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [tip, setTip] = useState<string>("");

  const ask = async () => {
    setBusy(true);
    try {
      const s = await suggestionClient.suggest(
        projectId,
        field,
        label ?? field,
        currentValue ?? "",
      );
      setTip(
        `${s.rationale}${
          s.alternatives?.length ? `  ·  alternatives: ${s.alternatives.join(", ")}` : ""
        }`,
      );
      if (s.value) onApply(s.value, s.rationale);
    } catch (e) {
      setTip(`Suggestion failed: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <button
      type="button"
      className="btn btn--ghost btn--xs ai-suggest"
      onClick={ask}
      disabled={busy}
      title={tip || "Ask AI to suggest a value"}
    >
      {busy ? "…" : "✨ AI"}
    </button>
  );
}
