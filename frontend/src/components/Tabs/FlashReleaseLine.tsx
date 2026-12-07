import { useState } from "react";
import { flashPick, pickForFlash, releasesClient, type FlashPick } from "../../api/releasesClient";

// One line on the Flash page when a release was chosen for flashing in Release software: which release and baseline
// is being flashed. When K-Flash's job ends, the job is added to that release's flash log (version + baseline).

export function FlashReleaseLine({ projectId }: { projectId: string }) {
  const [pick, setPick] = useState<FlashPick | null>(() => flashPick(projectId));
  if (!pick) return null;
  return (
    <p className="kfl__small" data-testid="flash-release">
      Flashing release <b>{pick.version}</b> · {pick.milestone ? `${pick.milestone} · ` : ""}{pick.baseline}: add its file from Release software
      (the name carries the baseline).{" "}
      <button type="button" className="kfl__btn" onClick={() => { pickForFlash(null); setPick(null); }}>Not this release</button>
    </p>
  );
}

/** After a flash job: record it in the chosen release's flash log (nothing when no release was chosen). */
export async function recordReleaseFlash(projectId: string, job: { id?: string; state?: string; channel?: string } | null | undefined): Promise<void> {
  const pick = flashPick(projectId);
  if (!pick || !job) return;
  try {
    await releasesClient.recordFlash(projectId, pick.releaseId, { jobId: job.id ?? "", state: String(job.state ?? ""), channel: job.channel ?? "" });
  } catch { /* the flash itself is not affected */ }
}
