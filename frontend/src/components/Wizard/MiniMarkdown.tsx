import type { ReactNode } from "react";

// A small Markdown view for the AI's report: headings, lists, tables, bold and code.
// Text is rendered as React text nodes, never as HTML.

function inline(s: string): ReactNode[] {
  return s.split(/(\*\*[^*]+\*\*|`[^`]+`)/g).filter(Boolean).map((p, i) =>
    p.startsWith("**") ? <strong key={i}>{p.slice(2, -2)}</strong> : p.startsWith("`") ? <code key={i}>{p.slice(1, -1)}</code> : p);
}
const cells = (line: string) => line.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());

export function MiniMarkdown({ text }: { text: string }) {
  const lines = text.replace(/\r/g, "").split("\n");
  const out: ReactNode[] = [];
  let i = 0;
  while (i < lines.length) {
    const l = lines[i];
    const h = l.match(/^(#{1,4})\s+(.*)$/);
    if (h) { const T = (`h${Math.min(4, h[1].length + 2)}`) as "h3" | "h4"; out.push(<T key={i}>{inline(h[2])}</T>); i++; continue; }
    if (/^\s*\|.*\|\s*$/.test(l) && /^\s*\|?[\s:|-]+\|?\s*$/.test(lines[i + 1] ?? "")) {
      const head = cells(l); const rows: string[][] = []; let j = i + 2;
      while (j < lines.length && /^\s*\|.*\|\s*$/.test(lines[j])) rows.push(cells(lines[j++]));
      out.push(<div className="mdv__scroll" key={i}><table><thead><tr>{head.map((c, k) => <th key={k}>{inline(c)}</th>)}</tr></thead>
        <tbody>{rows.map((r, k) => <tr key={k}>{r.map((c, m) => <td key={m}>{inline(c)}</td>)}</tr>)}</tbody></table></div>);
      i = j; continue;
    }
    if (/^\s*([-*]|\d+\.)\s+/.test(l)) {
      const ordered = /^\s*\d+\./.test(l); const items: string[] = []; let j = i;
      while (j < lines.length && /^\s*([-*]|\d+\.)\s+/.test(lines[j])) items.push(lines[j++].replace(/^\s*([-*]|\d+\.)\s+/, ""));
      const L = ordered ? "ol" : "ul";
      out.push(<L key={i}>{items.map((t, k) => <li key={k}>{inline(t)}</li>)}</L>);
      i = j; continue;
    }
    if (/^\s*(---+|\*\*\*+)\s*$/.test(l)) { out.push(<hr key={i} />); i++; continue; }
    if (!l.trim()) { i++; continue; }
    const para: string[] = []; let j = i;
    while (j < lines.length && lines[j].trim() && !/^(#{1,4})\s|^\s*([-*]|\d+\.)\s+|^\s*\|/.test(lines[j])) para.push(lines[j++].replace(/^>\s?/, ""));
    out.push(<p key={i}>{inline(para.join(" "))}</p>);
    i = Math.max(j, i + 1);
  }
  return <div className="mdv">{out}</div>;
}
