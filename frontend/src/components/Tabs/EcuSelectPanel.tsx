import { useEffect, useMemo, useState } from "react";
import type { Project } from "../../types/project";
import { useProject } from "../../state/projectStore";
import {
  ecuSelectClient,
  type EcuSelection,
  type KarnexVariant,
} from "../../api/ecuSelectClient";
import { BoardStage, type StageView } from "../Wizard/BoardStage";
import { SetupWizard } from "../Wizard/SetupWizard";
import { assignPins, completeRequirement, editsFromSetup, placementsFromSetup } from "../Wizard/wizardModel";

// Dashboard card for the project's ECU and Karnex hardware. Shows what the
// setup wizard saved, with the same live board drawing, and reopens the
// wizard to change it. Projects started from a requirements import have no
// hardware yet; the card offers to set it up.

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function EcuSelectPanel({ project }: { project: Project }) {
  const { refreshProject } = useProject();
  const [selection, setSelection] = useState<EcuSelection | null>(null);
  const [variants, setVariants] = useState<KarnexVariant[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [editing, setEditing] = useState(false);
  const [view, setView] = useState<StageView>("3d");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    Promise.all([ecuSelectClient.get(project.id), ecuSelectClient.variants()])
      .then(([sel, vars]) => {
        if (!alive) return;
        if (vars.some((v) => !Array.isArray(v.connectors))) {
          setError("The backend is running an older version of the app. Close the ECU Backend and ECU Frontend windows, then run start.bat again.");
          return;
        }
        setSelection(sel && { ...sel, requirement: completeRequirement(sel.requirement) });
        setVariants(vars);
        setLoaded(true);
      })
      .catch((e) => alive && setError(errText(e)));
    return () => { alive = false; };
  }, [project.id]);

  const variant = variants.find((v) => v.id === selection?.variantId) ?? null;
  const hw = selection?.hardware;
  const pins = useMemo(
    () =>
      selection && variant && hw
        ? assignPins(variant, selection.requirement, hw.canChannels, hw.linChannels, editsFromSetup(variant, hw.pins),
            placementsFromSetup(variant, completeRequirement(selection.requirement), hw.pins))
        : [],
    [selection, variant, hw],
  );
  const match = selection?.matches.find((m) => m.variantId === selection.variantId) ?? null;

  const wizard = editing && (
    <SetupWizard
      existing={{ name: project.name, selection }}
      onCancel={() => setEditing(false)}
      onFinish={async (r) => {
        const saved = await ecuSelectClient.confirm(project.id, r.ecuNo, r.requirement, r.variantId, r.hardware, r.custom);
        setSelection(saved);
        setEditing(false);
        await refreshProject();
      }}
    />
  );

  if (error) return <p className="an__error">{error}</p>;
  if (!loaded) return null;

  if (!selection || !hw || !Array.isArray(hw.pins)) {
    return (
      <section className="hw" data-testid="ecusel">
        <div className="hw__head">
          <h3 className="hw__title">ECU hardware</h3>
        </div>
        <div className="hw__empty">
          <span>No ECU or board is set for this project yet. Pick the ECU, its inputs, outputs and networks, and the matching Karnex board is selected.</span>
          <button className="btn btn--primary" onClick={() => setEditing(true)}>Set up hardware</button>
        </div>
        {wizard}
      </section>
    );
  }

  const r = selection.requirement;
  return (
    <section className="hw" data-testid="ecusel">
      <div className="hw__head">
        <div>
          <h3 className="hw__title">{selection.ecuName}</h3>
          <p className="hw__sub">{selection.category}</p>
        </div>
        <button className="btn" onClick={() => setEditing(true)}>Edit hardware</button>
      </div>
      <div className="hw__grid">
        <dl className="hw__facts">
          <dt>Board</dt>
          <dd>{selection.variantName}{selection.overridden ? " (chosen manually)" : ""}</dd>
          <dt>Controller</dt>
          <dd>{selection.mcu}</dd>
          <dt>Inputs</dt>
          <dd>{r.di} digital, {r.ai} analog{r.wss ? `, ${r.wss} wheel-speed` : ""}</dd>
          <dt>Outputs</dt>
          <dd>{r.hsOut} high-side, {r.lsOut} low-side, {r.hbridge} H-bridge, {r.pwmOut} analog (PWM)</dd>
          <dt>Networks</dt>
          <dd>
            {[
              ...hw.canChannels.map((c) => `${c.name || "CAN"} at ${c.bitrate}`),
              ...hw.linChannels.map((c) => `${c.name || "LIN"} (${c.role.toLowerCase()})`),
              r.ethernet ? "Ethernet" : "", r.flexray ? "FlexRay" : "", r.kline ? "K-Line" : "",
            ].filter(Boolean).join("; ") || `${r.can} CAN, ${r.lin} LIN`}
          </dd>
          {(hw.peripherals ?? []).length > 0 && (
            <>
              <dt>Peripherals</dt>
              <dd>{(hw.peripherals ?? []).map((p) => `${p.count} × ${p.name}`).join("; ")}</dd>
            </>
          )}
          {hw.functions.length > 0 && (
            <>
              <dt>Functions</dt>
              <dd>{hw.functions.join("; ")}</dd>
            </>
          )}
          {match && match.gaps.length > 0 && (
            <>
              <dt>Short on</dt>
              <dd>{match.gaps.join("; ")}</dd>
            </>
          )}
          {match && match.externalNeeds.length > 0 && (
            <>
              <dt>Off-board</dt>
              <dd>{match.externalNeeds.join("; ")}</dd>
            </>
          )}
        </dl>
        <div className="hw__stage">
          <BoardStage
            projectName={project.name}
            ecuName={selection.ecuName}
            domain={selection.category}
            variant={variant}
            match={match}
            req={selection.requirement}
            pins={pins}
            can={hw.canChannels}
            lin={hw.linChannels}
            view={view}
            onView={setView}
          />
        </div>
      </div>
      {wizard}
    </section>
  );
}
