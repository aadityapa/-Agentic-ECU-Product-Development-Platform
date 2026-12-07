// Minimal, consistent inline-SVG icon set (1.6 stroke, 24 grid). Decorative —
// always aria-hidden; the accessible label comes from adjacent text.

const P: Record<string, string> = {
  grid: "M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z",
  doc: "M6 3h8l4 4v14H6zM14 3v4h4",
  chat: "M4 5h16v10H8l-4 4z",
  sitemap: "M9 3h6v4H9zM4 17h6v4H4zM14 17h6v4h-6zM12 7v4M7 17v-2h10v2M12 11v4",
  chip: "M8 8h8v8H8zM9 2v3M15 2v3M9 19v3M15 19v3M2 9h3M2 15h3M19 9h3M19 15h3",
  layers: "M12 3l9 5-9 5-9-5zM3 13l9 5 9-5M3 17l9 5 9-5",
  cube: "M12 3l8 4.5v9L12 21l-8-4.5v-9zM12 12l8-4.5M12 12v9M12 12L4 7.5",
  stack: "M4 7h16M4 12h16M4 17h16",
  plug: "M9 2v6M15 2v6M7 8h10v3a5 5 0 0 1-10 0zM12 16v6",
  share: "M6 12a3 3 0 1 0 0-.01M18 6a3 3 0 1 0 0-.01M18 18a3 3 0 1 0 0-.01M8.7 10.7l6.6-3.4M8.7 13.3l6.6 3.4",
  pulse: "M3 12h4l2-6 4 12 2-6h6",
  shield: "M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z",
  lock: "M6 11h12v9H6zM9 11V8a3 3 0 0 1 6 0v3",
  file: "M6 3h8l4 4v14H6zM9 13h6M9 17h6",
  code: "M9 8l-4 4 4 4M15 8l4 4-4 4",
  hammer: "M14 6l4 4-8 8-4-4zM14 6l3-3 4 4-3 3",
  wave: "M3 12c2 0 2-4 4-4s2 8 4 8 2-8 4-8 2 4 4 4",
  check: "M4 12l5 5 11-11",
  bolt: "M13 2L4 14h7l-1 8 9-12h-7z",
  link: "M9 15l6-6M8 12l-2 2a3 3 0 0 0 4 4l2-2M16 12l2-2a3 3 0 0 0-4-4l-2 2",
  box: "M12 3l8 4.5v9L12 21l-8-4.5v-9zM4 7.5L12 12l8-4.5M12 12v9",
  gear: "M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM12 2v3M12 19v3M4.2 4.2l2.1 2.1M17.7 17.7l2.1 2.1M2 12h3M19 12h3M4.2 19.8l2.1-2.1M17.7 6.3l2.1-2.1",
};

export function Icon({ name, size = 17 }: { name: string; size?: number }) {
  const d = P[name] ?? P.grid;
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={d} />
    </svg>
  );
}
