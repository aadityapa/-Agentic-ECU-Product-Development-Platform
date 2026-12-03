import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Requirements } from "../Tabs/Requirements";
import { ProjectProvider } from "../../state/projectStore";
import { documentClient } from "../../api/documentClient";
import type { Project } from "../../types/project";
import type { EcuDocument } from "../../types/document";

const project = { id: "p1", name: "X" } as unknown as Project;

// Requirements uses useProject() (Analyze action), so it needs a provider.
const renderReq = () =>
  render(
    <ProjectProvider initialProject={project}>
      <Requirements project={project} />
    </ProjectProvider>,
  );

const manualDoc: EcuDocument = {
  id: "DOC-1",
  projectId: "p1",
  filename: "Manual entry.txt",
  kind: "manual",
  sizeBytes: 40,
  sha256: "abc",
  version: 1,
  importedAt: "2026-01-01T00:00:00Z",
  status: "extracted",
  unitCount: 1,
};

describe("Requirements tab", () => {
  beforeEach(() => vi.restoreAllMocks());

  it("shows the dropzone and supported formats", async () => {
    vi.spyOn(documentClient, "list").mockResolvedValue([]);
    renderReq();
    expect(await screen.findByTestId("dropzone")).toBeInTheDocument();
    expect(screen.getByText(/Excel, PDF, DOCX/)).toBeInTheDocument();
  });

  it("adds a manual requirement through the client", async () => {
    vi.spyOn(documentClient, "list").mockResolvedValue([]);
    const create = vi
      .spyOn(documentClient, "createManual")
      .mockResolvedValue(manualDoc);
    vi.spyOn(documentClient, "units").mockResolvedValue([]);

    renderReq();
    await userEvent.type(
      screen.getByPlaceholderText(/dashboard ECU/),
      "speed and fuel over CAN",
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Add manual requirement" }),
    );
    expect(create).toHaveBeenCalledWith("p1", "speed and fuel over CAN");
  });

  it("lists imported documents", async () => {
    vi.spyOn(documentClient, "list").mockResolvedValue([manualDoc]);
    renderReq();
    expect(await screen.findByText(/Manual entry\.txt/)).toBeInTheDocument();
    expect(screen.getByText(/1 units/)).toBeInTheDocument();
  });
});
