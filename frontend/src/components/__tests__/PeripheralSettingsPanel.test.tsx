import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PeripheralSettingsPanel } from "../Tabs/PeripheralSettingsPanel";
import { workspaceClient, type PeripheralSettings } from "../../api/workspaceClient";
import type { Project } from "../../types/project";

const project = { id: "p1", name: "Brake ECU" } as Project;

const view: PeripheralSettings = {
  family: "AURIX", mcu: "TC4D7XP", kstackConfig: "D:/p/02_KStack/Config", notes: [],
  groups: [
    {
      id: "pwm", title: "PWM outputs", help: "Start-up values.", scope: "signal",
      fields: [
        { id: "frequency", label: "Frequency", type: "number", unit: "Hz", min: 1, max: 1000000, unconfirmed: true },
        { id: "polarity", label: "Polarity", type: "choice", unconfirmed: true,
          choices: [{ label: "High active", value: "high" }, { label: "Low active", value: "low" }] },
      ],
      items: [{
        id: "pwmOut1", key: "pwm/pwmOut1", label: "Valve_PWM", detail: "A4",
        links: [{ module: "Pwm", kind: "PwmChannel", options: [], chosen: "PwmChannel_Valve_PWM", create: true, linked: "" }],
        values: {
          frequency: { value: 1000, source: "default", status: "add", param: "PwmPeriodDefault", module: "Pwm" },
          polarity: { value: "high", source: "default", status: "add", param: "PwmPolarity", module: "Pwm" },
        },
      }],
    },
    {
      id: "ai", title: "Analog inputs", help: "", scope: "signal",
      fields: [{ id: "sampleTimeNs", label: "Sample time", type: "number", unit: "ns", min: 38, max: 100000 }],
      items: [{
        id: "ai1", key: "ai/ai1", label: "Bat_Sense", detail: "A1",
        links: [{ module: "Adc", kind: "AdcChannel", options: ["AdcChannel_TMADC0_CH0", "AdcChannel_TMADC0_CH2"], chosen: "", create: false, linked: "" }],
        values: { sampleTimeNs: { value: 1000, source: "default", status: "noContainer", param: "AdcChannelSampleTimeNs", module: "Adc" } },
      }],
    },
  ],
};

beforeEach(() => {
  vi.restoreAllMocks();
  vi.spyOn(workspaceClient, "peripheralSettings").mockResolvedValue(view);
});

describe("PeripheralSettingsPanel", () => {
  it("writes the PWM values and marks the AUTOSAR names unconfirmed", async () => {
    const save = vi.spyOn(workspaceClient, "savePeripheralSettings").mockResolvedValue({
      written: 2, files: ["Pwm"], notes: ["Settings written into Pwm.xml."], view,
    });
    render(<PeripheralSettingsPanel project={project} />);
    expect(await screen.findByText("Valve_PWM")).toBeInTheDocument();
    expect(screen.getAllByText("unconfirmed").length).toBeGreaterThan(1);
    const write = screen.getByRole("button", { name: "Write to K-Stack" });
    expect(write).toBeDisabled();
    const f = screen.getByLabelText("Valve_PWM Frequency");
    await userEvent.clear(f);
    await userEvent.type(f, "20000");
    await userEvent.selectOptions(screen.getByLabelText("Valve_PWM Polarity"), "low");
    expect(screen.getByText("2 changes")).toBeInTheDocument();
    await userEvent.click(write);
    expect(save).toHaveBeenCalledWith("p1", { "pwm/pwmOut1/frequency": 20000, "pwm/pwmOut1/polarity": "low" }, {});
    expect(await screen.findByText("Settings written into Pwm.xml.")).toBeInTheDocument();
  });

  it("refuses values outside the range and lets the engineer pick the K-Stack channel", async () => {
    const save = vi.spyOn(workspaceClient, "savePeripheralSettings").mockResolvedValue({ written: 0, files: [], notes: [], view });
    render(<PeripheralSettingsPanel project={project} />);
    await userEvent.click(await screen.findByRole("tab", { name: /Analog inputs/ }));
    const t = screen.getByLabelText("Bat_Sense Sample time");
    await userEvent.clear(t);
    await userEvent.type(t, "5");
    expect(screen.getByRole("button", { name: "Write to K-Stack" })).toBeDisabled();
    await userEvent.clear(t);
    await userEvent.type(t, "500");
    await userEvent.selectOptions(screen.getByLabelText("Bat_Sense Adc channel"), "AdcChannel_TMADC0_CH2");
    await userEvent.click(screen.getByRole("button", { name: "Write to K-Stack" }));
    expect(save).toHaveBeenCalledWith("p1", { "ai/ai1/sampleTimeNs": 500 }, { "ai/ai1": { Adc: "AdcChannel_TMADC0_CH2" } });
  });
});
