import type { AgentDevice } from "../../api/kstackAgent";

// The devices K-Stack on this PC has data for (GET /api/devices of the KStack Local Agent),
// chosen as K-Stack's own New Project does: vendor, family, part, then the package.

export interface DevicePick { vendor: string; family: string; part: string; pkg: string }
export const OTHER_PACKAGE = "__other__";
const uniq = (list: string[]) => [...new Set(list)];

/** The pick for a part, with its vendor and family, and its package when there is no choice. */
export function pickPart(devices: AgentDevice[], part: string, wantPackage = ""): DevicePick {
  const d = devices.find((x) => x.part === part);
  if (!d) return { vendor: "", family: "", part: "", pkg: "" };
  const hit = d.packages.find((x) => x.toLowerCase() === wantPackage.toLowerCase());
  return { vendor: d.vendor, family: d.family, part: d.part, pkg: hit ?? (d.packages.length === 1 ? d.packages[0] : "") };
}

export function KStackDevicePicker({ devices, value, onChange, allowOther = false }: {
  devices: AgentDevice[];
  value: DevicePick;
  onChange: (v: DevicePick) => void;
  /** Offer "Other (not in this list)" as a package. */
  allowOther?: boolean;
}) {
  const vendors = uniq(devices.map((d) => d.vendor));
  const families = uniq(devices.filter((d) => d.vendor === value.vendor).map((d) => d.family));
  const parts = devices.filter((d) => d.vendor === value.vendor && d.family === value.family);
  const packages = parts.find((d) => d.part === value.part)?.packages ?? [];
  const one = <T,>(list: T[]) => (list.length === 1 ? list[0] : undefined);
  const setVendor = (vendor: string) => {
    const family = one(uniq(devices.filter((d) => d.vendor === vendor).map((d) => d.family))) ?? "";
    const part = family ? one(devices.filter((d) => d.vendor === vendor && d.family === family))?.part ?? "" : "";
    onChange(part ? pickPart(devices, part) : { vendor, family, part: "", pkg: "" });
  };
  const setFamily = (family: string) => {
    const part = one(devices.filter((d) => d.vendor === value.vendor && d.family === family))?.part ?? "";
    onChange(part ? pickPart(devices, part) : { vendor: value.vendor, family, part: "", pkg: "" });
  };
  return (
    <div className="ksdev" role="group" aria-label="Device from K-Stack">
      <label className="wiz__f">
        <span>Vendor</span>
        <select className="wiz__input" aria-label="Device vendor" value={value.vendor} onChange={(e) => setVendor(e.target.value)}>
          <option value="">Choose the vendor</option>
          {vendors.map((v) => <option key={v} value={v}>{v}</option>)}
        </select>
      </label>
      <label className="wiz__f">
        <span>Family</span>
        <select className="wiz__input" aria-label="Device family" value={value.family} disabled={!value.vendor} onChange={(e) => setFamily(e.target.value)}>
          <option value="">Choose the family</option>
          {families.map((f) => <option key={f} value={f}>{f}</option>)}
        </select>
      </label>
      <label className="wiz__f">
        <span>Part</span>
        <select className="wiz__input" aria-label="Device part" value={value.part} disabled={!value.family}
          onChange={(e) => onChange(e.target.value ? pickPart(devices, e.target.value) : { ...value, part: "", pkg: "" })}>
          <option value="">Choose the part</option>
          {parts.map((d) => <option key={d.part} value={d.part}>{d.part}</option>)}
        </select>
      </label>
      <label className="wiz__f">
        <span>Package</span>
        <select className="wiz__input" aria-label="Device package" value={value.pkg} disabled={!value.part && !allowOther} onChange={(e) => onChange({ ...value, pkg: e.target.value })}>
          <option value="">Choose the package</option>
          {packages.map((x) => <option key={x} value={x}>{x}</option>)}
          {allowOther && <option value={OTHER_PACKAGE}>Other (not in this list)…</option>}
        </select>
      </label>
    </div>
  );
}
