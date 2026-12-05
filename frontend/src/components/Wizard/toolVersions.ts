// Versions offered in the "K-Stack and IDE" step. Newest first. Add a line when a
// new release is in use; "Other…" on the screen takes anything not listed here.

/** Workspace platform id → released versions. */
export const WORKSPACE_VERSIONS: Record<string, string[]> = {
  s32ds: ["3.6", "3.5", "3.4", "3.3", "3.2", "3.1", "2.2 (for ARM)", "2018.R1 (for ARM)"],
  aurix: ["1.10.6", "1.10.2", "1.9.20", "1.9.12", "1.9.4", "1.8.0", "1.7.2"],
  e2studio: ["2025-07", "2025-04", "2025-01", "2024-10", "2024-07", "2024-04", "2024-01", "2023-10", "2023-07"],
  csplus: ["V8.13", "V8.12", "V8.11", "V8.10", "V8.09"],
  tasking: ["SmartCode v10.3r1", "SmartCode v10.2r1", "SmartCode v10.1r1", "TriCore v6.3r1", "TriCore v6.2r2"],
  keil: ["5.41", "5.40", "5.39", "5.38", "5.37", "5.36"],
  iar: ["9.60", "9.50", "9.40", "9.30", "9.20", "8.50"],
  ghs: ["MULTI 8.1.4", "MULTI 7.1.6", "MULTI 7.1.4", "MULTI 6.1.6"],
  eclipse: ["2025-06", "2025-03", "2024-12", "2024-09", "2024-06", "2024-03"],
  stm32cubeide: ["1.18", "1.17", "1.16", "1.15", "1.14"],
  ccs: ["20.2", "20.1", "12.8", "12.7", "12.6"],
  mplab: ["6.25", "6.20", "6.15", "6.10", "6.05", "6.00"],
};

/** Compilers usually used for each MCU vendor. */
export const COMPILERS: Record<string, string[]> = {
  NXP: ["GCC (arm-none-eabi)", "Green Hills (GHS)", "IAR", "Wind River Diab"],
  Infineon: ["TASKING", "HighTec GCC", "Green Hills (GHS)"],
  Renesas: ["CC-RH", "Green Hills (GHS)", "IAR"],
  Microchip: ["GCC (arm-none-eabi)", "IAR", "Keil / Arm Compiler"],
};
export const ALL_COMPILERS = [...new Set(Object.values(COMPILERS).flat())];

/** Compiler → released versions. */
export const COMPILER_VERSIONS: Record<string, string[]> = {
  "GCC (arm-none-eabi)": ["13.3.1", "13.2.1", "12.3.1", "11.4.0", "10.3.1", "10.2.0", "9.2.0", "6.3.1"],
  "Green Hills (GHS)": ["2023.1.4", "2022.1.4", "2021.1.4", "2020.1.4", "2019.1.4", "2018.1.4", "2017.1.4"],
  IAR: ["9.60", "9.50", "9.40", "9.30", "9.20", "8.50"],
  "Wind River Diab": ["7.0.5", "7.0.4", "5.9.7", "5.9.6"],
  TASKING: ["SmartCode v10.3r1", "SmartCode v10.2r1", "SmartCode v10.1r1", "TriCore v6.3r1", "TriCore v6.2r2"],
  "HighTec GCC": ["LLVM 8.1.0", "LLVM 8.0.0", "4.9.4.1", "4.9.3.0"],
  "CC-RH": ["V2.07.00", "V2.06.00", "V2.05.00", "V2.04.00", "V2.03.00"],
  "Keil / Arm Compiler": ["6.22", "6.21", "6.19", "6.16", "5.06"],
};

/** Version in an installation path: "C:\NXP\S32DS.3.5\…" → "3.5". */
export function versionInPath(path: string | undefined): string {
  const m = (path ?? "").match(/(\d{4}-\d{2}|\d+\.\d+(?:\.\d+)?)/);
  return m ? m[1] : "";
}
