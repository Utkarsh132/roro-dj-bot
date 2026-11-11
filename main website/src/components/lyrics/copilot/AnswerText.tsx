import type { ReactNode } from "react";
import { formatNotation } from "./notation";

type ProtectedRange = { start: number; end: number };
type ListItem = { content: string; start: number; marker: string; ordered: boolean };
type TableCell = { content: string; start: number };
type TableAlignment = "left" | "center" | "right";
type AnswerTable = { header: TableCell[]; rows: TableCell[][]; alignment: TableAlignment[]; end: number };

function protectedRanges(text: string): ProtectedRange[] {
  // Preserve punctuation in code, including incomplete streamed fences/spans,
  // and URLs. No HTML, images or Markdown links are interpreted.
  const pattern = /`+|~{3,}|https?:\/\/[^\s<>]+/gi;
  const ranges: ProtectedRange[] = [];
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text))) {
    if (/^https?:/i.test(match[0])) { ranges.push({ start: match.index, end: pattern.lastIndex }); continue; }
    const end = text.indexOf(match[0], pattern.lastIndex);
    const stop = end < 0 ? text.length : end + match[0].length;
    ranges.push({ start: match.index, end: stop });
    pattern.lastIndex = stop;
  }
  return ranges;
}

function escaped(text: string, index: number) {
  let count = 0;
  while (index > 0 && text[--index] === "\\") count++;
  return count % 2 === 1;
}

function emphasis(text: string, italic: boolean): ReactNode[] {
  const nodes: ReactNode[] = [];
  let plain = 0;
  let cursor = 0;
  while (cursor < text.length) {
    if (text[cursor] !== "*" || escaped(text, cursor)) { cursor++; continue; }
    const width = text[cursor + 1] === "*" ? 2 : 1;
    if ((!italic && width === 1) || text[cursor - 1] === "*" || text[cursor + width] === "*"
      || (width === 1 && /[\p{L}\p{N}_]/u.test(text[cursor - 1] || ""))) { cursor += width; continue; }
    const delimiter = "*".repeat(width);
    let end = text.indexOf(delimiter, cursor + width);
    while (end >= 0 && escaped(text, end)) end = text.indexOf(delimiter, end + width);
    if (end < 0) break;
    const value = text.slice(cursor + width, end);
    if (!value || /[\n*]/.test(value) || /^\s|\s$/.test(value)
      || text[end + width] === "*"
      || (width === 1 && /[\p{L}\p{N}_]/u.test(text[end + width] || ""))) { cursor += width; continue; }
    if (plain < cursor) nodes.push(text.slice(plain, cursor));
    nodes.push(width === 2 ? <strong key={`strong-${cursor}`}>{value}</strong> : <em key={`em-${cursor}`}>{value}</em>);
    cursor = end + width;
    plain = cursor;
  }
  if (plain < text.length) nodes.push(text.slice(plain));
  return nodes;
}

function inline(text: string, start: number, ranges: ProtectedRange[], italic: boolean, tableCell = false): ReactNode {
  const nodes: ReactNode[] = [];
  // Only table delimiter escapes are removed, outside protected code/URLs.
  // Other callers keep their existing literal punctuation and offsets.
  const content = (value: string) => emphasis(tableCell ? value.replace(/\\\|/g, "|") : value, italic);
  let cursor = 0;
  for (const range of ranges) {
    const from = Math.max(0, range.start - start);
    const to = Math.min(text.length, range.end - start);
    if (to <= cursor || from >= text.length) continue;
    if (from > cursor) nodes.push(<span key={`text-${cursor}`}>{content(text.slice(cursor, from))}</span>);
    nodes.push(text.slice(Math.max(cursor, from), to));
    cursor = to;
  }
  if (cursor < text.length) nodes.push(<span key={`text-${cursor}`}>{content(text.slice(cursor))}</span>);
  return nodes;
}

function tableRow(line: string, start: number, ranges: ProtectedRange[]): TableCell[] | null {
  const pipes: number[] = [];
  for (let index = 0; index < line.length; index++) {
    if (line[index] === "|" && !escaped(line, index)
      && !ranges.some(range => range.start <= start + index && range.end > start + index)) pipes.push(index);
  }
  if (!pipes.length) return null;
  let from = line.length - line.trimStart().length;
  let to = line.trimEnd().length;
  if (pipes[0] === from) from++;
  if (pipes[pipes.length - 1] === to - 1) to--;
  if (from > to) return null;
  const cells: TableCell[] = [];
  for (const end of [...pipes.filter(pipe => pipe >= from && pipe < to), to]) {
    const value = line.slice(from, end);
    const whitespace = value.length - value.trimStart().length;
    cells.push({ content: value.trim(), start: start + from + whitespace });
    from = end + 1;
  }
  return cells;
}

function tableAt(lines: string[], offsets: number[], ranges: ProtectedRange[], index: number): AnswerTable | null {
  if (index + 2 >= lines.length) return null;
  const header = tableRow(lines[index], offsets[index], ranges);
  const separator = tableRow(lines[index + 1], offsets[index + 1], ranges);
  if (!header || !header.some(cell => cell.content) || !separator || header.length !== separator.length
    || !separator.every(cell => /^:?-{3,}:?$/.test(cell.content))) return null;
  const alignment: TableAlignment[] = separator.map(cell => cell.content.endsWith(":")
    ? cell.content.startsWith(":") ? "center" : "right" : "left");
  const rows: TableCell[][] = [];
  let end = index + 2;
  while (end < lines.length) {
    const row = tableRow(lines[end], offsets[end], ranges);
    // Preserve incomplete/malformed rows in the ordinary text path. Never pad,
    // truncate, or swallow content to make it fit the preceding table.
    if (!row || row.length !== header.length) break;
    rows.push(row);
    end++;
  }
  return rows.length ? { header, rows, alignment, end } : null;
}

export function AnswerText({ text, notation = true, allowTables = false }: { text: string; notation?: boolean; allowTables?: boolean }) {
  const display = notation ? formatNotation(text) : text;
  const ranges = protectedRanges(display);
  // User-authored messages keep literal list/italic punctuation. Existing bold
  // formatting and HTML escaping are retained for every caller.
  if (!notation) return <>{inline(display, 0, ranges, false)}</>;

  const lines = display.split("\n");
  const offsets: number[] = [];
  let position = 0;
  for (const line of lines) { offsets.push(position); position += line.length + 1; }
  const itemAt = (index: number): ListItem | null => {
    const match = /^([ \t]*)([*+-]|\d{1,6}[.)])[ \t]+(\S.*)$/.exec(lines[index]);
    if (!match) return null;
    const markerStart = offsets[index] + match[1].length;
    if (ranges.some(range => range.start <= markerStart && range.end > markerStart)) return null;
    return { marker: match[2], ordered: /^\d/.test(match[2]), content: match[3], start: offsets[index] + match[0].length - match[3].length };
  };
  const nodes: ReactNode[] = [];
  for (let index = 0; index < lines.length;) {
    const table = allowTables ? tableAt(lines, offsets, ranges, index) : null;
    if (table) {
      // Opt-in only: source titles and evidence still use phrasing-safe markup.
      nodes.push(<div key={`table-${index}`} className="answer-table-scroll" role="region" aria-label="Scrollable answer table" tabIndex={0}>
        <table className="answer-table">
          <caption className="answer-table-caption">Answer table</caption>
          <thead><tr>{table.header.map((cell, column) => <th key={column} scope="col" style={{ textAlign: table.alignment[column] }}>{inline(cell.content, cell.start, ranges, true, true)}</th>)}</tr></thead>
          <tbody>{table.rows.map((row, rowIndex) => <tr key={rowIndex}>{row.map((cell, column) => <td key={column} style={{ textAlign: table.alignment[column] }}>{inline(cell.content, cell.start, ranges, true, true)}</td>)}</tr>)}</tbody>
        </table>
      </div>);
      index = table.end;
      continue;
    }
    const first = itemAt(index);
    if (!first) {
      nodes.push(<span key={`line-${index}`}>{inline(lines[index], offsets[index], ranges, true)}{index < lines.length - 1 ? "\n" : ""}</span>);
      index++;
      continue;
    }
    const listStart = index;
    const items: ListItem[] = [];
    while (index < lines.length) {
      const item = itemAt(index);
      if (!item || item.ordered !== first.ordered) break;
      items.push(item);
      index++;
      // Blank lines between Markdown list items remain one accessible list.
      let next = index;
      while (next < lines.length && !lines[next].trim()) next++;
      if (next < lines.length && itemAt(next)?.ordered === first.ordered) index = next;
    }
    // AnswerText is also used inside <p>, <strong>, <a> and table cells.
    // Phrasing elements with list roles avoid invalid nested block markup.
    nodes.push(<span key={`list-${listStart}`} role="list" style={{ display: "block", whiteSpace: "normal" }}>
      {items.map((item, itemIndex) => <span key={itemIndex} role="listitem" style={{ display: "flex", alignItems: "baseline", gap: "0.55em", marginBlock: "0.3em" }}>
        <span aria-hidden={item.ordered ? undefined : true} style={{ flexShrink: 0, minWidth: item.ordered ? "1.5em" : "0.7em" }}>{item.ordered ? item.marker : "•"}</span>
        <span style={{ minWidth: 0, whiteSpace: "pre-wrap" }}>{inline(item.content, item.start, ranges, true)}</span>
      </span>)}
    </span>);
  }
  return <>{nodes}</>;
}
