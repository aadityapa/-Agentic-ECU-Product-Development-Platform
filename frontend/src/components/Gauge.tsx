// Instrument-cluster gauge — a 270° speedometer-style arc used for AI confidence
// and test coverage. Renders the percentage as a single text node so it stays
// queryable (e.g. "82%").

export function Gauge({
  value,
  size = 104,
  label,
  tone = "ok",
}: {
  value: number;
  size?: number;
  label?: string;
  tone?: "ok" | "low";
}) {
  const v = Math.max(0, Math.min(100, value));
  const R = 42;
  const C = 2 * Math.PI * R;
  const ARC = C * 0.75; // 270° sweep
  const dash = `${((ARC * v) / 100).toFixed(2)} ${C.toFixed(2)}`;
  const gid = `gg-${tone}-${Math.round(v)}`;
  const stroke = tone === "low" ? "#ffb547" : `url(#${gid})`;

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 100 100"
      role="img"
      aria-label={`${Math.round(v)} percent${label ? " " + label : ""}`}
    >
      <defs>
        <linearGradient id={gid} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#4f8cff" />
          <stop offset="60%" stopColor="#22d3ee" />
          <stop offset="100%" stopColor="#7c6cff" />
        </linearGradient>
      </defs>
      {/* track */}
      <circle
        cx="50" cy="50" r={R} fill="none" stroke="#1b2733" strokeWidth="9"
        strokeLinecap="round"
        strokeDasharray={`${ARC.toFixed(2)} ${C.toFixed(2)}`}
        transform="rotate(135 50 50)"
      />
      {/* value arc */}
      <circle
        cx="50" cy="50" r={R} fill="none" stroke={stroke} strokeWidth="9"
        strokeLinecap="round" strokeDasharray={dash}
        transform="rotate(135 50 50)"
        style={{ filter: "drop-shadow(0 0 4px rgba(79,140,255,.55))" }}
      />
      <text x="50" y="50" textAnchor="middle" fontSize="20" fontWeight="600" fill="#eaf1f8">
        {Math.round(v)}%
      </text>
      {label && (
        <text x="50" y="66" textAnchor="middle" fontSize="8.5" fill="#93a3b4"
          style={{ letterSpacing: "1.2px" }}>
          {label.toUpperCase()}
        </text>
      )}
    </svg>
  );
}
