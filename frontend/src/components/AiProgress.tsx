import { useEffect, useRef, useState } from "react";

// Progress indicator shown whenever the AI is working. A single GPT call doesn't
// stream a real percentage, so this fills a bar toward ~95% over the expected
// duration (asymptotically, so it never "finishes" early) and shows elapsed
// seconds, so the user can see it's running and roughly how long to wait. The
// component unmounts when the call returns, which visually completes it.
// Styles are inline so it renders correctly regardless of the stylesheet.
export function AiProgress({
  label,
  expectedMs = 30000,
}: {
  label: string;
  expectedMs?: number;
}) {
  const [pct, setPct] = useState(4);
  const [elapsed, setElapsed] = useState(0);
  const start = useRef(Date.now());

  useEffect(() => {
    start.current = Date.now();
    const id = setInterval(() => {
      const e = Date.now() - start.current;
      setElapsed(e);
      const p = 95 * (1 - Math.exp(-e / expectedMs)); // asymptotic → 95%, never premature
      setPct(Math.max(4, Math.min(95, p)));
    }, 200);
    return () => clearInterval(id);
  }, [expectedMs]);

  const secs = Math.round(elapsed / 1000);
  const expSecs = Math.round(expectedMs / 1000);

  return (
    <div
      role="progressbar"
      aria-valuenow={Math.round(pct)}
      aria-valuemin={0}
      aria-valuemax={100}
      style={{ margin: "4px 0" }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 12,
          marginBottom: 6,
        }}
      >
        <span style={{ fontSize: 13, fontWeight: 500 }}>
          <span aria-hidden style={{ color: "#4f8cff" }}>✦</span> {label}
        </span>
        <span style={{ fontSize: 12, opacity: 0.7, fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" }}>
          {Math.round(pct)}% · {secs}s{secs > expSecs ? "" : ` / ~${expSecs}s`}
        </span>
      </div>
      <div
        style={{
          height: 8,
          borderRadius: 999,
          background: "rgba(127,127,127,.20)",
          overflow: "hidden",
        }}
      >
        <div
          style={{
            height: "100%",
            width: `${pct}%`,
            borderRadius: 999,
            background: "linear-gradient(90deg, #4f8cff, #7aa2ff)",
            boxShadow: "0 0 8px rgba(79,140,255,.5)",
            transition: "width .25s ease",
          }}
        />
      </div>
      <div style={{ marginTop: 5, fontSize: 11, opacity: 0.6 }}>
        Working with the AI… this usually takes ~{expSecs}s{secs > expSecs + 5 ? " — almost there" : ""}.
      </div>
    </div>
  );
}
