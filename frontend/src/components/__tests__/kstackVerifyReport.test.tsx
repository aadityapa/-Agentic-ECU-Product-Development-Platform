import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { findingsCsv, type Finding } from "../../api/kstackVerify";
import { KStackVerifyReport } from "../Wizard/KStackVerifyReport";

const f = (severity: Finding["severity"], item: string): Finding => ({ severity, module: "Com", item, parameter: "ComBitSize", expected: "8", actual: "4", note: 'K-Stack said "no"' });

describe("K-Stack against the requirements", () => {
  it("lists errors, warnings and corrections, and brings up what is still open when the run has ended", async () => {
    const result = { checked: 40, findings: [f("error", "CAN0 A.x"), f("warning", "CAN0 B.y"), f("fixed", "CAN0 C.z")] };
    const { rerender } = render(<KStackVerifyReport result={result} finished={false} />);
    expect(screen.getByRole("status")).toHaveTextContent("40 values compared: 1 corrected, 1 error, 1 warning.");
    expect(screen.queryByRole("dialog")).toBeNull();                         // not while K-Stack is still working
    rerender(<KStackVerifyReport result={result} finished />);
    const dialog = screen.getByRole("dialog", { name: "Not aligned with the requirements" });
    expect(within(dialog).getByText("2 points could not be aligned with the requirements")).toBeInTheDocument();
    expect(within(dialog).getByText("CAN0 A.x")).toBeInTheDocument();
    expect(within(dialog).getByText("CAN0 B.y")).toBeInTheDocument();
    expect(within(dialog).queryByText("CAN0 C.z")).toBeNull();               // corrected: not an open point
    await userEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Show what is still open" }));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("lists the values K-Stack refused once, on their own, and not among the errors", () => {
    const result = { checked: 3, findings: [f("error", "CAN0 A.x"), { ...f("refused", "GptChannel_Main"), module: "Gpt", note: "K-Stack refused it: no container" }] };
    render(<KStackVerifyReport result={result} finished={false} />);
    expect(screen.getByRole("status")).toHaveTextContent("3 values compared: 0 corrected, 1 error, 0 warnings, 1 refused by K-Stack.");
    expect(screen.getByText(/1 error: differ from the requirement/)).toBeInTheDocument();
    expect(screen.getByText(/1 value K-Stack refused/)).toBeInTheDocument();
    expect(screen.getAllByText("GptChannel_Main")).toHaveLength(1);
  });

  it("shows no window when everything is aligned or was corrected", () => {
    render(<KStackVerifyReport result={{ checked: 12, findings: [f("fixed", "CAN0 C.z")] }} finished />);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("button", { name: "Show what is still open" })).toBeNull();
  });

  it("writes the list as a file for Excel", () => {
    expect(findingsCsv([f("error", "CAN0 A.x")])).toBe('Severity,Module,Item,Parameter,Requirement,K-Stack,Note\r\n"error","Com","CAN0 A.x","ComBitSize","8","4","K-Stack said ""no"""');
  });
});
