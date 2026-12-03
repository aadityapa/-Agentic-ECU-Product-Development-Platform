// Phase 12 (subset) export client. Triggers a server-side workbook build and
// downloads the resulting file in the browser.

const BASE = "/api/projects";

export const exportClient = {
  async downloadRequirements(projectId: string): Promise<void> {
    const res = await fetch(`${BASE}/${projectId}/export/xlsx`, { method: "POST" });
    if (!res.ok) throw new Error(`Export failed (${res.status})`);
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "requirements.xlsx";
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  },
};
