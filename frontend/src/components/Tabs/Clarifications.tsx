import { useEffect, useState } from "react";
import type { Project } from "../../types/project";
import { ecuBuildClient } from "../../api/ecuBuildClient";
import { ecuArchClient } from "../../api/ecuArchClient";
import { useProject } from "../../state/projectStore";
import { EcuRefinePanel } from "./EcuRefinePanel";
import { EcuPlatformPanel } from "./EcuPlatformPanel";
import { EcuBuildPanel } from "./EcuBuildPanel";

// Clarifications = the classification page, in three steps: the top-level ECU
// profile, the detailed technical breakdown the AI generates from it, then the
// platform + L1 requirements. The profile used to be confirmed on the System
// Engineering dashboard (Analysis), which no longer shows it; it is confirmed
// here now (KARNEX, 2026-12-09: the button stayed disabled with "Confirm the
// top-level ECU profile on the Dashboard first"). Confirming the platform unlocks the
// Architecture stage; the "Confirm & continue to Architecture" button explicitly
// opens that stage, refreshes the project (to pick up the now-visible tab) and
// navigates there, which starts the architecture flow.
export function Clarifications({ project }: { project: Project }) {
  const { setActiveTab, refreshProject } = useProject();
  const [profileConfirmed, setProfileConfirmed] = useState<boolean | null>(null);
  const [refineConfirmed, setRefineConfirmed] = useState(false);
  const [platformConfirmed, setPlatformConfirmed] = useState(false);
  const [going, setGoing] = useState(false);

  useEffect(() => {
    ecuBuildClient
      .get(project.id)
      .then((exp) => setProfileConfirmed(!!exp?.confirmed))
      .catch(() => setProfileConfirmed(false));
    ecuBuildClient
      .getPlatform(project.id)
      .then((p) => setPlatformConfirmed(!!p?.confirmed))
      .catch(() => setPlatformConfirmed(false));
  }, [project.id]);

  const goToArchitecture = async () => {
    setGoing(true);
    try {
      await ecuArchClient.open(project.id).catch(() => {}); // unlock the Architecture stage
      await refreshProject(); // pick up the newly-visible tab
    } finally {
      setGoing(false);
      setActiveTab("architecture");
    }
  };

  return (
    <div className="clar">
      <div className="clar__head">
        <div>
          <h2 className="clar__title">Clarifications</h2>
          <p className="clar__sub">
            Three steps before the architecture: 1 · confirm the top-level ECU
            profile, 2 · confirm the detailed classification the AI generates
            from it, 3 · confirm the platform and L1 requirements. Fill or adjust
            each field; every section has a manual box for anything not listed.
          </p>
        </div>
        <div className="clar__actions">
          <button
            className="btn btn--primary btn--ai"
            disabled={!platformConfirmed || going}
            title={
              platformConfirmed
                ? "Confirm the classification and start the architecture"
                : !profileConfirmed
                  ? "Confirm the ECU profile (step 1 below) first"
                  : !refineConfirmed
                    ? "Confirm the detailed classification (step 2 below) first"
                    : "Confirm the platform and L1 requirements (step 3 below) first"
            }
            onClick={goToArchitecture}
          >
            <span className="btn__spark" aria-hidden>✦</span>
            {going ? "Opening Architecture…" : "Confirm & continue to Architecture →"}
          </button>
        </div>
      </div>

      {!platformConfirmed && profileConfirmed !== null && (
        <p className="clar__gate" role="status">
          {!profileConfirmed
            ? "Step 1 of 3: confirm the top-level ECU profile below. The detailed classification is generated from it."
            : !refineConfirmed
              ? "Step 2 of 3: confirm the detailed classification below. The platform is recommended from it."
              : "Step 3 of 3: confirm the platform and L1 requirements below. Then continue to the architecture."}
        </p>
      )}

      {profileConfirmed !== null && (
        <section aria-label="1 · ECU profile">
          <h3 className="clar__step">1 · ECU profile</h3>
          <EcuBuildPanel project={project} onConfirmedChange={setProfileConfirmed} />
        </section>
      )}

      {profileConfirmed && (
        <EcuRefinePanel
          project={project}
          startEnabled={profileConfirmed}
          onConfirmedChange={setRefineConfirmed}
        />
      )}

      {refineConfirmed && (
        <EcuPlatformPanel
          project={project}
          startEnabled={refineConfirmed}
          onConfirmedChange={setPlatformConfirmed}
        />
      )}
    </div>
  );
}
