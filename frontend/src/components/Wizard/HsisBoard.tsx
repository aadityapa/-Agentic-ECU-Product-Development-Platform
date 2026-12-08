import { useRef, useState } from "react";
import { ecuSelectClient, type HsisImport } from "../../api/ecuSelectClient";

// Add a new hardware board: its HSIS document (read into the board: connectors, pins, MCU pins) and its
// schematic (kept with the board; not read yet). The HSIS is read first and shown; only "Add this board"
// stores it, after which it is offered for every project (KARNEX, 2026-12-08).

const LABEL: Record<string, string> = {
  di: "digital inputs", ai: "analog inputs", wss: "wheel-speed inputs", hsOut: "high-side outputs",
  lsOut: "low-side outputs", hbridge: "H-bridge outputs", pwmOut: "PWM outputs", can: "CAN", lin: "LIN",
  ethernet: "Ethernet", flexray: "FlexRay", kline: "K-Line",
};

const SCHEMATIC = ".pdf,.net,.asc,.xml,.edif,.edn,.sch,.kicad_sch,.schdoc,.dsn,.zip";

export function HsisBoard({ onAdded, open: openFirst = false }: { onAdded: (variantId: string) => void | Promise<void>; open?: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  const schInput = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(openFirst);
  const [file, setFile] = useState<File | null>(null);
  const [schematic, setSchematic] = useState<File | null>(null);
  const [found, setFound] = useState<HsisImport | null>(null);
  const [name, setName] = useState("");
  const [mcu, setMcu] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const read = async (f: File | null) => {
    if (input.current) input.current.value = "";
    if (!f) return;
    setFile(f); setFound(null); setError(""); setBusy(true);
    try {
      const r = await ecuSelectClient.importHsis(f, { save: false });
      setFound(r);
      setName(r.variant.name);
      setMcu(r.variant.mcuAssumed ? "" : r.variant.mcu);
    } catch (e) {
      setError(e instanceof Error ? e.message : "The document could not be read.");
      setFile(null);
    } finally {
      setBusy(false);
    }
  };

  const add = async () => {
    if (!file) return;
    setBusy(true); setError("");
    try {
      const r = await ecuSelectClient.importHsis(file, { save: true, name: name.trim(), mcu: mcu.trim(), schematic });
      setFound(null); setFile(null); setSchematic(null); setOpen(false);
      await onAdded(r.variant.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : "The board could not be added.");
    } finally {
      setBusy(false);
    }
  };

  const res = found ? Object.entries(found.variant.resources).filter(([, n]) => n > 0) : [];
  const pickSchematic = (f: File | null) => { if (schInput.current) schInput.current.value = ""; if (f) setSchematic(f); };
  const schematicRow = (
    <div className="hsis__file">
      <span className="hsis__filelabel">Schematic <small>(optional: PDF, or a KiCad / Altium / OrCAD netlist)</small></span>
      {schematic ? (
        <span className="hsis__picked">
          {schematic.name}{" "}
          <button type="button" className="wiz__linkbtn" onClick={() => setSchematic(null)} aria-label={`Remove ${schematic.name}`}>Remove</button>
        </span>
      ) : (
        <button type="button" className="btn btn--sm" disabled={busy} onClick={() => schInput.current?.click()}>Choose the schematic</button>
      )}
    </div>
  );
  return (
    <div className="hsis">
      <input ref={input} type="file" accept=".docx,.xlsx,.xlsm" hidden aria-label="HSIS document"
        onChange={(e) => void read(e.target.files?.[0] ?? null)} />
      <input ref={schInput} type="file" accept={SCHEMATIC} hidden aria-label="Schematic"
        onChange={(e) => pickSchematic(e.target.files?.[0] ?? null)} />
      {!found && !open && (
        <p className="wiz__hint hsis__ask">
          Is your board not in the list?{" "}
          <button type="button" className="wiz__linkbtn" onClick={() => setOpen(true)}>Add a new hardware board</button>
        </p>
      )}
      {!found && open && (
        <section className="hsis__found" aria-label="Add a new hardware board">
          <p className="hsis__head">Add a new hardware board</p>
          <p className="wiz__hint">
            The HSIS document gives the board's connectors, pins and MCU pins; the board is read from it. The schematic is kept
            with the board for the hardware analysis (reading it comes in a later step).
          </p>
          <div className="hsis__file">
            <span className="hsis__filelabel">HSIS document <small>(Word or Excel)</small></span>
            <button type="button" className="btn btn--sm btn--primary" disabled={busy} onClick={() => input.current?.click()}>
              {busy ? "Reading the document" : "Choose the HSIS document"}
            </button>
          </div>
          {schematicRow}
          <div className="hsis__actions">
            <button type="button" className="btn btn--sm" disabled={busy} onClick={() => { setOpen(false); setSchematic(null); }}>Cancel</button>
          </div>
        </section>
      )}
      {error && <p className="wiz__error" role="alert">{error}</p>}
      {found && (
        <div className="hsis__found" role="group" aria-label="Board read from the HSIS document">
          <p className="hsis__head">Read from {file?.name}</p>
          <div className="hsis__fields">
            <label>
              <span>Board name</span>
              <input className="wiz__input" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
            </label>
            <label>
              <span>Microcontroller{found.variant.mcuAssumed ? " (not named in the document)" : ""}</span>
              <input className="wiz__input" value={mcu} maxLength={60} placeholder="For example S32K144" onChange={(e) => setMcu(e.target.value)} />
            </label>
          </div>
          <dl className="hsis__facts">
            <div><dt>Connectors</dt><dd>{found.variant.connectors.map((c) => c.id).join(", ")} ({found.pins} pins)</dd></div>
            <div><dt>Found on the connectors</dt><dd>{res.map(([k, n]) => `${n} ${LABEL[k] ?? k}`).join(", ")}</dd></div>
            <div><dt>MCU pin table</dt><dd>{found.mcuPins ? `${found.mcuPins} pins, used for the K-Stack pin mapping` : "Not found in the document"}</dd></div>
            {found.variant.supply && <div><dt>Supply</dt><dd>{found.variant.supply}</dd></div>}
          </dl>
          {schematicRow}
          {found.unknown.length > 0 && (
            <p className="wiz__hint">
              {found.unknown.length} signal{found.unknown.length === 1 ? "" : "s"} could not be classified and stay as "other":{" "}
              {found.unknown.slice(0, 6).join(", ")}{found.unknown.length > 6 ? " ..." : ""}.
            </p>
          )}
          <p className="wiz__hint">
            {found.replaces ? "A board with this name was added before; it will be replaced. " : ""}
            The pin kinds come from the signal names. Check them on the pin step.
          </p>
          <div className="hsis__actions">
            <button type="button" className="btn btn--primary" disabled={busy || !name.trim()} onClick={() => void add()}>
              {busy ? "Adding" : "Add this board"}
            </button>
            <button type="button" className="btn" disabled={busy} onClick={() => { setFound(null); setFile(null); setSchematic(null); }}>Discard</button>
          </div>
        </div>
      )}
    </div>
  );
}
