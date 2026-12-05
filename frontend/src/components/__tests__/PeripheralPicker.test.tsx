import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PeripheralPicker } from "../Wizard/PeripheralPicker";

const catalog = [
  { id: "spi", label: "SPI", instances: "QSPI", help: "", max: null, modules: ["Spi"] },
  { id: "adc", label: "ADC units", instances: "TMADC", help: "", max: null, modules: ["Adc"] },
  { id: "hsm", label: "Security module", instances: "HSM", help: "", max: null, modules: [] },
];

describe("PeripheralPicker", () => {
  it("offers the controller's peripherals in a list, the ones the hardware calls for first", async () => {
    const onState = vi.fn();
    render(<PeripheralPicker catalog={catalog} state={{ counts: { spi: 1 }, own: [] }} onState={onState} needs={{ ai: 6 }} />);
    const pick = screen.getByLabelText("Peripherals of this controller");
    // SPI is already added, so it is not offered again; ADC is recommended because there are analog inputs
    expect(within(pick).getAllByRole("option").map((o) => o.textContent)).toEqual([
      "Choose a peripheral…", "ADC units (TMADC) - recommended for your inputs and outputs", "Security module (HSM)"]);
    await userEvent.selectOptions(pick, "adc");
    expect(onState).toHaveBeenCalledWith({ counts: { spi: 1, adc: 1 }, own: [] });
  });
});
