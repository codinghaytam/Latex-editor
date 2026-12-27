/** Small, dependency-free helpers for reading and writing LaTeX source. */

export interface Span {
  start: number;
  end: number;
}

export interface EnvSpan extends Span {
  name: string;
  depth: number;
}

export interface Group {
  value: string;
  /** Offset just past the closing delimiter. */
  end: number;
}

const VERBATIM_ENVS = ["verbatim", "verbatim*", "Verbatim", "lstlisting", "minted", "comment"];

/**
 * Blank out comments and verbatim content with spaces, keeping every offset.
 * Structure can then be found with plain regexes on the result.
 */
export function maskSource(source: string): string {
  const out = source.split("");
  const blank = (from: number, to: number) => {
    for (let k = from; k < to; k += 1) if (out[k] !== "\n" && out[k] !== "\r") out[k] = " ";
  };
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    if (ch === "%") {
      let end = source.indexOf("\n", i);
      if (end < 0) end = source.length;
      blank(i, end);
      i = end;
    } else if (ch === "\\") {
      const begin = /^\\begin\{([^{}]+)\}/.exec(source.slice(i, i + 40));
      const verb = /^\\(?:verb|lstinline)\*?([^a-zA-Z\s*{[])/.exec(source.slice(i, i + 16));
      if (begin && VERBATIM_ENVS.includes(begin[1]!)) {
        const from = i + begin[0].length;
        const close = source.indexOf(`\\end{${begin[1]}}`, from);
        const end = close < 0 ? source.length : close;
        blank(from, end);
        i = end + (close < 0 ? 0 : 5);
      } else if (verb) {
        const close = source.indexOf(verb[1]!, i + verb[0].length);
        const end = close < 0 ? i + verb[0].length : close + 1;
        blank(i, end);
        i = end;
      } else {
        i += 2;
      }
    } else {
      i += 1;
    }
  }
  return out.join("");
}

/** Read a balanced `{...}` or `[...]` group starting exactly at `at`. */
export function readGroup(text: string, at: number, open = "{", close = "}"): Group | null {
  if (text[at] !== open) return null;
  let braces = 0;
  for (let i = at + 1; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === "\\") {
      i += 1;
    } else if (ch === close && braces === 0) {
      return { value: text.slice(at + 1, i), end: i + 1 };
    } else if (ch === "{") {
      braces += 1;
    } else if (ch === "}") {
      braces -= 1;
      if (braces < 0) return null;
    }
  }
  return null;
}

export function skipSpace(text: string, at: number): number {
  let i = at;
  while (i < text.length && /\s/.test(text[i]!)) i += 1;
  return i;
}

/** All complete environments in a masked source, outermost first at each position. */
export function findEnvironments(masked: string): EnvSpan[] {
  const found: EnvSpan[] = [];
  const stack: Array<{ name: string; start: number }> = [];
  const re = /\\(begin|end)\s*\{([^{}]+)\}/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(masked)) !== null) {
    if (masked[m.index - 1] === "\\" && masked[m.index - 2] !== "\\") continue;
    const name = m[2]!;
    if (m[1] === "begin") {
      stack.push({ name, start: m.index });
      continue;
    }
    const at = stack.map((s) => s.name).lastIndexOf(name);
    if (at < 0) continue;
    found.push({ name, start: stack[at]!.start, end: re.lastIndex, depth: at });
    stack.length = at;
  }
  return found.sort((a, b) => a.start - b.start);
}

export interface ParsedEnv {
  name: string;
  opt: string | null;
  args: string[];
  body: string;
}

/** Parse a block that is exactly one environment. */
export function parseEnv(block: string, argCount = 0): ParsedEnv | null {
  const begin = /^\\begin\s*\{([^{}]+)\}/.exec(block);
  if (!begin) return null;
  const name = begin[1]!;
  const tail = `\\end{${name}}`;
  if (!block.endsWith(tail)) return null;
  let at = begin[0].length;
  let opt: string | null = null;
  const optional = readGroup(block, at, "[", "]");
  if (optional) {
    opt = optional.value;
    at = optional.end;
  }
  const args: string[] = [];
  for (let i = 0; i < argCount; i += 1) {
    const arg = readGroup(block, at);
    if (!arg) return null;
    args.push(arg.value);
    at = arg.end;
  }
  return { name, opt, args, body: block.slice(at, block.length - tail.length) };
}

export interface TakenCommand {
  arg: string;
  opt: string | null;
  /** The text with the command removed. */
  rest: string;
  index: number;
}

/** Remove the first `\name[opt]{arg}` that is not inside a nested environment. */
export function takeCommand(text: string, name: string): TakenCommand | null {
  const masked = maskSource(text);
  const envs = findEnvironments(masked);
  const re = new RegExp(`\\\\${name}(?![a-zA-Z*])\\s*`, "g");
  let m: RegExpExecArray | null;
  while ((m = re.exec(masked)) !== null) {
    const index = m.index;
    if (envs.some((e) => index > e.start && index < e.end)) continue;
    let at = re.lastIndex;
    let opt: string | null = null;
    const optional = readGroup(text, at, "[", "]");
    if (optional) {
      opt = optional.value;
      at = optional.end;
    }
    const arg = readGroup(text, at);
    if (!arg) continue;
    return { arg: arg.value, opt, rest: text.slice(0, index) + text.slice(arg.end), index };
  }
  return null;
}

/** Split at a separator that sits outside braces, environments, math and escapes. */
export function splitTopLevel(text: string, separator: "&" | "\\\\" | ","): string[] {
  const parts: string[] = [];
  let braces = 0;
  let brackets = 0;
  let envs = 0;
  let from = 0;
  let i = 0;
  while (i < text.length) {
    if (braces === 0 && envs === 0 && brackets === 0 && text.startsWith(separator, i)) {
      parts.push(text.slice(from, i));
      i += separator.length;
      from = i;
      continue;
    }
    const ch = text[i]!;
    if (ch === "\\") {
      if (/^\\begin\s*\{/.test(text.slice(i, i + 12))) envs += 1;
      else if (/^\\end\s*\{/.test(text.slice(i, i + 12))) envs -= 1;
      i += 2;
      continue;
    }
    if (ch === "{") braces += 1;
    else if (ch === "}") braces -= 1;
    else if (separator === "," && ch === "[") brackets += 1;
    else if (separator === "," && ch === "]") brackets -= 1;
    i += 1;
  }
  parts.push(text.slice(from));
  return parts;
}

// ---------------------------------------------------------------------------
// Text the user types into form fields
// ---------------------------------------------------------------------------

/** Commands whose arguments are keys, paths or lengths and must stay untouched. */
const RAW_ARGUMENTS =
  /^(?:ref|eqref|pageref|autoref|cref|Cref|nameref|vref|label|cite[a-zA-Z]*|parencite|textcite|autocite|footcite|nocite|url|href|includegraphics|input|include|bibliography|hspace|vspace|begin|end|ensuremath)$/;

type Piece = { text: string; raw: boolean };

/** Split prose into raw LaTeX (commands with keys, math, environments) and plain characters. */
function pieces(text: string): Piece[] {
  const out: Piece[] = [];
  let i = 0;
  const raw = (end: number) => {
    out.push({ text: text.slice(i, end), raw: true });
    i = end;
  };
  while (i < text.length) {
    const ch = text[i]!;
    if (ch === "\\") {
      const env = /^\\begin\s*\{([^{}]+)\}/.exec(text.slice(i));
      if (env) {
        const span = findEnvironments(maskSource(text.slice(i)))[0];
        if (span && span.start === 0) {
          raw(i + span.end);
          continue;
        }
      }
      const name = /^\\([a-zA-Z@]+)\*?/.exec(text.slice(i));
      if (name) {
        let end = i + name[0].length;
        if (RAW_ARGUMENTS.test(name[1]!)) {
          for (;;) {
            const g = readGroup(text, end, "[", "]") ?? readGroup(text, end);
            if (!g) break;
            end = g.end;
            // \href{url}{text}: the second argument is prose.
            if (name[1] === "href") break;
          }
        }
        raw(end);
        continue;
      }
      if (text[i + 1] === "(" || text[i + 1] === "[") {
        const close = text.indexOf(text[i + 1] === "(" ? "\\)" : "\\]", i + 2);
        if (close >= 0) {
          raw(close + 2);
          continue;
        }
      }
      raw(Math.min(text.length, i + 2));
      continue;
    }
    if (ch === "$") {
      const mark = text.startsWith("$$", i) ? "$$" : "$";
      let close = i + mark.length;
      while (close < text.length && !text.startsWith(mark, close)) close += text[close] === "\\" ? 2 : 1;
      if (close < text.length && close > i + mark.length) {
        raw(close + mark.length);
        continue;
      }
    }
    out.push({ text: ch, raw: false });
    i += 1;
  }
  return out;
}

/**
 * Turn form text into safe LaTeX: `50% & more` works as typed, while commands
 * and `$math$` pass through. The result always has balanced braces.
 */
export function escapeText(text: string): string {
  const parts = pieces(text.replace(/\r\n?/g, "\n"));
  const open: number[] = [];
  parts.forEach((p, i) => {
    if (p.raw) {
      if (p.text === "\\") p.text = "\\textbackslash{}";
      return;
    }
    if (p.text === "{") open.push(i);
    else if (p.text === "}" && open.pop() === undefined) p.text = "\\}";
    else if ("%&#_$".includes(p.text)) p.text = `\\${p.text}`;
  });
  for (const i of open) parts[i]!.text = "\\{";
  return parts.map((p) => p.text).join("");
}

/** Inverse of `escapeText` for display in a form field. */
export function unescapeText(text: string): string {
  return pieces(text)
    .map((p) => (p.raw && /^\\[%&#_]$/.test(p.text) ? p.text.slice(1) : p.text))
    .join("");
}

/** Math fields are raw LaTeX, but must never break out of their environment. */
export function safeMath(text: string): string {
  let braces = 0;
  let out = "";
  const src = text.replace(/\r\n?/g, "\n").replace(/\n\s*\n+/g, "\n");
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i]!;
    if (ch === "\\") {
      if (i + 1 < src.length) out += ch + src[i + 1];
      i += 1;
    } else if (ch === "%") {
      out += "\\%";
    } else if (ch === "}" && braces === 0) {
      /* drop an unmatched closing brace */
    } else {
      if (ch === "{") braces += 1;
      else if (ch === "}") braces -= 1;
      out += ch;
    }
  }
  return out + "}".repeat(braces);
}

/** Keys and paths: remove characters LaTeX cannot take there. */
export function safeKey(text: string): string {
  return text.trim().replace(/[\\{}%#~^$&,\s]+/g, "-");
}

export function safePath(text: string): string {
  return text.trim().replace(/[\\{}%#~^$&]+/g, "");
}

export function safeUrl(text: string): string {
  return text.trim().replace(/[\s\\{}]+/g, "").replace(/(%|#)/g, "\\$1");
}

export function readUrl(text: string): string {
  return text.replace(/\\([%#&_])/g, "$1");
}

// ---------------------------------------------------------------------------
// Layout
// ---------------------------------------------------------------------------

export function indent(text: string, by = "  "): string {
  return text
    .split("\n")
    .map((l) => (l.trim() ? by + l : l))
    .join("\n");
}

/** Remove the common indentation, ignoring blank lines. */
export function dedent(text: string): string {
  const lines = text.replace(/^(?:[ \t]*\n)+/, "").trimEnd().split("\n");
  const widths = lines.filter((l) => l.trim()).map((l) => /^[ \t]*/.exec(l)![0].length);
  const cut = widths.length ? Math.min(...widths) : 0;
  return lines.map((l) => l.slice(Math.min(cut, /^[ \t]*/.exec(l)![0].length))).join("\n");
}

/**
 * Compare source by meaning, ignoring layout. An element is only editable from
 * a form when rebuilding it gives back the same canonical text.
 */
export function canonical(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .replace(/([{}])%[ \t]*\n/g, "$1")
    .replace(/\n[ \t]*\n\s*/g, "¶")
    .replace(/\s+/g, " ")
    .replace(/¶+(?=\\(?:begin|end|item|centering|caption|label)\b)/g, " ")
    .replace(/ ?([{}[\]&=,;]|\\\\) ?/g, "$1")
    .replace(/\\\\(?=\\end\{)/g, "")
    .replace(/ (?=\\)/g, "")
    .replace(/(\}|\]|\\\\)¶/g, "$1")
    .trim();
}
