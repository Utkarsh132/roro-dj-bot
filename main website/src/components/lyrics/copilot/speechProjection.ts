import type { Message } from "./types";

export type SpeechVisualKind = "recommendations" | "lyrics" | "table" | "measurement" | "notation" | "plan" | "explanation";
export type SpeechVisualProjection = {
  blocks: { kind: SpeechVisualKind; markdown: string }[];
  showToolEvidence: boolean;
  showAudioEvidence: boolean;
};

type AcceptedAnswer = Pick<Message, "content" | "tool_evidence" | "audio_evidence">;
type ListItem = { marker: string; body: string };
type Table = { header: string[]; separator: string[]; rows: string[][] };
type Block =
  | { type: "heading"; text: string }
  | { type: "text" | "quote" | "literal"; lines: string[] }
  | { type: "list"; items: ListItem[] }
  | { type: "table"; table: Table };

const LIST = /^ {0,3}([*+-]|\d{1,4}[.)])[ \t]+(\S.*)$/;
const FENCE = /^ {0,3}(`{3,}|~{3,})[ \t]*([^`\r\n]*)$/;
const STANZA = /^(?:verse|chorus|pre[- ]chorus|bridge|refrain|hook|intro|outro)(?:\s+\d+)?$/i;
const WRITING_HEADING = /^(?:(?:full|new|revised|rewritten|updated|draft)\s+)?(?:lyrics?|writing|text|version|rewrite|draft|paragraph|email|line)s?$/i;
const NUMBER = "[+−-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)";

// Presentation reads structure, never the original prose as instructions. The
// accepted user request can include scoped instructions from the same revision.
function directiveText(request: string): string {
  const instructions: string[] = [];
  let fence = "";
  let reference = false;
  for (const line of request.split(/\r?\n/)) {
    const match = FENCE.exec(line);
    if (match) {
      const [, marker, info] = match;
      if (!fence) fence = marker;
      else if (!info.trim() && marker[0] === fence[0] && marker.length >= fence.length) fence = "";
      continue;
    }
    if (fence || /^\s*>/.test(line)) continue;
    if (/^Additional instruction \d+:\s*$/i.test(line)) reference = false;
    if (/^\s*(?:reference|quoted (?:text|lyrics)|source excerpt|original (?:text|lyrics)|lyrics)\s*:/i.test(line)) reference = true;
    if (!reference) instructions.push(line);
  }
  return instructions.join("\n")
    .replace(/`[^`]*`|"[^"\n]*"|“[^”\n]*”|‘[^’\n]*’/g, " ")
    .replace(/(^|[\s:([{])'[^'\n]+'(?=$|[\s,.!?;:)\]}])/g, "$1 ");
}

function requestedVisibility(live: string): "hidden" | "full" | "artifacts" {
  const commands = {
    hideAll: /\b(?:(?:only|just)\s+speak|speak\s+only)(?:\s+(?:the|your|this|it|answer|response))*[ \t]*(?=[.!?,;\n]|$)|\bno\s+(?:extra\s+)?visuals?\b|\b(?:do not|don['’]t|never)\s+(?:show|display|include)\s+(?:(?:me|the|any|your)\s+)*(?:visuals?|text)\b/gi,
    hideProse: /\b(?:(?:do not|don['’]t|never)\s+(?:show|display|include)|hide)\s+(?:(?:me|the|any|your)\s+)*(?:explanations?|reasoning|rationale|transcript)\b/gi,
    showAll: /\b(?:show|display)\s+(?:(?:me|the|full|your|written)\s+)*(?:explanations?|reasoning|rationale|transcript)\b/gi,
    showArtifact: /\b(?:show|display)\s+(?:(?:me|the|full|your)\s+)*(?:lyrics?|song list|table|values?)\b/gi,
  };
  const orders = (Object.keys(commands) as (keyof typeof commands)[]).flatMap(action =>
    Array.from(live.matchAll(commands[action]), match => ({ action, index: match.index, text: match[0] })));
  let visibility: "hidden" | "full" | "artifacts" = "artifacts";
  for (const { action, index, text } of orders.sort((left, right) => left.index - right.index)) {
    // The affirmative match within "do not show" is an operand of the
    // negative command rather than a new subsequent command.
    if (!/^(?:do not|don['’]t|never)\b/i.test(text)
      && /\b(?:do not|don['’]t|never)\s+$/i.test(live.slice(Math.max(0, index - 16), index))) continue;
    if (action === "hideAll") visibility = "hidden";
    if (action === "hideProse" && visibility === "full") visibility = "artifacts";
    if (action === "showAll") visibility = "full";
    if (action === "showArtifact") visibility = "artifacts";
  }
  return visibility;
}

function heading(line: string): string | undefined {
  const markdown = /^(?:#{1,6}\s+(.+?)\s*#*|\*\*([^*]+)\*\*:?|__([^_]+)__:?|\[([^\]]+)\])$/.exec(line.trim());
  const value = markdown?.slice(1).find(Boolean)?.trim().replace(/:$/, "");
  if (value && (!line.trim().startsWith("[") || STANZA.test(value))) return value;
  const plain = line.trim().replace(/:$/, "");
  return STANZA.test(plain) || WRITING_HEADING.test(plain) ? plain : undefined;
}

/** Split table pipes only outside escaped text and inline code spans. */
function tableCells(line: string): string[] | undefined {
  const cells: string[] = [];
  let start = 0;
  let tickCount = 0;
  for (let index = 0; index < line.length; index++) {
    if (line[index] === "\\") { index++; continue; }
    if (line[index] === "`") {
      const width = /^`+/.exec(line.slice(index))![0].length;
      if (!tickCount) tickCount = width;
      else if (tickCount === width) tickCount = 0;
      index += width - 1;
    } else if (line[index] === "|" && !tickCount) {
      cells.push(line.slice(start, index).trim());
      start = index + 1;
    }
  }
  if (!cells.length || tickCount) return undefined;
  cells.push(line.slice(start).trim());
  if (/^\s*\|/.test(line)) cells.shift();
  if (!cells.at(-1) && /\|\s*$/.test(line)) cells.pop();
  return cells.length ? cells : undefined;
}

function parseTable(lines: string[], start: number): { table: Table; end: number } | undefined {
  const header = tableCells(lines[start]);
  const separator = tableCells(lines[start + 1] ?? "");
  if (!header?.every(Boolean) || !separator || header.length !== separator.length || !separator.every(cell => /^:?-{3,}:?$/.test(cell))) return;
  const rows: string[][] = [];
  let end = start + 2;
  for (; end < lines.length; end++) {
    const row = tableCells(lines[end]);
    if (!row) break;
    if (row.length !== header.length) return;
    rows.push(row);
  }
  return rows.length ? { table: { header, separator, rows }, end } : undefined;
}

function parseAnswer(content: string): Block[] {
  const lines = content.split(/\r?\n/);
  if (lines.length > 1_000) return [];
  const blocks: Block[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index];
    if (!line.trim()) { index++; continue; }
    const fence = FENCE.exec(line);
    if (fence) {
      const literal: string[] = [];
      const closer = new RegExp(`^ {0,3}${fence[1][0]}{${fence[1].length},}\\s*$`);
      while (++index < lines.length && !closer.test(lines[index])) literal.push(lines[index]);
      if (index < lines.length && /^(?:lyrics|text|plain)?$/i.test(fence[2].trim())) blocks.push({ type: "literal", lines: literal });
      index++;
      continue;
    }
    const table = parseTable(lines, index);
    if (table) { blocks.push({ type: "table", table: table.table }); index = table.end; continue; }
    const title = heading(line);
    if (title) { blocks.push({ type: "heading", text: title }); index++; continue; }
    if (LIST.test(line)) {
      const items: ListItem[] = [];
      const ordered = /^ {0,3}\d/.test(line);
      for (;;) {
        const item = LIST.exec(lines[index] ?? "");
        if (!item || /^\d/.test(item[1]) !== ordered) break;
        items.push({ marker: item[1], body: item[2].trim() });
        index++;
        while (index < lines.length && !lines[index].trim()) index++;
      }
      blocks.push({ type: "list", items });
      continue;
    }
    if (/^ {0,3}>/.test(line)) {
      const quoted: string[] = [];
      while (index < lines.length && /^ {0,3}>/.test(lines[index])) quoted.push(lines[index++].replace(/^ {0,3}> ?/, ""));
      blocks.push({ type: "quote", lines: quoted });
      continue;
    }
    const paragraph = [line];
    while (++index < lines.length && lines[index].trim() && !heading(lines[index]) && !LIST.test(lines[index])
      && !FENCE.test(lines[index]) && !/^ {0,3}>/.test(lines[index]) && !parseTable(lines, index)) paragraph.push(lines[index]);
    blocks.push({ type: "text", lines: paragraph });
  }
  return blocks;
}

function plainLabel(value: string): string {
  return value.trim().replace(/^(?:\*\*|__)(.+)(?:\*\*|__)$/, "$1").trim();
}

function listMarkdown(items: ListItem[]): string {
  return items.map(({ marker, body }) => `${marker} ${body}`).join("\n");
}

function tableMarkdown(table: Table, columns = table.header.map((_, index) => index)): string {
  return [table.header, table.separator, ...table.rows].map(row => `| ${columns.map(column => row[column]).join(" | ")} |`).join("\n");
}

function compactName(value: string): boolean {
  const text = plainLabel(value).trim();
  return /[\p{L}\p{N}]/u.test(text) && text.length <= 120 && text.split(/\s+/).length <= 14
    && !/[.!?;]\s+\p{L}/u.test(text.replace(/\b(?:Mr|Mrs|Ms|Dr|St|Jr|Sr)\./g, ""))
    && !/^\s*(?:because|this|these|it\s+is|why|try\s+using)\b/i.test(text);
}

/** Keep a marked title/artist pair up to the first explicit reason separator. */
function songIdentity(body: string): string | undefined {
  const pairPattern = /\s+(?:by\b|[—–-])\s+/i;
  // A bold entire entity pair is already an explicit structural boundary.
  const emphasized = /^((?:\*\*[^*]+\*\*|__[^_]+__))((?:\s+\((?:19|20)\d{2}\))?)(?=\s*(?:[:;—–-]|$))/.exec(body);
  if (emphasized) {
    const pieces = plainLabel(emphasized[1]).split(pairPattern);
    if (pieces.length === 2 && pieces.every(compactName)) return emphasized[0];
  }
  const title = /^(?:\*\*[^*]+\*\*|__[^_]+__|"[^"\n]+"|“[^”\n]+”)/.exec(body)?.[0];
  const pair = title ? /^\s+(?:by\b|[—–-])\s+/i.exec(body.slice(title.length)) : pairPattern.exec(body);
  if (pair) {
    const splitAt = title ? title.length : pair.index;
    const rightAt = splitAt + pair[0].length;
    const left = body.slice(0, splitAt);
    const right = body.slice(rightAt);
    const marked = /^(?:\*\*[^*]+\*\*|__[^_]+__|"[^"\n]+"|“[^”\n]+”)(?:\s+\((?:19|20)\d{2}\))?/.exec(right)?.[0];
    // Punctuation alone does not identify a sentence as rationale. Prefer
    // explicitly marked cells and delimiters over cutting text at a period.
    const delimiter = /\s+[—–-]\s+|:\s+|;\s+/.exec(right);
    const artist = marked && /^(?:\s*[:;—–-]|\s*$)/.test(right.slice(marked.length))
      ? marked : right.slice(0, delimiter?.index ?? right.length).trimEnd();
    if (compactName(left) && compactName(artist)) return body.slice(0, rightAt + artist.length);
  }
  const parenthetical = /^((?:\*\*[^*]+\*\*|__[^_]+__|"[^"\n]+"|“[^”\n]+”)\s+\(([^()]+)\)(?:\s+\((?:19|20)\d{2}\))?)(?=\s*(?:[:;—–-]|$))/.exec(body);
  if (parenthetical && !/^(?:19|20)\d{2}$/.test(parenthetical[2]) && compactName(parenthetical[2])) return parenthetical[1];
  return undefined;
}

function songTable(table: Table): string | undefined {
  const labels = table.header.map(label => plainLabel(label).toLowerCase());
  const title = labels.findIndex(label => /^(?:(?:song|track)(?: title| name)?|title)$/.test(label));
  const artist = labels.findIndex(label => /^(?:artist|performer|band)(?:s| name)?$/.test(label));
  if (title < 0 || artist < 0 || !table.rows.every(row => compactName(row[title]) && compactName(row[artist]))) return;
  const columns = labels.flatMap((label, index) => index === title || index === artist
    || (/^(?:#|rank|position|year|release year)$/.test(label)
      && table.rows.every(row => /^\d{1,4}$/.test(plainLabel(row[index])))) ? [index] : []);
  return tableMarkdown(table, columns);
}

function writingBlocks(blocks: Block[]): string[] {
  const output: string[] = [];
  let label: string | undefined;
  for (const block of blocks) {
    if (block.type === "heading") { label = block.text; continue; }
    if (block.type === "table" || block.type === "list") { label = undefined; continue; }
    const named = label && (STANZA.test(label) || WRITING_HEADING.test(label));
    const single = block.lines.length === 1 && /^(?:"[^"\n]+"|“[^”\n]+”)$/.test(block.lines[0].trim());
    const verse = block.lines.length > 1 && block.lines.every(line => !line.trim() || (
      line.trim().length <= 160 && line.trim().split(/\s+/).length <= 24 && !/^(?:sources?|notes?|feedback|why|here(?: is| are)|this (?:line|verse|chorus)|changes?)\s*[: ]/i.test(line.trim())
    ));
    const marked = block.type === "quote" || block.type === "literal";
    if (named || (!label && (marked || single || verse))) {
      const text = block.lines.join("\n").trim();
      if (text) output.push((named && STANZA.test(label!) ? `**${label}**\n` : "") + text);
    }
    // A plain narrative paragraph after a named draft is not part of that
    // draft. Subsequent unlabelled stanzas still need their own verse shape.
    if (named) label = undefined;
  }
  return output;
}

const settings = new RegExp(`^(?:(?:Band \\d+ at )?${NUMBER} (?:k?Hz)(?: EQ)?:\\s*(?:Q ${NUMBER}|${NUMBER} dB(?: stored gain)?)(?: \\([^\\n]*supplied[^\\n]*\\))?\\.?|EQ bypass is (?:on|off)(?=[.,:;]|$)|The supplied (?:output trim is ${NUMBER} dB|playback volume is ${NUMBER}% of the linear amplitude range)(?=[.;]|$)|${NUMBER} (?:k?Hz) is set to ${NUMBER} dB(?=\\.|$))`, "i");
const measurement = new RegExp(`^(?:[\\w -]+(?: \\([^\\n]*\\))?[: ]+)?(?:BPM|tempo estimate|key estimate|peak|sample peak|sample RMS|RMS|stereo correlation|mono (?:sum|average) relative (?:level|energy)|LUFS|duration|sample rate|clipping|silence)\\s*:?\\s+${NUMBER}(?:\\s*(?:dBFS|dB|BPM|LUFS|k?Hz|%|seconds|s))?(?: \\([^\\n.]+\\))?\\.?$`, "i");
const phase = /^((?:Warm[- ]up|Build|Peak|Cooldown):\s*\d+[–-]\d+ min,\s*\d+→\d+ BPM,\s*energy \d+\/10\.)/i;

function requestedNumbers(answer: AcceptedAnswer, request: string, lines: string[]): string[] {
  const wantsStudio = /\b(?:eq|equalizer|studio|output trim|playback volume|bypass|stored gain)\b/i.test(request);
  const wantsMetrics = /\b(?:measurement|sample peak|rms|bpm|tempo|dBFS|LUFS|stereo correlation|mono[- ]sum|audio metrics|sample rate|clipping|silence|duration)\b/i.test(request);
  if (!/\b(?:what|which|show|read|report|list|give|measure|is|are|compare|check)\b/i.test(request)) return [];
  const picks = lines.flatMap(line => {
    const text = plainLabel(line);
    const control = wantsStudio ? settings.exec(text)?.[0] : undefined;
    if (control) return [control];
    return wantsMetrics && measurement.test(text) ? [text] : [];
  });
  if (picks.length || !wantsMetrics) return [...new Set(picks)];
  // Measurements from an authorized saved turn can stand on their own. Never
  // treat an estimated tempo as certain or an output gain as a measured level.
  return (answer.audio_evidence ?? []).flatMap(item => {
    const metrics = item.metrics;
    if (!metrics) return [];
    const values: string[] = [];
    if (/\b(?:tempo|bpm)\b/i.test(request) && typeof metrics.bpm === "number" && Number.isFinite(metrics.bpm)) {
      const confidence = metrics.bpm_confidence === "low" || metrics.bpm_confidence === "moderate" ? ` (${metrics.bpm_confidence} confidence)` : "";
      values.push(`Tempo estimate: ${metrics.bpm} BPM${confidence}`);
    }
    if (/\b(?:sample peak|peak dBFS)\b/i.test(request)) {
      for (const channel of item.measurements?.channels ?? []) {
        if (Number.isFinite(channel.sample_peak_dbfs)) values.push(`Channel ${channel.channel_index + 1} sample peak: ${channel.sample_peak_dbfs} dBFS`);
      }
    }
    if (/\brms\b/i.test(request)) {
      for (const channel of item.measurements?.channels ?? []) {
        if (Number.isFinite(channel.rms_dbfs)) values.push(`Channel ${channel.channel_index + 1} sample RMS: ${channel.rms_dbfs} dBFS`);
      }
    }
    return values.length && typeof item.filename === "string" && item.filename.trim() && !/[\r\n]/.test(item.filename)
      ? [item.filename, ...values] : values;
  });
}

/** Presentation only. The same accepted answer remains the narration and transcript. */
export function projectSpeechVisuals(answer: AcceptedAnswer, request: string, previousRequest?: string): SpeechVisualProjection {
  const projection: SpeechVisualProjection = { blocks: [], showToolEvidence: false, showAudioEvidence: false };
  if (!answer.content.trim() || answer.content.length > 64_000) return projection;
  const live = directiveText(request);
  const visibility = requestedVisibility(live);
  if (visibility === "hidden") return projection;
  if (visibility === "full") {
    return { blocks: [{ kind: "explanation", markdown: answer.content }],
      showToolEvidence: Boolean(answer.tool_evidence?.length), showAudioEvidence: Boolean(answer.audio_evidence?.length) };
  }

  const hasDirectReferent = live.length <= 150 && /^(?:please\s+)?(?:(?:make|keep|revise|rewrite|shorten|tighten)\s+(?:it|them|that|the\s+(?:list|draft|plan|verse|chorus))\b)/i.test(live.trim());
  const intent = hasDirectReferent && previousRequest ? `${directiveText(previousRequest)}\n${live}` : live;
  const blocks = parseAnswer(answer.content);
  const tables = blocks.flatMap(block => block.type === "table" ? [block.table] : []);
  const lists = blocks.flatMap(block => block.type === "list" ? [block.items] : []);
  const lines = blocks.flatMap(block => block.type === "text" ? block.lines : block.type === "list" ? block.items.map(item => item.body) : []);
  const add = (kind: SpeechVisualKind, markdown: string) => projection.blocks.push({ kind, markdown });

  const songIntent = /\b(?:songs?|tracks?|singles?|recordings?|playlist)\b/i.test(intent) && (
    /\b(?:recommend\w*|suggest\w*|best|standout|top|favo[u]rite|pick|list|give|name|playlist|rank)\b/i.test(intent)
    || /\bwhich\s+(?:songs?|tracks?)\b/i.test(intent)
  ) && !/\b(?:song|track)\s+title\s+(?:ideas?|suggestions?)\b/i.test(intent);
  const wantsTable = /\b(?:table|tabular)\b/i.test(intent) && !/\b(?:no|without|don't use|do not use|avoid)\s+(?:a\s+)?tables?\b/i.test(live);
  const wantsTableReasons = /\b(?:put|include|show|keep|add)\b[^.!?\n]{0,55}\b(?:reasons?|rationale|explanations?)\b[^.!?\n]{0,40}\btable\b|\btable\s+(?:with|including|containing)\b[^.!?\n]{0,55}\b(?:reasons?|rationale|explanations?)\b/i.test(live)
    && !/\b(?:don't|do not|never)\s+(?:put|include|show|keep|add)\b[^.!?\n]{0,55}\b(?:reasons?|rationale|explanations?)\b/i.test(live);

  if (wantsTable && (!songIntent || wantsTableReasons || /\bcompar(?:e|ison)\b/i.test(intent))) {
    for (const table of tables) add("table", tableMarkdown(table));
  } else if (songIntent) {
    for (const table of tables) {
      const selected = songTable(table);
      if (selected) add("recommendations", selected);
    }
    for (const list of lists) {
      const bodies = list.map(item => songIdentity(item.body));
      if (bodies.every((body): body is string => Boolean(body))) {
        add("recommendations", listMarkdown(list.map((item, index) => ({ ...item, body: bodies[index] }))));
      }
    }
  }

  const wantsWriting = /\b(?:write|rewrite|revise|draft|compose|show|give|generate|finish|complete|polish)\b[^.!?\n]{0,75}\b(?:lyrics?|line|lines|verse|chorus|hook|refrain|draft|paragraph|email|wording)\b/i.test(intent)
    || (hasDirectReferent && /\b(?:draft|verse|chorus)\b/i.test(live));
  if (wantsWriting && !/\b(?:no|without)\s+(?:new\s+)?lyrics?\b|\b(?:don't|do not|never)\s+(?:write|draft|show|rewrite)\b[^.!?\n]{0,30}\blyrics?\b/i.test(live)) {
    const writing = writingBlocks(blocks);
    if (writing.length) add("lyrics", writing.join("\n\n"));
  }

  if (!songIntent && !wantsTable && !wantsWriting && /\b(?:checklist|steps?|plan|setlist|title ideas|titles only|recommendations)\b/i.test(intent)
    && /\b(?:give|show|list|write|build|make|plan|draft|suggest|recommend|prepare)\b/i.test(intent)) {
    for (const list of lists) add("plan", listMarkdown(list));
    const phases = lines.flatMap(line => phase.exec(line.trim())?.[1] ?? []);
    if (phases.length) add("plan", phases.join("\n"));
  }

  const numbers = requestedNumbers(answer, intent, lines);
  if (numbers.length && !projection.blocks.some(block => block.kind === "table")) add("measurement", numbers.join("\n"));
  const theory = (answer.tool_evidence ?? []).filter(result => result.status === "success" && typeof result.display === "string" && result.display.trim());
  if (theory.length && !projection.blocks.some(block => block.kind === "table")) add("notation", theory.map(result => result.display).join("\n"));
  projection.showToolEvidence = theory.length > 0;
  projection.showAudioEvidence = numbers.length > 0 && Boolean(answer.audio_evidence?.length);
  return projection;
}
