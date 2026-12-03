import { useRef } from "react";

// Description files for K-Stack: DBC per CAN bus, LDF per LIN bus, and CDD
// for diagnostics. They are copied into the project's user-data folder and
// loaded into the K-Stack project.

export interface DbcChoice { file: File; channel: string }

const kb = (n: number) => (n < 1024 ? `${n} B` : `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB`);

/** First channel (CAN1, LIN2 …) no other file uses. */
export function freeChannel(taken: string[], count: number, prefix = "CAN"): string {
  // channels are numbered from 0: CAN0, CAN1 …
  for (let i = 0; i < Math.max(count, taken.length + 1); i += 1)
    if (!taken.includes(`${prefix}${i}`)) return `${prefix}${i}`;
  return `${prefix}${taken.length}`;
}

export function DbcPicker({ files, onFiles, canNames, ext = "dbc", bus = "CAN", shared = false }: {
  files: DbcChoice[];
  onFiles: (f: DbcChoice[]) => void;
  /** Names of the buses from the step, in channel order. */
  canNames: string[];
  /** File type: dbc (CAN), ldf (LIN) or cdd (diagnostics). */
  ext?: "dbc" | "ldf" | "cdd" | "any";
  /** Channel prefix. "" means the file belongs to no bus. */
  bus?: "CAN" | "LIN" | "";
  /** Several files may sit on the same bus, or on none (diagnostic files). */
  shared?: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  const count = Math.max(canNames.length, files.length, 1);
  const any = ext === "any";
  const noun = any ? "other" : ext.toUpperCase();
  // K-Stack's own .kdbc is taken wherever a .dbc is, and .kdd wherever a .cdd is
  const exts = ext === "dbc" ? [".dbc", ".kdbc"] : ext === "cdd" ? [".cdd", ".kdd"] : [`.${ext}`];
  const shown = ext === "dbc" ? "DBC or KDBC" : ext === "cdd" ? "CDD or KDD" : noun;

  const add = (list: FileList | null) => {
    if (!list) return;
    const next = [...files];
    for (const file of Array.from(list)) {
      if (!any && !exts.some((x) => file.name.toLowerCase().endsWith(x))) continue;
      const at = next.findIndex((f) => f.file.name === file.name);
      if (at >= 0) next[at] = { ...next[at], file };
      else if (shared) next.push({ file, channel: bus && canNames.length ? `${bus}0` : "" });
      else next.push({ file, channel: bus ? freeChannel(next.map((f) => f.channel), canNames.length, bus) : "" });
    }
    onFiles(next);
    if (input.current) input.current.value = "";
  };

  const setChannel = (i: number, channel: string) => {
    if (shared) { onFiles(files.map((f, j) => (j === i ? { ...f, channel } : f))); return; }
    const other = files.findIndex((f, j) => j !== i && f.channel === channel);
    onFiles(files.map((f, j) => (j === i ? { ...f, channel } : j === other ? { ...f, channel: files[i].channel } : f)));
  };

  return (
    <div className="dbc">
      {files.length > 0 && (
        <ul className="dbc__list" aria-label={any ? "Other files" : `${noun} files`}>
          {files.map((f, i) => (
            <li key={f.file.name} className={`dbc__row ${bus ? "" : "dbc__row--plain"}`}>
              <span className="dbc__name">{f.file.name}</span>
              <span className="wiz__hint">{kb(f.file.size)}</span>
              {bus && (
                <select
                  className="wiz__input dbc__ch"
                  aria-label={shared ? `${bus} bus for ${f.file.name}` : `${bus} channel for ${f.file.name}`}
                  value={shared && !canNames[Number(f.channel.replace(/\D/g, ""))] ? "" : f.channel}
                  onChange={(e) => setChannel(i, e.target.value)}
                >
                  {Array.from({ length: shared ? canNames.length : count }, (_, n) => `${bus}${n}`).map((c, n) => (
                    <option key={c} value={c}>{shared ? `For ${bus} ${n}` : c}{canNames[n] ? ` - ${canNames[n]}` : ""}</option>
                  ))}
                  {shared && <option value="">Not tied to a bus</option>}
                </select>
              )}
              <button type="button" className="wiz__fn-x" aria-label={`Remove ${f.file.name}`} onClick={() => onFiles(files.filter((_, j) => j !== i))}>×</button>
            </li>
          ))}
        </ul>
      )}
      <input
        ref={input}
        type="file"
        accept={any ? undefined : exts.join(",")}
        multiple
        hidden
        aria-label={`Add ${noun} files`}
        onChange={(e) => add(e.target.files)}
      />
      <button type="button" className="btn btn--sm" onClick={() => input.current?.click()}>
        {files.length ? `Add another ${shown} file` : `Add ${shown} files`}
      </button>
      {bus && !shared && files.length > canNames.length && canNames.length > 0 && (
        <p className="wiz__hint">There are more {noun} files than {bus} buses. Raise the {bus} count above, or remove a file.</p>
      )}
    </div>
  );
}


/** The description file of one bus: a DBC/KDBC for one CAN bus, or an LDF for
 *  one LIN bus. Sits inside that bus's own box, so each bus gets its own file. */
export function BusFile({ files, onFiles, channel, busLabel, ext }: {
  /** All files of this type; the one whose channel matches is shown here. */
  files: DbcChoice[];
  onFiles: (f: DbcChoice[]) => void;
  /** Channel this box stands for: CAN0, CAN1, LIN0 … */
  channel: string;
  /** How the bus is called on screen: "CAN 0", "LIN 1". */
  busLabel: string;
  ext: "dbc" | "ldf";
}) {
  const input = useRef<HTMLInputElement>(null);
  const exts = ext === "dbc" ? [".dbc", ".kdbc"] : [".ldf"];
  const noun = ext === "dbc" ? "DBC or KDBC" : "LDF";
  const mine = files.find((f) => f.channel === channel);

  const pick = (list: FileList | null) => {
    const file = Array.from(list ?? []).find((f) => exts.some((x) => f.name.toLowerCase().endsWith(x)));
    if (input.current) input.current.value = "";
    if (!file) return;
    // one file per bus; the same file cannot sit on two buses
    onFiles([...files.filter((f) => f.channel !== channel && f.file.name !== file.name), { file, channel }]);
  };

  return (
    <div className="busfile">
      <span className="busfile__label">{noun} file</span>
      {mine ? (
        <>
          <span className="dbc__name">{mine.file.name}</span>
          <span className="wiz__hint">{kb(mine.file.size)}</span>
        </>
      ) : (
        <span className="wiz__hint">None yet. You can also add it later.</span>
      )}
      <input
        ref={input}
        type="file"
        accept={exts.join(",")}
        hidden
        aria-label={`${noun} file for ${busLabel}`}
        onChange={(e) => pick(e.target.files)}
      />
      <button type="button" className="btn btn--sm" onClick={() => input.current?.click()}>
        {mine ? "Replace" : `Add ${noun} file`}
      </button>
      {mine && (
        <button type="button" className="wiz__fn-x" aria-label={`Remove ${mine.file.name}`} onClick={() => onFiles(files.filter((f) => f !== mine))}>×</button>
      )}
    </div>
  );
}
