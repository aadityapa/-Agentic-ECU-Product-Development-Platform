import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { workspaceClient, type FolderList } from "../../api/workspaceClient";

/** Folder chooser shown on the page itself: the folders of the computer the app
 *  runs on, read through the backend. No separate window that can hide. */
export function FolderPicker({ title, start, onPick, onClose }: {
  title: string;
  start: string;
  onPick: (path: string) => void;
  onClose: () => void;
}) {
  const [list, setList] = useState<FolderList | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [newName, setNewName] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);

  const go = async (path: string) => {
    setBusy(true);
    setError("");
    try {
      const l = await workspaceClient.folders(path);
      setList(l);
      setNewName(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    void (async () => {
      setBusy(true);
      try {
        // the folder already typed, else the home folder
        let l = await workspaceClient.folders(start);
        if (!l.path && !start && l.home) l = await workspaceClient.folders(l.home);
        setList(l);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setBusy(false);
      }
    })();
    box.current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const sep = list?.path.includes("\\") || /^[A-Za-z]:/.test(list?.path ?? "") ? "\\" : "/";
  const join = (name: string) => (list ? `${list.path.replace(/[\\/]+$/, "")}${sep}${name}` : name);
  const make = async () => {
    if (!list?.path || !newName?.trim()) return;
    setBusy(true);
    try {
      const l = await workspaceClient.newFolder(list.path, newName);
      setList(l);
      setNewName(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  // on the page body, so it covers the whole window whatever panel the button is in
  return createPortal(
    <div className="fpick__veil" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="fpick" role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} ref={box}
        onKeyDown={(e) => { if (e.key === "Escape") onClose(); }}>
        <div className="fpick__head">
          <strong>{title}</strong>
          <button type="button" className="fpick__x" aria-label="Close" onClick={onClose}>×</button>
        </div>

        <div className="fpick__bar">
          <button type="button" className="btn btn--sm" disabled={busy || !list || list.parent === null} onClick={() => void go(list?.parent ?? "")}>↑ Up</button>
          <span className="fpick__path" aria-label="Current folder">{list?.path || "This computer"}</span>
        </div>
        {list && list.drives.length > 1 && (
          <div className="fpick__drives" aria-label="Drives">
            {list.drives.map((d) => (
              <button key={d} type="button" className={`fpick__drive${list.path.toUpperCase().startsWith(d.toUpperCase()) ? " is-on" : ""}`}
                onClick={() => void go(d)}>{d.replace(/\\$/, "")}</button>
            ))}
            {list.home && <button type="button" className="fpick__drive" onClick={() => void go(list.home)}>Home</button>}
          </div>
        )}

        <ul className="fpick__list" aria-label="Folders" aria-busy={busy}>
          {list && !list.path && list.drives.map((d) => (
            <li key={d}><button type="button" onClick={() => void go(d)}><span aria-hidden>💽</span> {d}</button></li>
          ))}
          {list?.folders.map((f) => (
            <li key={f}><button type="button" onDoubleClick={() => onPick(join(f))} onClick={() => void go(join(f))}><span aria-hidden>📁</span> {f}</button></li>
          ))}
          {list && list.path && list.folders.length === 0 && !list.message && <li className="fpick__empty">No folders inside this one.</li>}
          {!list && !error && <li className="fpick__empty">Reading the folders…</li>}
        </ul>
        {(error || list?.message) && <p className="wiz__error" role="alert">{error || list?.message}</p>}

        <div className="fpick__foot">
          {newName === null ? (
            <button type="button" className="btn btn--sm" disabled={!list?.path} onClick={() => setNewName("")}>New folder</button>
          ) : (
            <span className="fpick__new">
              <input className="wiz__input" aria-label="New folder name" autoFocus value={newName} placeholder="Folder name"
                onChange={(e) => setNewName(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void make(); } }} />
              <button type="button" className="btn btn--sm" disabled={!newName.trim() || busy} onClick={() => void make()}>Create</button>
            </span>
          )}
          <span className="fpick__spacer" />
          <button type="button" className="btn btn--sm" onClick={onClose}>Cancel</button>
          <button type="button" className="btn btn--sm btn--primary" disabled={!list?.path} onClick={() => list?.path && onPick(list.path)}>
            Choose this folder
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
