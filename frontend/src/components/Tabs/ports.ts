import type { Application, AppSignal } from "../../api/workspaceClient";

// Engineering port view of one feature (application):
//   LEFT  = Require ports (its inputs)
//   RIGHT = Provide ports (its outputs)
// grouped by where the signal comes from or goes to. Only the signal records of
// the feature are used: no port is invented, and each signal appears once.

export type PortCategory = "can" | "lin" | "hw" | "internal" | "net";

export const CATEGORY_LABEL: Record<PortCategory, string> = {
  can: "CAN",
  lin: "LIN",
  hw: "Hardwired",
  internal: "Internal",
  net: "Network (bus not stated)",
};
const ORDER: PortCategory[] = ["can", "lin", "hw", "internal", "net"];

export interface Port {
  name: string;
  category: PortCategory;
  signal: AppSignal;
  /** Internal: the features this one takes the signal from (require) or gives it to (provide). */
  peers: string[];
}
export interface PortGroup { category: PortCategory; label: string; ports: Port[] }
export interface FeaturePorts { require: PortGroup[]; provide: PortGroup[]; requireCount: number; provideCount: number }

export const portKey = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "");

/** The bus of a signal record. Legacy records without a known "via" are hardwired, as the server stores them. */
function busOf(s: AppSignal): PortCategory {
  const v = (s.via ?? "hw") as string;
  return v === "can" || v === "lin" || v === "internal" ? v : v === "net" ? "net" : "hw";
}

/** The signals of a list, once each (first record wins; a later one adds a pin the first lacked). */
function unique(list: AppSignal[] | undefined): AppSignal[] {
  const out = new Map<string, AppSignal>();
  for (const s of list ?? []) {
    const name = (s?.name ?? "").trim();
    const k = portKey(name);
    if (!k) continue;                                   // a record without a name is not a port
    const have = out.get(k);
    if (!have) out.set(k, { ...s, name });
    else if (!have.pin && s.pin) out.set(k, { ...have, pin: s.pin });
  }
  return [...out.values()];
}

function group(ports: Port[]): PortGroup[] {
  return ORDER.map((c) => ({ category: c, label: CATEGORY_LABEL[c], ports: ports.filter((p) => p.category === c) }))
    .filter((g) => g.ports.length);
}

/**
 * Ports of `app` among `apps`. An input that another feature of the same ECU provides is an
 * Internal require port (the dependency is kept: `peers` names the providers). An output keeps
 * its bus; the features that use it are listed in `peers`.
 */
export function portsOf(app: Application, apps: Application[]): FeaturePorts {
  const others = apps.filter((a) => a.id !== app.id);
  const providers = new Map<string, string[]>();
  const users = new Map<string, string[]>();
  for (const o of others) {
    for (const s of unique(o.outputs)) providers.set(portKey(s.name), [...(providers.get(portKey(s.name)) ?? []), o.name]);
    for (const s of unique(o.inputs)) users.set(portKey(s.name), [...(users.get(portKey(s.name)) ?? []), o.name]);
  }
  const require = unique(app.inputs).map((s): Port => {
    const from = providers.get(portKey(s.name)) ?? [];
    return { name: s.name, signal: s, category: from.length ? "internal" : busOf(s), peers: from };
  });
  const provide = unique(app.outputs).map((s): Port => ({ name: s.name, signal: s, category: busOf(s), peers: users.get(portKey(s.name)) ?? [] }));
  return { require: group(require), provide: group(provide), requireCount: require.length, provideCount: provide.length };
}
