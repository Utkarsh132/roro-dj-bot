/** Display-only, bounded notation grammar. Never evaluates math or creates HTML.
 * Unsupported/malformed and incomplete expressions remain literal. Code, URLs,
 * escaped delimiters/commands and currency remain intact. ASCII notes stay intact.
 * Swift uses the same grammar and golden fixtures in verification/notation.json.
 */
const symbols: Record<string, string> = {
  flat: "♭", sharp: "♯", natural: "♮", times: "×", cdot: "·", div: "÷",
  le: "≤", leq: "≤", ge: "≥", geq: "≥", ne: "≠", neq: "≠",
  approx: "≈", pm: "±", pi: "π", degree: "°", percent: "%",
};

function expression(input: string): string | null {
  if (input.length > 2048) return null;
  let cursor = 0;
  function sequence(group: boolean, depth: number): string | null {
    if (depth > 8) return null;
    let output = "";
    while (cursor < input.length) {
      const char = input[cursor++];
      if (char === "}") return group ? output : null;
      if (char === "{") {
        const value = sequence(true, depth + 1);
        if (value === null) return null;
        output += value;
      } else if (char === "\\") {
        const command = /^[a-zA-Z]+/.exec(input.slice(cursor))?.[0];
        if (!command) return null;
        cursor += command.length;
        if (symbols[command]) output += symbols[command];
        else if (["text", "mathrm", "frac"].includes(command)) {
          const values: string[] = [];
          for (let n = 0; n < (command === "frac" ? 2 : 1); n++) {
            while (/\s/.test(input[cursor] || "") && cursor < input.length) cursor++;
            if (input[cursor++] !== "{") return null;
            const value = sequence(true, depth + 1);
            if (value === null || !value.trim()) return null;
            values.push(value.trim());
          }
          const operand = (value: string) => /^[\p{L}\p{N}.]+$/u.test(value) ? value : `(${value})`;
          output += command === "frac" ? `${operand(values[0])}/${operand(values[1])}` : values[0];
        } else return null;
      } else if (["$", "^", "_"].includes(char)) return null;
      else output += char;
    }
    return group ? null : output.trim();
  }
  return sequence(false, 0);
}

export function formatNotation(text: string): string {
  let output = "", i = 0;
  while (i < text.length) {
    const rest = text.slice(i);
    // Protect code, including an unclosed streamed fence/span, and destinations.
    const code = /^(`{1,}|~{3,})/.exec(rest);
    if (code) {
      const end = text.indexOf(code[0], i + code[0].length);
      const stop = end < 0 ? text.length : end + code[0].length;
      output += text.slice(i, stop); i = stop; continue;
    }
    const url = /^https?:\/\/[^\s<>]+/i.exec(rest);
    if (url) { output += url[0]; i += url[0].length; continue; }
    if (rest.startsWith("\\$")) {
      const end = text.indexOf("\\$", i + 2);
      if (end >= 0) { output += text.slice(i, end + 2); i = end + 2; continue; }
    }
    if (rest.startsWith("\\\\") || rest.startsWith("\\$")) {
      output += rest.slice(0, 2); i += 2; continue;
    }
    const opener = rest.startsWith("$$") ? "$$" : rest.startsWith("$") ? "$"
      : rest.startsWith("\\(") ? "\\(" : rest.startsWith("\\[") ? "\\[" : null;
    if (opener) {
      const closer = opener === "\\(" ? "\\)" : opener === "\\[" ? "\\]" : opener;
      let end = text.indexOf(closer, i + opener.length);
      while (end >= 0 && text[end - 1] === "\\") end = text.indexOf(closer, end + closer.length);
      if (end < 0) { output += rest; break; }
      const body = text.slice(i + opener.length, end);
      // $5 and $10 are currency. Require positive notation evidence for dollars.
      const currencyBoundary = opener === "$" && /\d/.test(text[end + 1] || "") && !/\\[a-zA-Z]+/.test(body);
      const mathematical = !currencyBoundary && (opener !== "$" || /^\s*-?\d+(?:\.\d+)?\s*$/.test(body) || /\\[a-zA-Z]+|[=+×÷<>≤≥]|\d\s*[-*/]\s*\d|\/[^/]+\//u.test(body));
      const rendered = mathematical ? expression(body) : null;
      output += rendered === null ? text.slice(i, end + closer.length) : rendered;
      i = end + closer.length; continue;
    }
    const standalone = /^\\(?:flat\b|sharp\b|natural\b|(?:text|mathrm)\{[^{}]*\}|frac\{[^{}]+\}\{[^{}]+\})/.exec(rest);
    const boundary = i === 0 || !/[\p{L}\p{N}_:/\\]/u.test(text[i - 1]);
    const musicalNote = i > 0 && /[A-G]/.test(text[i - 1]) && (i === 1 || !/[\p{L}\p{N}_]/u.test(text[i - 2])) && /^\\(?:flat|sharp|natural)\b/.test(rest);
    const filename = standalone && /^\.[a-zA-Z]/.test(rest.slice(standalone[0].length));
    if (standalone && (boundary || musicalNote) && !filename) {
      output += expression(standalone[0]) ?? standalone[0]; i += standalone[0].length; continue;
    }
    output += text[i++];
  }
  return output;
}
