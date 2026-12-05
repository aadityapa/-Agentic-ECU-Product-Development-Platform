import type { NetworkChoice, NetworkDoc } from "../../api/ecuSelectClient";

// Which node of each network description is the ECU being built. Its Tx signals
// are its outputs on the network, its Rx signals its inputs.

export const NOT_ON = "-";                       // the ECU is not on this network
export const netKey = (d: Pick<NetworkDoc, "document" | "where">) => `${d.document}|${d.where}`;

/** Defaults: the node guessed from the ECU name, else nothing (the engineer must say). */
export function defaultNodes(docs: NetworkDoc[], keep: Record<string, string> = {}): Record<string, string> {
  const out: Record<string, string> = {};
  for (const d of docs) {
    const k = netKey(d);
    out[k] = keep[k] && (keep[k] === NOT_ON || d.nodes.includes(keep[k])) ? keep[k] : d.suggested || "";
  }
  return out;
}

export function choicesOf(docs: NetworkDoc[], picked: Record<string, string>): NetworkChoice[] {
  return docs.map((d) => {
    const node = picked[netKey(d)];
    const on = node && node !== NOT_ON ? node : "";
    return {
      document: d.document, where: d.where, bus: d.bus, node: on,
      // in a matrix, a side that is not stated is this ECU: no transmitter → it sends,
      // no receiver → it receives (a DBC or LDF states its nodes itself, so nothing is assumed there)
      tx: on ? d.signals.filter((s) => s.sender === on || (d.kind === "matrix" && !s.sender)).map((s) => s.name) : [],
      rx: on ? d.signals.filter((s) => s.receivers.includes(on) || (d.kind === "matrix" && !s.receivers.length && !!s.sender && s.sender !== on)).map((s) => s.name) : [],
    };
  });
}

export const docLabel = (d: Pick<NetworkDoc, "document" | "where">) => (d.where ? `${d.document} (${d.where})` : d.document);
