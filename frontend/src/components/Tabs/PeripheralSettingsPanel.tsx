import { useEffect, useMemo, useState } from "react";
import type { Project } from "../../types/project";
import {
  workspaceClient,
  type PeripheralSettings,
  type SettingField,
  type SettingGroup,
  type SettingItem,
  type SettingValue,
} from "../../api/workspaceClient";

/** Tier-1 driver settings (ADC resolution, PWM frequency, debounce …) for the
 *  signals of this project, written into the K-Stack Config files. */
export function PeripheralSettingsPanel({ project }: { project: Project }) {
  const [data, setData] = useState<PeripheralSettings | null>(null);
  const [tab, setTab] = useState("");
  const [edits, setEdits] = useState<Record<string, number | string>>({});
  const [links, setLinks] = useState<Record<string, Record<string, string>>>({});
  const [busy, setBusy] = useState(false);
  const [notes, setNotes] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    workspaceClient.peripheralSettings(project.id)
      .then((d) => { if (alive) { setData(d); setTab((t) => t || d.groups[0]?.id || ""); } })
      .catch(() => { if (alive) setData(null); });   // older backend or no selection: no card
    return () => { alive = false; };
  }, [project]);

  const group = data?.groups.find((g) => g.id === tab) ?? data?.groups[0];
  const changes = Object.keys(edits).length + Object.values(links).reduce((n, m) => n + Object.keys(m).length, 0);
  const invalid = useMemo(() => Object.entries(edits).some(([k, v]) => {
    const f = fieldOf(data, k);
    return f ? !!problem(f, v) : false;
  }), [edits, data]);

  if (!data || !data.groups.length) return null;

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await workspaceClient.savePeripheralSettings(project.id, edits, links);
      setData(res.view);
      setEdits({});
      setLinks({});
      setNotes(res.notes);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="hw pset" data-testid="peripheral-settings">
      <div className="hw__head">
        <div>
          <h3 className="hw__title">Peripheral settings</h3>
          <p className="hw__sub">
            The values you set for each driver. Everything else stays as K-Stack writes it.
            {data.mcu && <> Board MCU <strong>{data.mcu}</strong>.</>}
          </p>
        </div>
        <div className="pset__actions">
          {changes > 0 && <span className="pset__count">{changes} {changes === 1 ? "change" : "changes"}</span>}
          <button className="btn btn--primary" disabled={busy || changes === 0 || invalid} onClick={() => void save()}>
            {busy ? "Writing…" : "Write to K-Stack"}
          </button>
        </div>
      </div>

      <div className="pset__tabs" role="tablist" aria-label="Peripheral">
        {data.groups.map((g) => (
          <button key={g.id} role="tab" aria-selected={g.id === group?.id}
                  className={`pset__tab${g.id === group?.id ? " is-on" : ""}`} onClick={() => setTab(g.id)}>
            {g.title}<span className="pset__n">{g.items.length}</span>
          </button>
        ))}
      </div>

      {group && (
        <GroupTable group={group} edits={edits} links={links}
                    onEdit={(k, v) => setEdits((e) => ({ ...e, [k]: v }))}
                    onLink={(item, mod, short) => setLinks((l) => ({ ...l, [item]: { ...(l[item] ?? {}), [mod]: short } }))} />
      )}

      <div className="pset__foot">
        <span className="pset__legend"><i className="pset__dot is-yours" /> your value</span>
        <span className="pset__legend"><i className="pset__dot is-kstack" /> from the K-Stack file</span>
        <span className="pset__legend"><i className="pset__dot is-default" /> default, not written yet</span>
        {group?.fields.some((f) => f.unconfirmed) && (
          <span className="pset__legend"><span className="pset__unc">unconfirmed</span> AUTOSAR standard name, not yet seen in a K-Stack file — check it in K-Stack</span>
        )}
      </div>
      {error && <p className="an__error" role="alert">{error}</p>}
      {[...data.notes, ...notes].length > 0 && (
        <ul className="pset__notes">{[...data.notes, ...notes].map((n) => <li key={n}>{n}</li>)}</ul>
      )}
    </section>
  );
}

function GroupTable({ group, edits, links, onEdit, onLink }: {
  group: SettingGroup;
  edits: Record<string, number | string>;
  links: Record<string, Record<string, string>>;
  onEdit: (key: string, v: number | string) => void;
  onLink: (itemKey: string, module: string, short: string) => void;
}) {
  // modules this project does not have yet: say it once instead of on every cell
  const missing = [...new Set(group.items.flatMap((it) => Object.values(it.values)
    .filter((v) => v.status === "noModule").map((v) => v.module)))];
  return (
    <div className="pset__body">
      {group.help && <p className="pset__help">{group.help}</p>}
      {missing.length > 0 && (
        <p className="pset__missing">
          The K-Stack project has no {missing.join(" or ")} module yet. Your values are kept and written
          as soon as the module is added in K-Stack and the project is updated.
        </p>
      )}
      <div className="wsp__tablewrap">
        <table className="wsp__table pset__table">
          <thead>
            <tr>
              <th>{group.scope === "signal" ? "Signal" : group.scope === "adcUnit" ? "ADC unit" : group.scope === "spiDevice" ? "Device" : ""}</th>
              {group.fields.map((f) => (
                <th key={f.id} title={f.help}>
                  {f.label}{f.unit && <span className="pset__unit"> {f.unit}</span>}
                  {f.unconfirmed && <span className="pset__unc" title="AUTOSAR standard parameter name; not yet confirmed in K-Stack">unconfirmed</span>}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {group.items.map((it) => (
              <Row key={it.key} item={it} fields={group.fields} perSignal={group.scope === "signal"} edits={edits} links={links[it.key] ?? {}}
                   onEdit={onEdit} onLink={(m, s) => onLink(it.key, m, s)} />
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function Row({ item, fields, perSignal, edits, links, onEdit, onLink }: {
  item: SettingItem;
  perSignal: boolean;
  fields: SettingField[];
  edits: Record<string, number | string>;
  links: Record<string, string>;
  onEdit: (key: string, v: number | string) => void;
  onLink: (module: string, short: string) => void;
}) {
  // which K-Stack container each signal's values go into; the engineer can change it
  const pick = perSignal ? item.links.filter((l) => l.options.length > 0 || !l.chosen) : [];
  return (
    <tr>
      <td className="pset__item">
        <div className="pset__label">{item.label}</div>
        {item.detail && <div className="pset__detail">pin {item.detail}</div>}
        {pick.map((l) => (
          <label key={l.module} className="pset__link">
            <span>{l.module}</span>
            <select aria-label={`${item.label} ${l.module} channel`} value={links[l.module] ?? l.linked ?? ""}
                    onChange={(e) => onLink(l.module, e.target.value)}>
              <option value="">{l.chosen && !l.linked ? `${l.chosen}${l.create ? " (new)" : ""}` : "choose the K-Stack channel"}</option>
              {l.options.map((o) => <option key={o} value={o}>{o}</option>)}
            </select>
          </label>
        ))}
      </td>
      {fields.map((f) => {
        const v = item.values[f.id];
        const key = `${item.key}/${f.id}`;
        return <td key={f.id}><Cell field={f} value={v} edited={edits[key]} onChange={(x) => onEdit(key, x)} label={`${item.label} ${f.label}`} /></td>;
      })}
    </tr>
  );
}

const BLOCKED: Record<string, string> = {
  noModule: "The project has no such K-Stack module yet; the value is kept until it has.",
  noContainer: "No K-Stack channel is linked to this signal — choose one on the left.",
  noParam: "The K-Stack file has no such parameter. If K-Stack renamed it, add the new name to peripheral_profile.json.",
};

function Cell({ field, value, edited, onChange, label }: {
  field: SettingField;
  value?: SettingValue;
  edited?: number | string;
  onChange: (v: number | string) => void;
  label: string;
}) {
  if (!value) return <span className="pset__na">—</span>;
  const shown = edited ?? value.value;
  const src = edited !== undefined ? "yours" : value.source;
  const blocked = BLOCKED[value.status];
  const err = edited !== undefined ? problem(field, edited) : "";
  const title = [blocked, err, `${value.module} · ${value.param}`, value.status === "add" ? "Added to the K-Stack file when written." : ""]
    .filter(Boolean).join("\n");
  return (
    <div className={`pset__cell${blocked ? " is-blocked" : ""}${err ? " is-bad" : ""}`} title={title}>
      <i className={`pset__dot is-${src}`} aria-hidden />
      {field.type === "choice" ? (
        <select aria-label={label} value={String(shown)} onChange={(e) => onChange(e.target.value)}>
          {(field.choices ?? []).map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
        </select>
      ) : field.type === "text" ? (
        <input aria-label={label} type="text" value={String(shown ?? "")} placeholder={field.placeholder}
               onChange={(e) => onChange(e.target.value)} />
      ) : (
        <input aria-label={label} type="number" value={String(shown ?? "")} min={field.min} max={field.max} step={field.step ?? "any"}
               onChange={(e) => onChange(e.target.value === "" ? "" : Number(e.target.value))} />
      )}
      {blocked && <span className="pset__warn">!</span>}
    </div>
  );
}

export function problem(f: SettingField, v: number | string): string {
  if (f.type !== "number") return "";
  if (v === "" || Number.isNaN(Number(v))) return `${f.label}: enter a number.`;
  const n = Number(v);
  if ((f.min !== undefined && n < f.min) || (f.max !== undefined && n > f.max)) {
    return `${f.label}: ${f.min}…${f.max}${f.unit ? ` ${f.unit}` : ""}.`;
  }
  return "";
}

function fieldOf(data: PeripheralSettings | null, key: string): SettingField | undefined {
  const [g, , f] = key.split("/");
  return data?.groups.find((x) => x.id === g)?.fields.find((x) => x.id === f);
}
