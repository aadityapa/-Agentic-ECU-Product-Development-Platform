import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { AssistantChat } from "../Assistant/AssistantChat";
import { chatClient, type KnowledgeStatus } from "../../api/chatClient";

const status: KnowledgeStatus = {
  ready: true, running: false, files: 2310, chunks: 12480, root: "C:/NXP/S32DS.3.5", builtAt: "", complete: true,
  pdfSkipped: 0, progressFiles: 0, progressChunks: 0, aiProvider: "openai", aiModel: "gpt-test", aiEffort: "xhigh", appChunks: 80, ideFound: true,
};

beforeEach(() => {
  vi.restoreAllMocks();
  vi.spyOn(chatClient, "status").mockResolvedValue(status);
  vi.spyOn(chatClient, "history").mockResolvedValue([]);
});

describe("AssistantChat", () => {
  it("opens, shows what it knows and answers with its sources", async () => {
    const ask = vi.spyOn(chatClient, "ask").mockResolvedValue({
      passages: 2, usedProject: true, error: "",
      message: {
        role: "assistant", at: "", provider: "openai", model: "gpt-test", effort: "xhigh",
        text: "Call the init function [1].\n```c\nLPSPI_DRV_MasterInit(0, &state, &cfg);\n```",
        sources: [
          { n: 1, title: "lpspi_master_driver.h", path: "S32DS/software/sdk/lpspi_master_driver.h", kind: "api", cited: true },
          { n: 2, title: "other.h", path: "x/other.h", kind: "api", cited: false },
        ],
      },
    });
    render(<AssistantChat projectId="p1" projectName="abs test" area="pcb" />);
    fireEvent.click(screen.getByRole("button", { name: "Ask the assistant" }));
    expect(await screen.findByText(/12,480 passages from 2,310 files/)).toBeTruthy();
    expect(screen.getByText(/Project: abs test, model gpt-test, reasoning xhigh/)).toBeTruthy();
    expect(screen.getByText(/Karnex boards, pin tables/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Question"), { target: { value: "How do I start SPI?" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(ask).toHaveBeenCalledWith("p1", "How do I start SPI?", "pcb"));
    expect(await screen.findByText("LPSPI_DRV_MasterInit(0, &state, &cfg);")).toBeTruthy();
    expect(screen.getByText("Answered from")).toBeTruthy();
    expect(screen.getByText("lpspi_master_driver.h")).toBeTruthy();
    expect(screen.queryByText("other.h")).toBeNull();
    expect(screen.getByText("and 1 more passage read")).toBeTruthy();
    expect(screen.getByText("Written by gpt-test with xhigh reasoning")).toBeTruthy();
  });

  it("keeps the question when sending fails and warns when no key is set", async () => {
    vi.spyOn(chatClient, "status").mockResolvedValue({ ...status, aiProvider: "mock", aiModel: null });
    vi.spyOn(chatClient, "ask").mockRejectedValue(new Error("Backend is not reachable"));
    render(<AssistantChat />);
    fireEvent.click(screen.getByRole("button", { name: "Ask the assistant" }));
    expect(await screen.findByText(/No OpenAI key is set/)).toBeTruthy();
    const box = screen.getByLabelText("Question") as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "hello" } });
    fireEvent.keyDown(box, { key: "Enter" });
    expect(await screen.findByRole("alert")).toHaveProperty("textContent", "Backend is not reachable");
    expect(box.value).toBe("hello");
  });

  it("shows the project file, saves edits and says when an answer changed it", async () => {
    const file = { path: "D:/ECU Projects/abs/AI_ASSISTANT.md", name: "AI_ASSISTANT.md", content: "# abs\n\n- (none yet)" };
    const get = vi.spyOn(chatClient, "projectFile").mockResolvedValue(file);
    const save = vi.spyOn(chatClient, "saveProjectFile").mockImplementation(async (_id, content) => ({ ...file, content }));
    vi.spyOn(chatClient, "ask").mockResolvedValue({
      passages: 0, usedProject: true, error: "", fileUpdated: true, filePath: file.path,
      message: { role: "assistant", at: "", text: "I added the rule.", sources: [], provider: "openai", model: "gpt-test", fileUpdated: true },
    });
    render(<AssistantChat projectId="p1" projectName="abs" />);
    fireEvent.click(screen.getByRole("button", { name: "Ask the assistant" }));
    fireEvent.change(await screen.findByLabelText("Question"), { target: { value: "Always answer briefly" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    fireEvent.click(await screen.findByRole("button", { name: "Project file updated. Open it" }));
    const box = (await screen.findByLabelText("Project file")) as HTMLTextAreaElement;
    await waitFor(() => expect(box.value).toContain("(none yet)"));
    expect(get).toHaveBeenCalledWith("p1");
    expect(screen.getByText(file.path)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Save" })).toHaveProperty("disabled", true);
    fireEvent.change(box, { target: { value: "# abs\n\n- Use SI units" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(save).toHaveBeenCalledWith("p1", "# abs\n\n- Use SI units"));
    expect(await screen.findByText("Saved.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Back to the chat" }));
    expect(screen.getByText("I added the rule.")).toBeTruthy();
  });

  it("has no project file without a project", async () => {
    render(<AssistantChat />);
    fireEvent.click(screen.getByRole("button", { name: "Ask the assistant" }));
    await screen.findByLabelText("Question");
    expect(screen.queryByRole("button", { name: "Project file" })).toBeNull();
  });
});
