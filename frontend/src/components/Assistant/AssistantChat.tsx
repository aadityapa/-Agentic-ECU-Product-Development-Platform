import { useCallback, useEffect, useRef, useState } from "react";
import { chatClient, type ChatMessage, type KnowledgeStatus, type ProjectFile } from "../../api/chatClient";

function ChatIcon() {
  return (
    <svg className="asst__icon" viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none"
      stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M4 5.5A2.5 2.5 0 0 1 6.5 3h11A2.5 2.5 0 0 1 20 5.5v8a2.5 2.5 0 0 1-2.5 2.5H11l-4.6 3.9a.5.5 0 0 1-.9-.4V16A2.5 2.5 0 0 1 4 13.5z" />
      <path d="M8.5 8h7M8.5 11.5h4.5" />
    </svg>
  );
}

/** The project's AI_ASSISTANT.md: read it, edit it, save it. */
function FilePanel({ projectId, version, onClose }: { projectId: string; version: number; onClose: () => void }) {
  const [file, setFile] = useState<ProjectFile | null>(null);
  const [text, setText] = useState("");
  const [msg, setMsg] = useState("");
  useEffect(() => {
    let alive = true;
    chatClient.projectFile(projectId)
      .then((f) => { if (alive) { setFile(f); setText(f.content); } })
      .catch((e) => { if (alive) setMsg(e instanceof Error ? e.message : "The file could not be opened."); });
    return () => { alive = false; };
  }, [projectId, version]);
  const save = async () => {
    try {
      const f = await chatClient.saveProjectFile(projectId, text);
      setFile(f); setText(f.content); setMsg("Saved.");
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "The file could not be saved.");
    }
  };
  return (
    <div className="asst__file">
      <div className="asst__filehead">
        <div>
          <div className="asst__filetitle">Project file</div>
          <div className="asst__spath" title={file?.path}>{file?.path ?? "Opening"}</div>
        </div>
        <button type="button" className="btn btn--sm" onClick={onClose}>Back to the chat</button>
      </div>
      <p className="asst__filehint">
        The assistant reads this file with every question and follows the instructions in it. Ask it to remember or change
        something, or edit the text here.
      </p>
      <textarea className="asst__input asst__filetext" aria-label="Project file" value={text} spellCheck={false}
        onChange={(e) => { setText(e.target.value); setMsg(""); }} />
      <div className="asst__filefoot">
        <span role="status">{msg}</span>
        <button type="button" className="btn btn--primary" disabled={!file || text === file.content} onClick={() => void save()}>Save</button>
      </div>
    </div>
  );
}

const STARTERS = [
  "How do I send a CAN frame with FlexCAN on the S32K144?",
  "Which start-up file and linker script does my S32DS project use?",
  "How do I flash and debug the board from S32 Design Studio?",
  "What does my project's pin mapping say about the CAN pins?",
  "Remember that CAN0 runs at 500 kbit/s.",
];

function knowledgeLine(st: KnowledgeStatus | null): string {
  if (!st) return "";
  const n = (v: number) => v.toLocaleString("en-US");
  if (st.running) return `Reading S32 Design Studio: ${n(st.progressFiles)} files so far. You can ask already.`;
  const own = st.appChunks ? ` Also the Karnex boards, pin tables, ECU catalogue, K-Stack notes and this project's files.` : "";
  if (st.ready) {
    return `Knows S32 Design Studio on this PC: ${n(st.chunks)} passages from ${n(st.files)} files` +
      (st.complete ? "." : " (stopped early, press Read again).") + own;
  }
  if (st.ideFound) return "S32 Design Studio is found but not read yet.";
  return "S32 Design Studio has not been found on this PC, so answers come from the model alone.";
}

/** Text with ``` fenced code shown as code blocks. */
function Body({ text }: { text: string }) {
  const parts = text.split(/```[a-zA-Z0-9]*\n?/);
  return (
    <>
      {parts.map((part, i) =>
        i % 2 === 1 ? (
          <pre key={i} className="asst__code"><code>{part.replace(/\n$/, "")}</code></pre>
        ) : part.trim() ? (
          <p key={i} className="asst__text">{part.trim()}</p>
        ) : null,
      )}
    </>
  );
}

function Sources({ msg }: { msg: ChatMessage }) {
  if (!msg.sources.length) return null;
  const cited = msg.sources.filter((s) => s.cited);
  const shown = cited.length ? cited : msg.sources.slice(0, 3);
  const rest = msg.sources.length - shown.length;
  return (
    <div className="asst__sources">
      <div className="asst__sourcehead">{cited.length ? "Answered from" : "Passages read"}</div>
      {shown.map((s) => (
        <div key={s.n} className="asst__source" title={s.path}>
          <span className="asst__n">{s.n}</span>
          <span className="asst__sname">{s.title}</span>
          <span className="asst__spath">{s.path}</span>
        </div>
      ))}
      {rest > 0 && <div className="asst__more">and {rest} more passage{rest === 1 ? "" : "s"} read</div>}
    </div>
  );
}

export function AssistantChat({ projectId, projectName, area }: {
  projectId?: string | null; projectName?: string | null;
  /** the open project area: in a Hardware / Software Design or V&V area the answer uses that stage's baseline */
  area?: string | null;
}) {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<ChatMessage[]>([]);
  const [status, setStatus] = useState<KnowledgeStatus | null>(null);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [showFile, setShowFile] = useState(false);
  const [fileVersion, setFileVersion] = useState(0);
  const endRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (!open) return;
    let alive = true;
    const load = () => chatClient.status().then((s) => { if (alive) setStatus(s); }).catch(() => undefined);
    void load();
    chatClient.history(projectId).then((h) => { if (alive) setItems(h); }).catch(() => undefined);
    const t = window.setInterval(load, 5000);
    inputRef.current?.focus();
    return () => { alive = false; window.clearInterval(t); };
  }, [open, projectId]);

  useEffect(() => {
    endRef.current?.scrollIntoView?.({ block: "end" });
  }, [items, busy]);

  useEffect(() => { setShowFile(false); }, [projectId]);

  const send = useCallback(async (text: string) => {
    const question = text.trim();
    if (!question || busy) return;
    setError("");
    setDraft("");
    setBusy(true);
    setItems((cur) => [...cur, { role: "user", text: question, at: "", sources: [] }]);
    try {
      const r = await chatClient.ask(projectId, question, area);
      setItems((cur) => [...cur, r.message]);
      if (r.fileUpdated) setFileVersion((n) => n + 1);
    } catch (e) {
      setError(e instanceof Error ? e.message : "The question could not be sent.");
      setItems((cur) => cur.slice(0, -1));
      setDraft(question);
    } finally {
      setBusy(false);
    }
  }, [busy, projectId, area]);

  const clear = async () => {
    try {
      await chatClient.clear(projectId);
      setItems([]);
    } catch (e) {
      setError(e instanceof Error ? e.message : "The conversation could not be cleared.");
    }
  };

  const reread = async () => {
    try { setStatus(await chatClient.rebuild()); } catch (e) {
      setError(e instanceof Error ? e.message : "S32 Design Studio could not be read.");
    }
  };

  if (!open) {
    return (
      <button type="button" className="asst__open" onClick={() => setOpen(true)} aria-label="Ask the assistant">
        <ChatIcon />
        <span>Ask the assistant</span>
      </button>
    );
  }

  const noKey = status && status.aiProvider !== "openai";
  return (
    <aside className="asst" aria-label="Assistant">
      <header className="asst__head">
        <div>
          <div className="asst__title">Assistant</div>
          <div className="asst__scope">
            {projectName ? `Project: ${projectName}` : "No project open"}
            {status?.aiModel && !noKey ? `, model ${status.aiModel}` : ""}
            {status?.aiEffort && !noKey ? `, reasoning ${status.aiEffort}` : ""}
          </div>
        </div>
        <div className="asst__headbtns">
          {projectId && !showFile && (
            <button type="button" className="btn btn--sm" onClick={() => setShowFile(true)}>Project file</button>
          )}
          {items.length > 0 && !showFile && (
            <button type="button" className="btn btn--sm" onClick={() => void clear()}>Clear conversation</button>
          )}
          <button type="button" className="btn btn--sm" onClick={() => setOpen(false)} aria-label="Close assistant">Close</button>
        </div>
      </header>

      {showFile && projectId ? (
        <FilePanel projectId={projectId} version={fileVersion} onClose={() => setShowFile(false)} />
      ) : (
      <>
      <div className="asst__know">
        <span>{knowledgeLine(status)}</span>
        {status && status.ideFound && !status.running && (
          <button type="button" className="asst__link" onClick={() => void reread()}>Read again</button>
        )}
      </div>
      {noKey && (
        <div className="asst__warn">
          No OpenAI key is set in backend/.env, so the assistant can only show the closest text it has read.
        </div>
      )}

      <div className="asst__list">
        {items.length === 0 && !busy && (
          <div className="asst__empty">
            <p>Ask about S32 Design Studio, the S32K SDK, K-Stack or this project. Answers use what was read from this PC and the open project.</p>
            {STARTERS.map((s) => (
              <button key={s} type="button" className="asst__starter" onClick={() => void send(s)}>{s}</button>
            ))}
          </div>
        )}
        {items.map((m, i) => (
          <div key={i} className={`asst__msg asst__msg--${m.role}`}>
            <Body text={m.text} />
            {m.role === "assistant" && m.fileUpdated && (
              <button type="button" className="asst__fileupd" onClick={() => setShowFile(true)}>Project file updated. Open it</button>
            )}
            {m.role === "assistant" && <Sources msg={m} />}
            {m.role === "assistant" && m.provider === "openai" && m.model && (
              <div className="asst__by">Written by {m.model}{m.effort ? ` with ${m.effort} reasoning` : ""}</div>
            )}
          </div>
        ))}
        {busy && <div className="asst__msg asst__msg--assistant asst__msg--wait">Thinking it through. Deep reasoning can take a minute or two.</div>}
        <div ref={endRef} />
      </div>

      {error && <div className="asst__error" role="alert">{error}</div>}
      <form className="asst__form" onSubmit={(e) => { e.preventDefault(); void send(draft); }}>
        <textarea
          ref={inputRef}
          className="asst__input"
          rows={2}
          value={draft}
          placeholder="Type a question. Enter sends, Shift+Enter adds a line."
          aria-label="Question"
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void send(draft); }
          }}
        />
        <button type="submit" className="btn btn--primary" disabled={busy || !draft.trim()}>Send</button>
      </form>
      </>
      )}
    </aside>
  );
}
