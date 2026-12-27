/** Finds elements in a document and plans the edits that insert or change them. */
import { bibEntries, elementById, ELEMENTS, readBibFields } from "./definitions.ts";
import { canonical, findEnvironments, maskSource, readGroup, unescapeText, type EnvSpan, type Span } from "./latex.ts";
import type { ElementDef, Need, ProjectContext, Values } from "./types.ts";

export interface TextEdit extends Span {
  text: string;
}

export interface FoundElement extends Span {
  def: ElementDef;
  /** Null when the source uses LaTeX the form cannot represent. */
  values: Values | null;
}

export const isBib = (path: string): boolean => /\.bib$/i.test(path);
export const isTex = (path: string): boolean => /\.(?:tex|ltx)$/i.test(path);

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

/** Read one block, accepting only values that rebuild to the same LaTeX. */
export function readElement(def: ElementDef, block: string): Values | null {
  const text = def.verbatim ? block.replace(/\r\n?/g, "\n") : dedentBlock(block);
  const result = def.parse?.(text);
  if (!result) return null;
  const wanted = canonical(text);
  const faithful = def.faithful ?? ((_: string, v: Values) => canonical(def.build(v)) === wanted);
  return (Array.isArray(result) ? result : [result]).find((v) => faithful(text, v)) ?? null;
}

/** The first line of a block starts at its own column; align the rest with it. */
function dedentBlock(block: string): string {
  const [first = "", ...rest] = block.replace(/\r\n?/g, "\n").split("\n");
  if (!rest.length) return first;
  const lastIndent = /^[ \t]*/.exec(rest[rest.length - 1]!)![0].length;
  return [first, ...rest.map((l) => l.slice(Math.min(lastIndent, /^[ \t]*/.exec(l)![0].length)))].join("\n");
}

const DEFS_BY_ENV = new Map<string, ElementDef[]>();
for (const def of ELEMENTS) {
  for (const env of def.envs ?? []) DEFS_BY_ENV.set(env, [...(DEFS_BY_ENV.get(env) ?? []), def]);
}

/** The innermost element around an offset. */
export function findElementAt(source: string, offset: number, path = "main.tex"): FoundElement | null {
  const inside = (x: Span) => x.start <= offset && offset <= x.end;
  if (isBib(path)) {
    const entry = bibEntries(source).find(inside);
    const def = elementById("reference")!;
    return entry
      ? { def, start: entry.start, end: entry.end, values: readElement(def, source.slice(entry.start, entry.end)) }
      : null;
  }
  const masked = maskSource(source);
  const envs = findEnvironments(masked);
  const found: Array<Span & { defs: ElementDef[] }> = [];
  for (const env of envs.filter(inside)) {
    let defs = DEFS_BY_ENV.get(env.name);
    if (!defs) continue;
    if (defs[0]!.innerEnvs?.includes(env.name)) {
      const parent = envs.find(
        (p) => p.start < env.start && p.end > env.end && (DEFS_BY_ENV.get(p.name) ?? []).includes(defs![0]!),
      );
      if (parent) continue;
      defs = [defs[0]!];
    }
    found.push({ start: env.start, end: env.end, defs });
  }
  for (const def of ELEMENTS) {
    for (const span of def.regions?.(masked, source) ?? []) if (inside(span)) found.push({ ...span, defs: [def] });
  }
  found.sort((a, b) => a.end - a.start - (b.end - b.start));
  const best = found[0];
  if (!best) return null;
  const block = source.slice(best.start, best.end);
  for (const def of best.defs) {
    const values = readElement(def, block);
    if (values) return { def, start: best.start, end: best.end, values };
  }
  return { def: best.defs[0]!, start: best.start, end: best.end, values: null };
}

/** The existing instance of an element that may appear only once. */
export function findSingle(source: string, def: ElementDef): Span | null {
  if (!def.single) return null;
  const masked = maskSource(source);
  if (def.regions) {
    const spans = def.regions(masked, source);
    // \maketitle on its own is not a title block.
    return spans.find((x) => def.id !== "title" || source.startsWith("\\title", x.start)) ?? null;
  }
  return findEnvironments(masked).find((e) => def.envs?.includes(e.name)) ?? null;
}

const CHAPTER_CLASSES = /\\documentclass(?:\[[^\]]*\])?\{(?:report|book|memoir|scrbook|scrreprt|extbook|extreport)\}/;

export function readProject(
  texts: Record<string, string>,
  images: string[],
  bibFiles: string[],
  lang: "en" | "fr",
): ProjectContext {
  const tex = Object.entries(texts).filter(([p]) => !isBib(p)).map(([, t]) => maskSource(t)).join("\n");
  const listingLabels = Object.values(texts).flatMap((t) =>
    [...t.matchAll(/\\begin\{lstlisting\}\[[^\n]*?label=\{([^{}]+)\}/g)].map((m) => m[1]!),
  );
  const labels = [...tex.matchAll(/\\label\s*\{([^{}]+)\}/g)].map((m) => m[1]!.trim());
  const citations = Object.entries(texts)
    .filter(([p]) => isBib(p))
    .flatMap(([, t]) =>
      bibEntries(t).map((e) => {
        const f = readBibFields(t.slice(e.start, e.end));
        const about = [f?.get("author")?.split(/\s+and\s+/)[0], f?.get("year"), f?.get("title")?.replace(/[{}]/g, "")];
        return { key: e.key, title: unescapeText(about.filter(Boolean).join(", ")) };
      }),
    );
  for (const m of tex.matchAll(/\\bibitem(?:\[[^\]]*\])?\s*\{([^{}]+)\}/g)) citations.push({ key: m[1]!.trim(), title: "" });
  const pkgs = loadedPackages(tex);
  return {
    labels: [...new Set([...labels, ...listingLabels])],
    citations: [...new Map(citations.map((c) => [c.key, c])).values()],
    images,
    bibFiles,
    hasChapters: CHAPTER_CLASSES.test(tex),
    stockClass: /^(?:article|report|book)$/.test(documentClass(tex)),
    hasNatbib: pkgs.has("natbib"),
    hasBiblatex: pkgs.has("biblatex"),
    hasHyperref: pkgs.has("hyperref"),
    hasCitations: /\\(?:[a-z]*cite[a-z]*)\s*[[{]/.test(tex.replace(/\\nocite/g, "")),
    lang,
  };
}

// ---------------------------------------------------------------------------
// Preamble
// ---------------------------------------------------------------------------

const IMPLIED: Record<string, string[]> = {
  mathtools: ["amsmath"],
  pgfplots: ["tikz", "graphicx", "xcolor"],
  tikz: ["graphicx", "xcolor"],
  biblatex: [],
  algpseudocodex: ["algpseudocode"],
};
const CLASS_PACKAGES: Record<string, string[]> = {
  beamer: ["amsmath", "amssymb", "amsthm", "graphicx", "hyperref", "xcolor"],
  acmart: ["amsmath", "amsthm", "graphicx", "hyperref", "natbib", "booktabs", "xcolor"],
  amsart: ["amsmath", "amsthm"],
  amsbook: ["amsmath", "amsthm"],
  llncs: ["amsthm"],
  svjour3: ["amsthm"],
};
/** Classes that already define theorem environments of their own. */
const THEOREM_CLASSES = ["beamer", "acmart", "llncs", "svjour3"];

function documentClass(masked: string): string {
  return /\\documentclass\s*(?:\[[^\]]*\])?\s*\{([^{}]+)\}/.exec(masked)?.[1]?.trim() ?? "";
}

function loadedPackages(masked: string): Set<string> {
  const out = new Set<string>(CLASS_PACKAGES[documentClass(masked)] ?? []);
  for (const m of masked.matchAll(/\\(?:usepackage|RequirePackage)\s*(?:\[[^\]]*\])?\s*\{([^{}]*)\}/g)) {
    for (const raw of m[1]!.split(",")) {
      const name = raw.trim();
      out.add(name);
      for (const extra of IMPLIED[name] ?? []) out.add(extra);
    }
  }
  return out;
}

export const hasPreamble = (source: string): boolean => /\\documentclass(?![a-zA-Z])/.test(maskSource(source));

const lineEnd = (source: string, at: number): number => {
  const n = source.indexOf("\n", at);
  const end = n < 0 ? source.length : n;
  return source[end - 1] === "\r" && end > at ? end - 1 : end;
};
const lineStart = (source: string, at: number): number => source.lastIndexOf("\n", at - 1) + 1;

/**
 * The edit that makes the preamble provide `needs`, or null if it already does.
 * `extra` is source loaded from elsewhere, such as an \input preamble.
 */
export function planPreamble(source: string, needs: Need[], extra = ""): TextEdit | null {
  const masked = maskSource(source);
  const start = masked.search(/\\documentclass(?![a-zA-Z])/);
  if (start < 0 || !needs.length) return null;
  const begin = masked.indexOf("\\begin{document}");
  const limit = begin < 0 ? masked.length : begin;
  const preamble = masked.slice(0, limit);
  const everything = `${preamble}\n${maskSource(extra)}`;
  const loaded = loadedPackages(everything);
  const cls = documentClass(preamble);

  const packages: string[] = [];
  const snippets: string[] = [];
  for (const need of needs) {
    if ("pkg" in need) {
      if (!loaded.has(need.pkg) && !packages.includes(need.pkg)) packages.push(need.pkg);
    } else if (!need.test.test(everything)) {
      const env = /^theorem:(.*)$/.exec(need.id)?.[1];
      snippets.push(
        env && THEOREM_CLASSES.includes(cls)
          ? `\\ifcsname ${env}\\endcsname\\else ${need.code.split("\n").pop()}\\fi`
          : need.code,
      );
    }
  }
  if (!packages.length && !snippets.length) return null;

  // After the last package, theorem or input line, so earlier options win.
  let at = start;
  for (const m of preamble.matchAll(/\\(?:documentclass|usepackage|RequirePackage|newtheorem|theoremstyle|pgfplotsset|input)(?![a-zA-Z])\*?/g)) {
    at = m.index + m[0].length;
    for (;;) {
      const next = at + /^\s*/.exec(source.slice(at))![0].length;
      const g = readGroup(source, next, "[", "]") ?? readGroup(source, next);
      if (!g || g.end > limit) break;
      at = g.end;
    }
  }
  at = Math.min(lineEnd(source, at), limit);
  const text = [...packages.map((p) => `\\usepackage{${p}}`), ...snippets].join("\n");
  return { start: at, end: at, text: `\n${text}${at === limit && begin >= 0 ? "\n" : ""}` };
}

// ---------------------------------------------------------------------------
// Inserting
// ---------------------------------------------------------------------------

const MATH_ENVS = /^(?:equation|align|gather|multline|flalign|alignat|eqnarray|displaymath|math|split|aligned|cases|array|[pbBvV]?matrix)\*?$/;
/** Environments that other elements cannot be placed into. */
const CLOSED_ENVS =
  /^(?:table|figure|tabular|tabularx|longtable|algorithm|algorithmic|tikzpicture|axis|lstlisting|verbatim|minted|thebibliography)\*?$/;

function mathSpans(masked: string, envs: EnvSpan[]): Span[] {
  return [
    ...envs.filter((e) => MATH_ENVS.test(e.name)),
    ...[...masked.matchAll(/(?<!\\)\\\[[\s\S]*?\\\]|(?<!\\)\\\([\s\S]*?\\\)|(?<!\\)\$\$[\s\S]*?\$\$|(?<![\\$])\$(?!\$)(?:\\.|[^$\\\n]|\n(?!\s*\n))+\$/g)].map((m) => ({
      start: m.index,
      end: m.index + m[0].length,
    })),
  ];
}

export interface InsertPlan {
  edits: TextEdit[];
  /** Index in `edits` of the element, and where its source begins inside that edit's text. */
  main: number;
  lead: number;
  /** 1-based line the element lands on, in the current document. */
  line: number;
}

function reindent(def: ElementDef, text: string, by: string): string {
  if (def.verbatim || !by) return text;
  return text
    .split("\n")
    .map((l, i) => (i && l.trim() ? by + l : l))
    .join("\n");
}

const lineOf = (source: string, at: number): number => source.slice(0, at).split("\n").length;

export function planInsert(source: string, selection: Span, def: ElementDef, values: Values, path = "main.tex"): InsertPlan {
  const built = def.build(values);
  if (def.placement === "bib" || isBib(path)) {
    const entry = bibEntries(source).find((e) => selection.end > e.start && selection.end < e.end);
    const at = entry ? entry.end : source.trimEnd().length;
    const lead = source.slice(0, at).trim() ? "\n\n" : "";
    return {
      edits: [{ start: at, end: entry ? at : source.length, text: `${lead}${built}\n` }],
      main: 0,
      lead: lead.length,
      line: lineOf(source, at) + (lead ? 2 : 0),
    };
  }

  const masked = maskSource(source);
  const envs = findEnvironments(masked);
  const begin = /\\begin\{document\}/.exec(masked);
  const bodyStart = begin ? begin.index + begin[0].length : 0;
  const endAt = masked.indexOf("\\end{document}", bodyStart);
  const bodyEnd = endAt < 0 ? source.length : endAt;
  const inBody = !hasPreamble(source) || (selection.start >= bodyStart && selection.end <= bodyEnd && Boolean(begin));
  const plan = (start: number, end: number, before: string, text: string, after: string): InsertPlan => ({
    edits: [{ start, end, text: before + text + after }],
    main: 0,
    lead: before.length,
    line: lineOf(source, start) + before.split("\n").length - 1,
  });

  /** On its own lines, separated from what surrounds it. */
  const between = (at: number, gap: "\n" | "\n\n", text: string): InsertPlan => {
    const head = source.slice(0, at);
    const tail = source.slice(at);
    const from = head.trimEnd().length;
    const until = at + /^\s*/.exec(tail)![0].length;
    const atEnd = until >= source.length;
    const nextIndent = /[ \t]*$/.exec(source.slice(at, until))![0];
    return plan(from, until, from ? gap : "", text, atEnd ? "\n" : gap + nextIndent);
  };

  // Fixed places in the document.
  if (begin && def.placement === "top") return between(bodyStart, "\n", built);
  if (begin && def.placement === "front") {
    let at = bodyStart;
    const make = masked.indexOf("\\maketitle", bodyStart);
    if (make >= 0) at = make + "\\maketitle".length;
    const abstract = envs.find((e) => e.name === "abstract" && e.start >= bodyStart);
    if (abstract && abstract.start >= at) at = abstract.end;
    return between(at, "\n\n", built);
  }
  if (begin && (def.placement === "end" || (!inBody && def.placement !== "inline"))) {
    const wrapped = def.placement === "math" ? displayMath(def, built) : { text: built, lead: 0 };
    let at = bodyEnd;
    if (def.placement !== "end") {
      // Content belongs before the bibliography, not after it.
      const bib = masked.slice(bodyStart).search(/\\(?:nocite|bibliographystyle|bibliography|printbibliography)(?![a-zA-Z])|\\begin\{thebibliography\}/);
      if (bib >= 0) at = bodyStart + bib;
    }
    const p = between(at, "\n\n", wrapped.text);
    p.lead += wrapped.lead;
    return p;
  }

  const inMath = mathSpans(masked, envs).find((m) => m.start < selection.end && m.end > selection.end);
  const useSelection = def.usesSelection && selection.end > selection.start && inBody;

  if (def.placement === "inline") {
    let at = selection;
    if (!inBody) {
      const end = source.slice(0, bodyEnd).trimEnd().length;
      at = { start: end, end };
    } else if (!useSelection) {
      at = { start: selection.end, end: selection.end };
    }
    // Keep a word and a following reference apart.
    const space = !useSelection && !["footnote"].includes(def.id) && /[\p{L}\p{N},;:.]/u.test(source[at.start - 1] ?? "") ? " " : "";
    return plan(at.start, at.end, space, built, "");
  }
  if (def.placement === "math" && inMath) return plan(selection.end, selection.end, "", built, "");

  if (useSelection) {
    const by = /^[ \t]*/.exec(source.slice(lineStart(source, selection.start)))![0];
    const headBlank = !source.slice(lineStart(source, selection.start), selection.start).trim();
    const tailBlank = !source.slice(selection.end, lineEnd(source, selection.end)).trim();
    return plan(
      selection.start,
      selection.end,
      headBlank ? "" : `\n\n${by}`,
      reindent(def, built, by),
      tailBlank ? "" : `\n\n${by}`,
    );
  }

  // On its own lines after the cursor's line, outside anything it would break.
  const display = def.placement === "display" || def.placement === "math";
  let at = lineEnd(source, selection.end);
  const closed = [...envs.filter((e) => CLOSED_ENVS.test(e.name) || MATH_ENVS.test(e.name)), ...mathSpans(masked, [])];
  const settle = () => {
    for (let moved = true; moved; ) {
      moved = false;
      for (const e of closed) {
        if (e.start < at && e.end > at) {
          at = lineEnd(source, e.end);
          moved = true;
        }
      }
    }
  };
  settle();
  if (begin) {
    const make = masked.indexOf("\\maketitle", bodyStart);
    if (make > at) at = lineEnd(source, make);
    else if (at < bodyStart) at = lineEnd(source, bodyStart);
  }
  const by = /^[ \t]*/.exec(source.slice(lineStart(source, at)))![0];
  if (!display && source.slice(lineStart(source, at), at).trim() && !/\\(?:begin|end)\s*\{[^{}]*\}\s*$/.test(source.slice(lineStart(source, at), at))) {
    // Finish the paragraph instead of splitting it.
    for (;;) {
      const next = at + /^\r?\n?/.exec(source.slice(at))![0].length;
      if (next === at || next >= bodyEnd) break;
      const line = masked.slice(next, lineEnd(source, next));
      if (!line.trim() || /^\s*(?:\\(?:begin|end|item|part|chapter|(?:sub)*section|paragraph|bibliography)|\\\[)/.test(line)) break;
      at = lineEnd(source, next);
    }
    settle();
  }
  const wrapped = def.placement === "math" ? displayMath(def, built) : { text: built, lead: 0 };
  const text = reindent(def, wrapped.text, by);
  const blankLine = !source.slice(lineStart(source, at), at).trim();
  const from = blankLine ? lineStart(source, at) : at;
  const nextLine = source.slice(at).replace(/^\r?\n/, "").split("\n")[0] ?? "";
  const prevLine = blankLine ? (source.slice(0, Math.max(0, from - 1)).split("\n").pop() ?? "") : "x";
  const opened = /\\begin\s*\{[^{}]*\}(?:\[[^\]]*\])?\s*$/.test(source.slice(lineStart(source, at), at));
  const before = blankLine ? (display || !prevLine.trim() ? "" : "\n") : display || opened ? "\n" : "\n\n";
  const after = nextLine.trim() && !display && !/^\s*\\end\s*\{/.test(nextLine) ? "\n" : "";
  const result = plan(from, at, before + (from === lineStart(source, at) && !before ? by : before ? by : ""), text, after);
  // The canonical block starts after any "\[" and lead-in.
  if (wrapped.lead) result.lead += reindent(def, wrapped.text.slice(0, wrapped.lead), by).length;
  return result;
}

function displayMath(def: ElementDef, built: string): { text: string; lead: number } {
  const lead = `\\[\n  ${def.mathLead ?? ""}`;
  return { text: `${lead}${built.split("\n").join("\n  ")}\n\\]`, lead: lead.length };
}

/** Rewrite an existing element in place. */
export function planUpdate(source: string, span: Span, def: ElementDef, values: Values): TextEdit {
  const start = lineStart(source, span.start);
  const by = /^[ \t]*/.exec(source.slice(start, span.start))![0];
  return { start: span.start, end: span.end, text: reindent(def, def.build(values), by) };
}

/** Apply edits given in any order; used by tests and for files that are not open. */
export function applyEdits(source: string, edits: TextEdit[]): string {
  return [...edits]
    .sort((a, b) => b.start - a.start)
    .reduce((text, e) => text.slice(0, e.start) + e.text + text.slice(e.end), source);
}

/** Make a default label unique within the project. */
export function freshLabel(label: string, taken: string[]): string {
  if (!label || !taken.includes(label)) return label;
  let n = 2;
  while (taken.includes(`${label}-${n}`)) n += 1;
  return `${label}-${n}`;
}


/** Match the document's line endings and work out where the planned element will start. */
export function resolvePlan(source: string, plan: InsertPlan, more: TextEdit[] = []): { edits: TextEdit[]; start: number } {
  const crlf = source.includes("\r\n");
  const eol = (text: string) => (crlf ? text.replace(/\r?\n/g, "\r\n") : text);
  const main = plan.edits[plan.main]!;
  const edits = [...plan.edits, ...more].map((e) => ({ ...e, text: eol(e.text) }));
  const shift = more.filter((e) => e.end <= main.start).reduce((n, e) => n + eol(e.text).length - (e.end - e.start), 0);
  return { edits, start: main.start + shift + eol(main.text.slice(0, plan.lead)).length };
}

export const withEol = (source: string, edit: TextEdit): TextEdit =>
  source.includes("\r\n") ? { ...edit, text: edit.text.replace(/\r?\n/g, "\r\n") } : edit;

/** Remove an element together with the blank lines it leaves behind. */
export function planRemove(source: string, span: Span): TextEdit {
  const alone =
    !source.slice(lineStart(source, span.start), span.start).trim() &&
    !source.slice(span.end, lineEnd(source, span.end)).trim();
  if (!alone) return { ...span, text: "" };
  const start = lineStart(source, span.start);
  let end = span.end;
  const next = /^[ \t]*(?:\r?\n[ \t]*(?=\r?\n))*(?:\r?\n)?/.exec(source.slice(end))![0];
  end += next.length;
  return { start, end, text: "" };
}
