import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ProjectProvider, useProject } from "../../state/projectStore";
import { clearDraft, loadDraft, saveDraft, setWizardOpen, wizardOpen } from "../Wizard/wizardDraft";
import { vi } from "vitest";
import { projectClient } from "../../api/projectClient";

describe("what a page refresh keeps", () => {
  it("keeps the wizard's values for the tab until it is finished or cancelled", () => {
    expect(loadDraft()).toBeNull();
    setWizardOpen(true);
    saveDraft({ step: 4, name: "VCU", fns: [{ text: "Power mode", on: true }] });
    expect(wizardOpen()).toBe(true);
    expect(loadDraft()).toMatchObject({ step: 4, name: "VCU" });
    clearDraft();
    expect(loadDraft()).toBeNull();
    expect(wizardOpen()).toBe(false);
  });

  it("opens the project and the tab that were open before the refresh", async () => {
    window.sessionStorage.setItem("karnexOpenProject", "p1");
    window.sessionStorage.setItem("karnexOpenTab", "requirements");
    const get = vi.spyOn(projectClient, "get").mockResolvedValue({ id: "p1", name: "Kept project" } as never);
    const Show = () => { const { project, activeTab, restoring } = useProject(); return <p>{restoring ? "reading" : `${project?.name} / ${activeTab}`}</p>; };
    render(<ProjectProvider><Show /></ProjectProvider>);
    expect(await screen.findByText("Kept project / requirements")).toBeInTheDocument();
    expect(get).toHaveBeenCalledWith("p1");
    get.mockRestore();
  });
});
