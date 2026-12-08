import type { KarnexVariant } from "../../api/ecuSelectClient";

/** What a board's connectors offer, by resource key (HSIS import and the board list). */
export const RESOURCE_LABEL: Record<string, string> = {
  di: "digital inputs", ai: "analog inputs", wss: "wheel-speed inputs", hsOut: "high-side outputs",
  lsOut: "low-side outputs", hbridge: "H-bridge outputs", pwmOut: "PWM outputs", can: "CAN", lin: "LIN",
  ethernet: "Ethernet", flexray: "FlexRay", kline: "K-Line",
};

/** A board as it is, with no requirement held against it: its MCU and what its connectors have
 *  (the board step comes before the requirements are known; KARNEX, 2026-12-08 20:36). */
export function boardSummary(v: KarnexVariant | undefined, mcu = ""): string {
  const chip = v?.mcu || mcu;
  const has = Object.keys(RESOURCE_LABEL)
    .filter((k) => (v?.resources?.[k] ?? 0) > 0)
    .map((k) => `${v!.resources[k]} ${RESOURCE_LABEL[k]}`);
  return [chip ? `MCU ${chip}` : "", has.join(", ")].filter(Boolean).join(". ") + (chip || has.length ? "." : "");
}
