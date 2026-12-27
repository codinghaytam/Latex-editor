import {
  dedent,
  escapeText,
  findEnvironments,
  indent,
  maskSource,
  parseEnv,
  readGroup,
  readUrl,
  safeKey,
  safeMath,
  safePath,
  safeUrl,
  skipSpace,
  splitTopLevel,
  takeCommand,
  unescapeText,
  type Span,
} from "./latex.ts";
import type { ElementDef, Need, Option, Values } from "./types.ts";

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

const s = (x: unknown): string => (x == null ? "" : String(x));
const lines = (...parts: Array<string | false | null | undefined>): string =>
  parts.filter((p): p is string => typeof p === "string" && p !== "").join("\n");
const opts = (pairs: Array<[string, string]>): Option[] => pairs.map(([value, label]) => ({ value, label }));

/** Text that follows `\\` or `\item`, where a leading bracket would be read as an option. */
const afterBreak = (text: string): string => {
  const out = escapeText(text).trim();
  return /^[[*]/.test(out) ? `{${out[0]}}${out.slice(1)}` : out;
};
const readAfterBreak = (text: string): string => unescapeText(text.trim().replace(/^\{([[*])\}/, "$1"));

/** Like `dedent`, for text whose first line follows a command. */
const dedentRest = (text: string): string => {
  const at = text.indexOf("\n");
  if (at < 0) return text;
  const blank = /^(?:[ \t]*\n)+/.test(text.slice(at + 1)) ? "\n" : "";
  return `${text.slice(0, at)}\n${blank}${dedent(text.slice(at + 1))}`.trimEnd();
};
const prose = (text: unknown): string => escapeText(s(text)).trim();
const readProse = (text: string): string => unescapeText(dedent(text).trim());
/** Cells must not contain separators of their own, except inside nested environments. */
const unsplit = (text: string, separator: "&" | "\\\\"): string =>
  splitTopLevel(text, separator).join(separator === "&" ? "" : " ");
const mathCell = (text: unknown): string => unsplit(unsplit(safeMath(s(text)), "&"), "\\\\").trim();
const textCell = (text: string, first: boolean): string => unsplit(first ? afterBreak(text) : prose(text), "\\\\").trim();

const labelLine = (label: unknown): string => (safeKey(s(label)) ? `\\label{${safeKey(s(label))}}` : "");

/** Spans of `\name*[..]{..}` for the given commands; the number is how many arguments each takes. */
function commandSpans(masked: string, source: string, arity: Record<string, number>): Array<Span & { name: string }> {
  const re = new RegExp(`\\\\(${Object.keys(arity).join("|")})(?![a-zA-Z])\\*?`, "g");
  const out: Array<Span & { name: string }> = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(masked)) !== null) {
    let end = re.lastIndex;
    for (let g = readGroup(source, end, "[", "]"); g; g = readGroup(source, end, "[", "]")) end = g.end;
    let complete = true;
    for (let i = 0; i < arity[m[1]!]!; i += 1) {
      const g = readGroup(source, end);
      if (!g) {
        complete = false;
        break;
      }
      end = g.end;
    }
    if (complete) out.push({ name: m[1]!, start: m.index, end });
  }
  return out;
}

/** Merge neighbouring spans that have nothing but whitespace between them. */
function joinAdjacent<T extends Span>(source: string, spans: T[]): Span[] {
  const out: Span[] = [];
  for (const span of spans) {
    const last = out[out.length - 1];
    if (last && span.start >= last.end && !source.slice(last.end, span.start).trim()) last.end = span.end;
    else out.push({ start: span.start, end: span.end });
  }
  return out;
}

const PLACEMENTS = opts([
  ["htbp", "Automatic"],
  ["h", "Here if possible"],
  ["t", "Top of a page"],
  ["b", "Bottom of a page"],
  ["p", "Separate page"],
  ["", "Document default"],
]);

const placementField = {
  key: "placement",
  label: "Position on page",
  kind: "select" as const,
  options: (v: Values) =>
    PLACEMENTS.some((o) => o.value === s(v.placement))
      ? PLACEMENTS
      : [...PLACEMENTS, { value: s(v.placement), label: s(v.placement) }],
};
const wideField = {
  key: "wide",
  label: "Span both columns",
  kind: "toggle" as const,
  hint: "For two-column papers",
};

interface FloatParts {
  placement: string;
  wide: boolean;
  centered: boolean;
  caption: string;
  label: string;
  captionTop: boolean;
  rest: string;
}

function readFloat(block: string, name: string): FloatParts | null {
  const env = parseEnv(block);
  if (!env || (env.name !== name && env.name !== `${name}*`)) return null;
  let body = env.body;
  const centered = /^\s*\\centering(?![a-zA-Z])/.test(body);
  if (centered) body = body.replace(/^\s*\\centering(?![a-zA-Z])/, "");
  const label = takeCommand(body, "label");
  if (label) body = label.rest;
  const caption = takeCommand(body, "caption");
  if (caption?.opt != null) return null;
  const captionTop = caption ? !body.slice(0, caption.index).trim() : name === "table";
  if (caption) body = caption.rest;
  return {
    placement: env.opt ?? "",
    wide: env.name.endsWith("*"),
    centered,
    caption: caption ? unescapeText(caption.arg.trim()) : "",
    label: label?.arg ?? "",
    captionTop,
    rest: body.trim(),
  };
}

function writeFloat(name: string, v: Values, content: string): string {
  const env = v.wide ? `${name}*` : name;
  const caption = prose(v.caption);
  const captionLines = lines(caption && `\\caption{${caption}}`, labelLine(v.label));
  return lines(
    `\\begin{${env}}${v.placement ? `[${s(v.placement)}]` : ""}`,
    indent(lines(v.centered !== false && "\\centering", v.captionTop && captionLines, content, !v.captionTop && captionLines)),
    `\\end{${env}}`,
  );
}

// ---------------------------------------------------------------------------
// Tables
// ---------------------------------------------------------------------------

const TABLE_STYLES = opts([
  ["booktabs", "Publication (three rules)"],
  ["lines", "Horizontal lines"],
  ["grid", "Full grid"],
  ["plain", "No lines"],
]);

function writeTabular(v: Values): string {
  const cells = v.cells as string[][];
  const aligns = v.aligns as string[];
  const style = s(v.style);
  const edge = v.trimEdges ? "@{}" : "";
  const spec = style === "grid" ? `|${aligns.join("|")}|` : edge + aligns.join("") + edge;
  const rule = style === "booktabs" ? ["\\toprule", "\\midrule", "\\bottomrule"] : style === "plain" ? ["", "", ""] : ["\\hline", "\\hline", "\\hline"];
  const out: string[] = [];
  cells.forEach((row, i) => {
    if (i === 0 && rule[0]) out.push(rule[0]);
    out.push(`${row.map((c, j) => textCell(c, j === 0)).join(" & ")} \\\\`.trimStart());
    const last = i === cells.length - 1;
    if (last ? rule[2] : (style === "grid" || (i === 0 && v.header)) && rule[1]) out.push(last ? rule[2]! : rule[1]!);
  });
  const body = `\\begin{tabular}{${spec}}\n${indent(out.join("\n"))}\n\\end{tabular}`;
  return v.fit ? `\\resizebox{\\linewidth}{!}{${body}}` : body;
}

function readColumns(spec: string): { aligns: string[]; trimEdges: boolean } | null {
  let text = spec.replace(/\s+/g, "");
  const trimEdges = text.startsWith("@{}") && text.endsWith("@{}") && text.length > 5;
  if (trimEdges) text = text.slice(3, -3);
  const aligns: string[] = [];
  let i = 0;
  while (i < text.length) {
    const ch = text[i]!;
    if (ch === "|") {
      i += 1;
    } else if ("lcr".includes(ch)) {
      aligns.push(ch);
      i += 1;
    } else if ("pmb".includes(ch)) {
      const width = readGroup(text, i + 1);
      if (!width) return null;
      aligns.push(`${ch}{${width.value}}`);
      i = width.end;
    } else {
      return null;
    }
  }
  return aligns.length ? { aligns, trimEdges } : null;
}

function readTabular(source: string): Values[] | null {
  let block = source.trim();
  let fit = false;
  const scaled = /^\\resizebox\{\\(?:linewidth|textwidth|columnwidth)\}\{!\}/.exec(block);
  if (scaled) {
    const inner = readGroup(block, scaled[0].length);
    if (!inner || inner.end !== block.length) return null;
    block = inner.value.replace(/^%[ \t]*\n/, "").trim();
    fit = true;
  }
  const env = parseEnv(block, 1);
  if (!env || env.name !== "tabular" || env.opt != null) return null;
  const columns = readColumns(env.args[0]!);
  if (!columns) return null;
  const rows = splitTopLevel(env.body, "\\\\").map((r) =>
    r.replace(/^(?:\s*\\(?:toprule|midrule|bottomrule|hline)(?![a-zA-Z]))+/, "").trim(),
  );
  if (rows.length > 1 && !rows[rows.length - 1]) rows.pop();
  const cells = rows.map((r) => splitTopLevel(r, "&").map((c, j) => (j === 0 ? readAfterBreak(c) : unescapeText(c.trim()))));
  if (cells.some((r) => r.length !== columns.aligns.length)) return null;
  // Partial rules, spacing and merged cells have no place in the grid.
  if (rows.some((r) => /^\\(?:cmidrule|cline|hhline|addlinespace|specialrule|morecmidrules|rowcolor|noalign|(?:top|mid|bottom)rule|hline)(?![a-zA-Z])/.test(r))) {
    return null;
  }
  const base = { cells, ...columns, fit };
  return TABLE_STYLES.flatMap(({ value: style }) => [
    { ...base, style, header: true },
    { ...base, style, header: false },
  ]);
}

const table: ElementDef = {
  id: "table",
  name: "Table",
  group: "Tables and figures",
  summary: "Rows and columns with a caption",
  keywords: "tabular grid data tableau booktabs rows columns",
  placement: "block",
  envs: ["table", "table*", "tabular"],
  innerEnvs: ["tabular"],
  fields: [
    {
      key: "cells",
      label: "Contents",
      kind: "grid",
      alignKey: "aligns",
      maxColumns: 20,
      hint: "Paste cells straight from a spreadsheet",
    },
    { key: "style", label: "Style", kind: "select", options: TABLE_STYLES },
    { key: "header", label: "First row is a header", kind: "toggle", when: (v) => v.style === "booktabs" || v.style === "lines" },
    { key: "fit", label: "Scale to page width", kind: "toggle", hint: "For tables that are too wide" },
    { key: "float", label: "Numbered, with a caption", kind: "toggle" },
    { key: "caption", label: "Caption", kind: "text", when: (v) => v.float },
    {
      key: "captionTop",
      label: "Caption above the table",
      kind: "toggle",
      when: (v) => v.float,
    },
    { key: "label", label: "Label", kind: "label", when: (v) => v.float },
    { ...placementField, when: (v) => v.float },
    { ...wideField, when: (v) => v.float },
  ],
  defaults: () => ({
    cells: [
      ["Column 1", "Column 2", "Column 3"],
      ["", "", ""],
      ["", "", ""],
    ],
    aligns: ["l", "c", "c"],
    trimEdges: false,
    style: "booktabs",
    header: true,
    fit: false,
    float: true,
    caption: "Table caption",
    captionTop: true,
    label: "tab:my-table",
    placement: "htbp",
    wide: false,
    centered: true,
  }),
  build: (v) => (v.float ? writeFloat("table", v, writeTabular(v)) : writeTabular(v)),
  parse: (block) => {
    if (block.startsWith("\\begin{tabular}")) {
      return (
        readTabular(block)?.map((v) => ({
          ...v,
          float: false,
          caption: "",
          captionTop: true,
          label: "",
          placement: "htbp",
          wide: false,
          centered: true,
        })) ?? null
      );
    }
    const float = readFloat(block, "table");
    if (!float) return null;
    const { rest, ...frame } = float;
    return readTabular(rest)?.map((v) => ({ ...v, ...frame, float: true })) ?? null;
  },
  needs: (v, ctx) => [
    // Gives a caption above the table room to breathe; journal classes do their own.
    ...(v.float && v.captionTop && ctx.stockClass ? [{ pkg: "caption" }] : []),
    ...(v.style === "booktabs" ? [{ pkg: "booktabs" }] : []),
    ...(v.fit ? [{ pkg: "graphicx" }] : []),
  ],
};

// ---------------------------------------------------------------------------
// Figures
// ---------------------------------------------------------------------------

/** Ships with TeX Live; lets a figure compile before an image is chosen. */
export const PLACEHOLDER_IMAGE = "example-image";

const writeImage = (file: unknown, options: string): string =>
  `\\includegraphics${options ? `[${options}]` : ""}{${safePath(s(file)) || PLACEHOLDER_IMAGE}}`;
const readImageName = (name: string): string => (name.trim() === PLACEHOLDER_IMAGE ? "" : name.trim());

const figure: ElementDef = {
  id: "figure",
  name: "Figure",
  group: "Tables and figures",
  summary: "An image with a caption",
  keywords: "image picture photo graphics includegraphics illustration",
  placement: "block",
  envs: ["figure", "figure*"],
  fields: [
    { key: "file", label: "Image", kind: "image" },
    {
      key: "width",
      label: "Width",
      kind: "number",
      min: 5,
      max: 100,
      step: 5,
      suffix: "% of text",
      optional: "Original size",
    },
    { key: "caption", label: "Caption", kind: "text" },
    { key: "label", label: "Label", kind: "label" },
    placementField,
    { key: "captionTop", label: "Caption above the image", kind: "toggle" },
    wideField,
  ],
  defaults: () => ({
    file: "",
    width: 80,
    unit: "linewidth",
    caption: "Figure caption",
    label: "fig:my-figure",
    placement: "htbp",
    captionTop: false,
    wide: false,
    centered: true,
  }),
  build: (v) => {
    const width = Number(v.width) || 0;
    const size = width ? `width=${width === 100 ? "" : width / 100}\\${s(v.unit) || "linewidth"}` : "";
    return writeFloat("figure", v, writeImage(v.file, size));
  },
  parse: (block) => {
    const float = readFloat(block, "figure");
    if (!float) return null;
    const { rest, ...frame } = float;
    const image = takeCommand(rest, "includegraphics");
    if (!image || image.rest.trim()) return null;
    const size = /^\s*width\s*=\s*(\d*\.?\d*)\s*\\(linewidth|textwidth|columnwidth)\s*$/.exec(image.opt ?? "");
    if (image.opt && !size) return null;
    return {
      ...frame,
      file: readImageName(image.arg),
      width: size ? Math.round((size[1] ? Number(size[1]) : 1) * 1000) / 10 : "",
      unit: size?.[2] ?? "linewidth",
    };
  },
  needs: () => [{ pkg: "graphicx" }],
};

const subfigures: ElementDef = {
  id: "subfigures",
  name: "Figure group",
  group: "Tables and figures",
  summary: "Several images side by side, each captioned",
  keywords: "subfigure subcaption panels images side by side multiple",
  placement: "block",
  envs: ["figure", "figure*"],
  fields: [
    {
      key: "images",
      label: "Images",
      kind: "records",
      item: "image",
      columns: [
        { key: "file", label: "Image", kind: "image" },
        { key: "caption", label: "Caption", kind: "text" },
        { key: "label", label: "Label", kind: "text", mono: true },
      ],
      blank: { file: "", caption: "", label: "" },
    },
    { key: "columns", label: "Images per row", kind: "number", min: 1, max: 4 },
    { key: "caption", label: "Overall caption", kind: "text" },
    { key: "label", label: "Label", kind: "label" },
    placementField,
    wideField,
  ],
  defaults: () => ({
    images: [
      { file: "", caption: "First image", label: "" },
      { file: "", caption: "Second image", label: "" },
    ],
    columns: 2,
    caption: "Figure caption",
    label: "fig:my-group",
    placement: "htbp",
    captionTop: false,
    wide: false,
    centered: true,
  }),
  build: (v) => {
    const perRow = Math.min(4, Math.max(1, Number(v.columns) || 1));
    const width = Math.floor(96 / perRow) / 100;
    const images = v.images as Values[];
    const content = images
      .map((img, i) => {
        const caption = prose(img.caption);
        const block = lines(
          `\\begin{subfigure}[b]{${width}\\linewidth}`,
          indent(lines("\\centering", writeImage(img.file, "width=\\linewidth"), `\\caption{${caption}}`, labelLine(img.label))),
          "\\end{subfigure}",
        );
        if (i === images.length - 1) return block;
        return `${block}${(i + 1) % perRow === 0 ? "\n\\par\\medskip" : "\\hfill"}`;
      })
      .join("\n");
    return writeFloat("figure", v, content);
  },
  parse: (block) => {
    const float = readFloat(block, "figure");
    if (!float) return null;
    const { rest, ...frame } = float;
    const spans = findEnvironments(maskSource(rest)).filter((e) => e.name === "subfigure" && e.depth === 0);
    if (!spans.length) return null;
    const images: Values[] = [];
    for (const span of spans) {
      const env = parseEnv(rest.slice(span.start, span.end), 1);
      if (!env) return null;
      const label = takeCommand(env.body, "label");
      const caption = takeCommand(label?.rest ?? env.body, "caption");
      const image = takeCommand(env.body, "includegraphics");
      if (!image || !caption) return null;
      images.push({ file: readImageName(image.arg), caption: unescapeText(caption.arg.trim()), label: label?.arg ?? "" });
    }
    const breakAt = spans.findIndex((sp, i) => /\\par/.test(rest.slice(sp.end, spans[i + 1]?.start ?? sp.end)));
    const counts = breakAt >= 0 ? [breakAt + 1] : [1, 2, 3, 4].filter((n) => n >= images.length || images.length === 1);
    return counts.map((columns) => ({ ...frame, images, columns }));
  },
  needs: () => [{ pkg: "graphicx" }, { pkg: "subcaption" }],
};

const plotName = (x: unknown): string => s(x).replace(/[,(){}[\]\\%#&_$;=]+/g, " ").replace(/\s+/g, " ").trim();
const isNumber = (x: unknown): boolean => /^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(s(x).trim());

const plot: ElementDef = {
  id: "plot",
  name: "Chart",
  group: "Tables and figures",
  summary: "Line, bar or scatter chart drawn from your data",
  keywords: "plot graph pgfplots bar line scatter curve data courbe",
  placement: "block",
  envs: ["figure", "figure*"],
  fields: [
    {
      key: "type",
      label: "Type",
      kind: "select",
      options: opts([
        ["line", "Line"],
        ["bar", "Bar"],
        ["scatter", "Scatter"],
      ]),
    },
    {
      key: "cells",
      label: "Data",
      kind: "grid",
      maxColumns: 9,
      minColumns: 2,
      columnLabel: "Columns",
      hint: "First row: x-axis name, then one name per series",
    },
    { key: "ylabel", label: "Y-axis name", kind: "text" },
    { key: "width", label: "Width", kind: "number", min: 30, max: 100, step: 5, suffix: "% of text" },
    { key: "grid", label: "Grid lines", kind: "toggle" },
    { key: "caption", label: "Caption", kind: "text" },
    { key: "label", label: "Label", kind: "label" },
    placementField,
    wideField,
  ],
  defaults: () => ({
    type: "line",
    cells: [
      ["x", "Series 1"],
      ["1", "2"],
      ["2", "3"],
      ["3", "5"],
    ],
    ylabel: "y",
    width: 80,
    grid: true,
    caption: "Chart caption",
    label: "fig:my-chart",
    placement: "htbp",
    captionTop: false,
    wide: false,
    centered: true,
  }),
  build: (v) => {
    const [head = [], ...typed] = v.cells as string[][];
    // A row with data but no x value takes its row number, so nothing pasted is lost.
    const rows = typed.map((r, i) => (!s(r[0]).trim() && r.slice(1).some(isNumber) ? [String(i + 1), ...r.slice(1)] : r));
    const bar = v.type === "bar";
    const usable = rows.filter((r) => (bar ? plotName(r[0]) : isNumber(r[0])));
    const names = [...new Set(usable.map((r) => plotName(r[0])))];
    const series = head.slice(1).map((name, i) => ({
      name: prose(name),
      points: usable
        .filter((r) => isNumber(r[i + 1]))
        .map((r) => `(${bar ? plotName(r[0]) : s(r[0]).trim()},${s(r[i + 1]).trim()})`),
    }));
    const legend = series.some((x) => x.name);
    const options = [
      bar && "ybar",
      v.type === "scatter" && "only marks",
      `width=${(Number(v.width) || 80) / 100}\\linewidth`,
      `xlabel={${prose(head[0])}}`,
      `ylabel={${prose(v.ylabel)}}`,
      bar && names.length > 0 && `symbolic x coords={${names.join(",")}}`,
      bar && names.length > 0 && "xtick=data",
      bar && "ymin=0",
      bar && names.length > 1 && "enlarge x limits=0.2",
      v.grid && "grid=major",
      legend && "legend style={at={(0.5,-0.25)}, anchor=north, legend columns=-1}",
    ];
    const content = lines(
      "\\begin{tikzpicture}",
      `  \\begin{axis}[\n${options
        .filter(Boolean)
        .map((o) => `    ${o},`)
        .join("\n")}\n  ]`,
      ...series.map((x) =>
        lines(`    \\addplot coordinates {${x.points.join(" ")}};`, legend && `    \\addlegendentry{${x.name}}`),
      ),
      "  \\end{axis}",
      "\\end{tikzpicture}",
    );
    return writeFloat("figure", v, content);
  },
  parse: (block) => {
    const float = readFloat(block, "figure");
    if (!float) return null;
    const { rest, ...frame } = float;
    const picture = parseEnv(rest);
    if (!picture || picture.name !== "tikzpicture") return null;
    const axis = parseEnv(picture.body.trim());
    if (!axis || axis.name !== "axis") return null;
    const options = new Map(
      splitTopLevel(axis.opt ?? "", ",").map((o) => {
        const eq = o.indexOf("=");
        const raw = eq < 0 ? "" : o.slice(eq + 1).trim();
        return [(eq < 0 ? o : o.slice(0, eq)).trim(), raw.replace(/^\{([\s\S]*)\}$/, "$1")] as const;
      }),
    );
    const width = /^(\d*\.?\d+)\\linewidth$/.exec(options.get("width") ?? "");
    if (!width) return null;
    const series: Array<{ name: string; points: Map<string, string> }> = [];
    const re = /\\addplot coordinates \{([^{}]*)\};(?:\s*\\addlegendentry(?=\{))?/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(axis.body)) !== null) {
      const name = readGroup(axis.body, re.lastIndex);
      const points = new Map([...m[1]!.matchAll(/\(([^,()]*),([^,()]*)\)/g)].map((p) => [p[1]!, p[2]!]));
      series.push({ name: name ? unescapeText(name.value) : "", points });
    }
    if (!series.length) return null;
    const xs = [...new Set(series.flatMap((x) => [...x.points.keys()]))];
    return {
      ...frame,
      type: options.has("ybar") ? "bar" : options.has("only marks") ? "scatter" : "line",
      cells: [
        [unescapeText(options.get("xlabel") ?? ""), ...series.map((x) => x.name)],
        ...xs.map((x) => [x, ...series.map((y) => y.points.get(x) ?? "")]),
      ],
      ylabel: unescapeText(options.get("ylabel") ?? ""),
      width: Math.round(Number(width[1]) * 100),
      grid: options.has("grid"),
    };
  },
  needs: () => [
    { pkg: "pgfplots" },
    { id: "pgfplots-compat", test: /\\pgfplotsset\s*\{[^}]*compat/, code: "\\pgfplotsset{compat=newest}" },
  ],
};

// ---------------------------------------------------------------------------
// Structure
// ---------------------------------------------------------------------------

const TITLE_COMMANDS = { title: 1, author: 1, date: 1, maketitle: 0 };

const title: ElementDef = {
  id: "title",
  name: "Title and authors",
  group: "Structure",
  summary: "Title, authors with affiliations, date",
  keywords: "maketitle author affiliation date titre auteur",
  placement: "top",
  single: true,
  regions: (masked, source) => joinAdjacent(source, commandSpans(masked, source, TITLE_COMMANDS)),
  fields: [
    { key: "title", label: "Title", kind: "text" },
    {
      key: "authors",
      label: "Authors",
      kind: "records",
      item: "author",
      columns: [
        { key: "name", label: "Name", kind: "text" },
        { key: "affiliation", label: "Affiliation", kind: "text" },
        { key: "email", label: "Email", kind: "text" },
      ],
      blank: { name: "", affiliation: "", email: "" },
    },
    { key: "date", label: "Date", kind: "text", hint: "\\today prints the current date; leave empty for none" },
  ],
  defaults: () => ({
    title: "Paper title",
    authors: [{ name: "Author name", affiliation: "", email: "" }],
    date: "\\today",
    hasDate: true,
    maketitle: true,
  }),
  build: (v) => {
    const authors = (v.authors as Values[]).map((a) =>
      [prose(a.name), prose(a.affiliation), s(a.email).trim() && `\\texttt{${prose(a.email)}}`].filter(Boolean).join(" \\\\ "),
    );
    return lines(
      `\\title{${prose(v.title)}}`,
      `\\author{${authors.join("\n  \\and\n  ")}}`,
      (v.hasDate || s(v.date) !== "") && `\\date{${prose(v.date)}}`,
      v.maketitle && "\\maketitle",
    );
  },
  parse: (block) => {
    const heading = takeCommand(block, "title");
    const author = heading && takeCommand(heading.rest, "author");
    if (!heading || !author) return null;
    const date = takeCommand(author.rest, "date");
    const rest = (date?.rest ?? author.rest).trim();
    if (rest && rest !== "\\maketitle") return null;
    const authors = author.arg.split(/\\and(?![a-zA-Z])/).map((a) => {
      const parts = splitTopLevel(a, "\\\\").map((p) => p.trim());
      const mail = parts.length > 1 ? /^\\texttt\{([^{}]*)\}$/.exec(parts[parts.length - 1]!) : null;
      if (mail) parts.pop();
      return {
        name: unescapeText(parts[0] ?? ""),
        affiliation: unescapeText(parts.slice(1).join(" \\\\ ")),
        email: mail ? unescapeText(mail[1]!) : "",
      };
    });
    return {
      title: unescapeText(heading.arg.trim()),
      authors,
      date: date ? unescapeText(date.arg.trim()) : "",
      hasDate: Boolean(date),
      maketitle: rest !== "",
    };
  },
};

const abstract: ElementDef = {
  id: "abstract",
  name: "Abstract",
  group: "Structure",
  summary: "Short summary, with optional keywords",
  keywords: "summary keywords résumé",
  placement: "front",
  single: true,
  usesSelection: true,
  envs: ["abstract"],
  fields: [
    { key: "text", label: "Text", kind: "area", rows: 8 },
    { key: "keywords", label: "Keywords", kind: "text", placeholder: "Separated by commas" },
  ],
  defaults: (_ctx, selected) => ({ text: selected || "Summarise the problem, method and results.", keywords: "" }),
  build: (v) =>
    lines(
      "\\begin{abstract}",
      indent(lines(prose(v.text), prose(v.keywords) && `\\par\\medskip\\noindent\\textbf{Keywords:} ${prose(v.keywords)}`)),
      "\\end{abstract}",
    ),
  parse: (block) => {
    const env = parseEnv(block);
    if (!env) return null;
    const [text = "", keywords = ""] = env.body.split("\\par\\medskip\\noindent\\textbf{Keywords:}");
    return { text: readProse(text), keywords: readProse(keywords) };
  },
};

const HEADINGS = opts([
  ["part", "Part"],
  ["chapter", "Chapter"],
  ["section", "Section"],
  ["subsection", "Subsection"],
  ["subsubsection", "Sub-subsection"],
  ["paragraph", "Paragraph heading"],
]);

const heading: ElementDef = {
  id: "heading",
  name: "Section heading",
  group: "Structure",
  summary: "Chapter, section, subsection…",
  keywords: "section subsection chapter part paragraph title introduction conclusion",
  placement: "block",
  regions: (masked, source) => {
    const arity = Object.fromEntries(HEADINGS.map((h) => [h.value, 1]));
    return commandSpans(masked, source, arity).map((span) => {
      const at = skipSpace(source, span.end);
      const label = source.startsWith("\\label", at) ? readGroup(source, at + 6) : null;
      return { start: span.start, end: label ? label.end : span.end };
    });
  },
  fields: [
    {
      key: "level",
      label: "Level",
      kind: "select",
      options: (v, ctx) => HEADINGS.filter((h) => h.value !== "chapter" || ctx.hasChapters || v.level === "chapter"),
    },
    { key: "title", label: "Title", kind: "text" },
    { key: "numbered", label: "Numbered", kind: "toggle" },
    { key: "label", label: "Label", kind: "label" },
  ],
  defaults: () => ({ level: "section", title: "Section title", numbered: true, label: "" }),
  build: (v) => lines(`\\${s(v.level)}${v.numbered ? "" : "*"}{${prose(v.title)}}`, labelLine(v.label)),
  parse: (block) => {
    const m = /^\\([a-z]+)(\*?)/.exec(block);
    const text = m && readGroup(block, m[0].length);
    if (!m || !text) return null;
    const label = takeCommand(block.slice(text.end), "label");
    return { level: m[1]!, numbered: !m[2], title: unescapeText(text.value.trim()), label: label?.arg ?? "" };
  },
};

const TOC_COMMANDS = { tableofcontents: 0, listoffigures: 0, listoftables: 0 };

const contents: ElementDef = {
  id: "contents",
  name: "Table of contents",
  group: "Structure",
  summary: "Contents, list of figures, list of tables",
  keywords: "toc index sommaire list of figures tables",
  placement: "front",
  single: true,
  regions: (masked, source) => joinAdjacent(source, commandSpans(masked, source, TOC_COMMANDS)),
  fields: [
    { key: "contents", label: "Table of contents", kind: "toggle" },
    { key: "figures", label: "List of figures", kind: "toggle" },
    { key: "tables", label: "List of tables", kind: "toggle" },
  ],
  defaults: () => ({ contents: true, figures: false, tables: false }),
  build: (v) =>
    lines(
      (v.contents || (!v.figures && !v.tables)) && "\\tableofcontents",
      v.figures && "\\listoffigures",
      v.tables && "\\listoftables",
    ),
  parse: (block) => ({
    contents: block.includes("\\tableofcontents"),
    figures: block.includes("\\listoffigures"),
    tables: block.includes("\\listoftables"),
  }),
};

const appendix: ElementDef = {
  id: "appendix",
  name: "Appendix",
  group: "Structure",
  summary: "Starts the appendices, lettered A, B, C",
  keywords: "annex annexe supplementary",
  placement: "block",
  single: true,
  regions: (masked, source) =>
    commandSpans(masked, source, { appendix: 0 }).flatMap((span) => {
      const next = heading.regions!(masked, source).find((h) => h.start === skipSpace(source, span.end));
      return next ? [{ start: span.start, end: next.end }] : [];
    }),
  fields: [
    { key: "title", label: "First appendix title", kind: "text" },
    { key: "label", label: "Label", kind: "label" },
  ],
  defaults: (ctx) => ({ level: ctx.hasChapters ? "chapter" : "section", title: "Additional material", label: "app:additional" }),
  build: (v) => `\\appendix\n${heading.build({ ...v, numbered: true })}`,
  parse: (block) => heading.parse!(block.replace(/^\\appendix\s*/, "")),
};

const pageBreak: ElementDef = {
  id: "page-break",
  name: "Page break",
  group: "Structure",
  summary: "Start a new page",
  keywords: "newpage clearpage saut de page",
  placement: "block",
  regions: (masked, source) => commandSpans(masked, source, { newpage: 0, clearpage: 0 }),
  fields: [
    {
      key: "kind",
      label: "Before the break",
      kind: "select",
      options: opts([
        ["clearpage", "Print all waiting figures and tables"],
        ["newpage", "Just start a new page"],
      ]),
    },
  ],
  defaults: () => ({ kind: "clearpage" }),
  build: (v) => `\\${s(v.kind)}`,
  parse: (block) => ({ kind: block.slice(1) }),
};

// ---------------------------------------------------------------------------
// Text
// ---------------------------------------------------------------------------

const NUMBERING = opts([
  ["", "1. 2. 3."],
  ["label=(\\arabic*)", "(1) (2) (3)"],
  ["label=(\\alph*)", "(a) (b) (c)"],
  ["label=\\Alph*.", "A. B. C."],
  ["label=(\\roman*)", "(i) (ii) (iii)"],
]);

const list: ElementDef = {
  id: "list",
  name: "List",
  group: "Text",
  summary: "Bulleted, numbered or term list",
  keywords: "itemize enumerate description bullet numbered points liste",
  placement: "block",
  usesSelection: true,
  envs: ["itemize", "enumerate", "description"],
  fields: [
    {
      key: "kind",
      label: "Type",
      kind: "select",
      options: opts([
        ["itemize", "Bulleted"],
        ["enumerate", "Numbered"],
        ["description", "Terms and definitions"],
      ]),
    },
    {
      key: "numbering",
      label: "Numbering",
      kind: "select",
      when: (v) => v.kind === "enumerate",
      options: (v) =>
        NUMBERING.some((o) => o.value === s(v.numbering))
          ? NUMBERING
          : [...NUMBERING, { value: s(v.numbering), label: "Custom" }],
    },
    {
      key: "items",
      label: "Items",
      kind: "records",
      item: "item",
      columns: [
        { key: "term", label: "Term", kind: "text", when: (_row, v) => v.kind === "description" },
        { key: "text", label: "Text", kind: "text" },
      ],
      blank: { term: "", text: "" },
    },
  ],
  defaults: (_ctx, selected) => ({
    kind: "itemize",
    numbering: "",
    items: (selected ? selected.split("\n").filter((l) => l.trim()) : ["First item", "Second item", "Third item"]).map((text) => ({
      term: "",
      text: text.trim().replace(/^(?:[-*•]|\d+[.)])\s+/, ""),
    })),
  }),
  build: (v) =>
    lines(
      `\\begin{${s(v.kind)}}${v.kind === "enumerate" && v.numbering ? `[${s(v.numbering)}]` : ""}`,
      indent(
        (v.items as Values[])
          .map((item) =>
            v.kind === "description"
              ? `\\item[${/[[\]]/.test(s(item.term)) ? `{${prose(item.term)}}` : prose(item.term)}] ${prose(item.text)}`.trimEnd()
              : `\\item ${afterBreak(s(item.text))}`.trimEnd(),
          )
          .join("\n"),
      ),
      `\\end{${s(v.kind)}}`,
    ),
  parse: (block) => {
    const env = parseEnv(block);
    if (!env || (env.opt != null && env.name !== "enumerate")) return null;
    const masked = maskSource(env.body);
    const nested = findEnvironments(masked);
    const starts = [...masked.matchAll(/\\item(?![a-zA-Z])/g)]
      .map((m) => m.index)
      .filter((at) => !nested.some((e) => at > e.start && at < e.end));
    if (!starts.length || env.body.slice(0, starts[0]).trim()) return null;
    const items = starts.map((at, i) => {
      let from = skipSpace(env.body, at + 5);
      let term = "";
      const opt = readGroup(env.body, from, "[", "]");
      if (opt) {
        term = opt.value.replace(/^\{([\s\S]*)\}$/, "$1");
        from = opt.end;
      }
      return { term: unescapeText(term), text: readAfterBreak(dedentRest(env.body.slice(from, starts[i + 1] ?? undefined))) };
    });
    return { kind: env.name, numbering: env.opt ?? "", items };
  },
  // `\item[term]` and `\item[{term}]` mean the same.
  needs: (v) => (v.kind === "enumerate" && v.numbering ? [{ pkg: "enumitem" }] : []),
};

const quote: ElementDef = {
  id: "quote",
  name: "Quotation",
  group: "Text",
  summary: "Indented quote with its source",
  keywords: "quote citation blockquote",
  placement: "block",
  usesSelection: true,
  envs: ["quote", "quotation"],
  fields: [
    { key: "text", label: "Quote", kind: "area", rows: 5 },
    { key: "source", label: "Source", kind: "text", placeholder: "Who said it" },
  ],
  defaults: (_ctx, selected) => ({ env: "quote", text: selected || "Quoted text", source: "" }),
  build: (v) =>
    lines(
      `\\begin{${s(v.env)}}`,
      indent(lines(prose(v.text), prose(v.source) && `\\par\\hfill--- ${prose(v.source)}`)),
      `\\end{${s(v.env)}}`,
    ),
  parse: (block) => {
    const env = parseEnv(block);
    if (!env) return null;
    const [text = "", source = ""] = env.body.split("\\par\\hfill---");
    return { env: env.name, text: readProse(text), source: readProse(source) };
  },
};

const COLORS = opts([
  ["blue", "Blue"],
  ["green", "Green"],
  ["orange", "Orange"],
  ["red", "Red"],
  ["gray", "Grey"],
]);

const callout: ElementDef = {
  id: "callout",
  name: "Callout box",
  group: "Text",
  summary: "Framed note, tip or key finding",
  keywords: "tcolorbox box frame note warning highlight encadré",
  placement: "block",
  usesSelection: true,
  envs: ["tcolorbox"],
  fields: [
    { key: "title", label: "Title", kind: "text" },
    { key: "text", label: "Text", kind: "area", rows: 5 },
    { key: "color", label: "Colour", kind: "select", options: COLORS },
  ],
  defaults: (_ctx, selected) => ({ title: "Key point", text: selected || "Text of the note", color: "blue" }),
  build: (v) =>
    lines(
      `\\begin{tcolorbox}[colback=${s(v.color)}!5!white, colframe=${s(v.color)}!60!black${prose(v.title) && `, title={${prose(v.title)}}`}]`,
      indent(prose(v.text)),
      "\\end{tcolorbox}",
    ),
  parse: (block) => {
    const env = parseEnv(block);
    const color = /colframe\s*=\s*([a-z]+)/.exec(env?.opt ?? "");
    if (!env || !color) return null;
    const at = env.opt!.indexOf("title={");
    const heading = at < 0 ? null : readGroup(env.opt!, at + 6);
    return { color: color[1]!, title: heading ? unescapeText(heading.value) : "", text: readProse(env.body) };
  },
  needs: () => [{ pkg: "tcolorbox" }],
};

const columns: ElementDef = {
  id: "columns",
  name: "Text columns",
  group: "Text",
  summary: "Flow text into 2 to 5 columns",
  keywords: "multicol columns colonnes",
  placement: "block",
  usesSelection: true,
  envs: ["multicols"],
  fields: [
    { key: "count", label: "Columns", kind: "number", min: 2, max: 5 },
    { key: "text", label: "Text", kind: "area", rows: 8 },
  ],
  defaults: (_ctx, selected) => ({ count: 2, text: selected || "Text that flows from one column to the next." }),
  build: (v) => lines(`\\begin{multicols}{${Number(v.count) || 2}}`, indent(prose(v.text)), "\\end{multicols}"),
  parse: (block) => {
    const env = parseEnv(block, 1);
    return env && /^\d+$/.test(env.args[0]!) ? { count: Number(env.args[0]), text: readProse(env.body) } : null;
  },
  needs: () => [{ pkg: "multicol" }],
};

const footnote: ElementDef = {
  id: "footnote",
  name: "Footnote",
  group: "Text",
  summary: "Numbered note at the bottom of the page",
  keywords: "note bas de page",
  placement: "inline",
  usesSelection: true,
  regions: (masked, source) => commandSpans(masked, source, { footnote: 1 }),
  fields: [{ key: "text", label: "Note", kind: "area", rows: 4 }],
  defaults: (_ctx, selected) => ({ text: selected || "Note text" }),
  build: (v) => `\\footnote{${prose(v.text)}}`,
  parse: (block) => {
    const text = readGroup(block, "\\footnote".length);
    return text && { text: readProse(text.value) };
  },
};

const link: ElementDef = {
  id: "link",
  name: "Web link",
  group: "Text",
  summary: "Clickable link, with or without its own text",
  keywords: "url href hyperlink website lien",
  placement: "inline",
  usesSelection: true,
  regions: (masked, source) => commandSpans(masked, source, { href: 2, url: 1 }),
  fields: [
    { key: "url", label: "Address", kind: "text", mono: true },
    { key: "text", label: "Link text", kind: "text", placeholder: "Leave empty to show the address" },
  ],
  defaults: (_ctx, selected) =>
    /^https?:\/\/\S+$/.test(selected.trim())
      ? { url: selected.trim(), text: "" }
      : { url: "https://example.com", text: selected },
  build: (v) => (prose(v.text) ? `\\href{${safeUrl(s(v.url))}}{${prose(v.text)}}` : `\\url{${safeUrl(s(v.url))}}`),
  parse: (block) => {
    const at = block.startsWith("\\href") ? 5 : 4;
    const url = readGroup(block, at);
    if (!url) return null;
    const text = at === 5 ? readGroup(block, url.end) : null;
    return { url: readUrl(url.value), text: text ? unescapeText(text.value.trim()) : "" };
  },
  needs: () => [{ pkg: "hyperref" }],
};

// ---------------------------------------------------------------------------
// Math
// ---------------------------------------------------------------------------

const equation: ElementDef = {
  id: "equation",
  name: "Equation",
  group: "Math",
  summary: "One formula on its own line",
  keywords: "math formula display formule",
  placement: "display",
  envs: ["equation", "equation*"],
  regions: (masked) =>
    [...masked.matchAll(/(?<!\\)\\\[[\s\S]*?\\\]/g)].map((m) => ({ start: m.index, end: m.index + m[0].length })),
  fields: [
    { key: "body", label: "Formula", kind: "area", rows: 4, mono: true },
    { key: "numbered", label: "Numbered", kind: "toggle" },
    { key: "label", label: "Label", kind: "label", when: (v) => v.numbered },
  ],
  defaults: () => ({ body: "E = mc^2", numbered: true, label: "eq:my-equation", brackets: true, labelLast: false }),
  build: (v) => {
    const body = indent(safeMath(s(v.body)).trim());
    if (!v.numbered && v.brackets) return lines("\\[", body, "\\]");
    const env = v.numbered ? "equation" : "equation*";
    const label = v.numbered ? labelLine(v.label) && `  ${labelLine(v.label)}` : "";
    return lines(`\\begin{${env}}`, !v.labelLast && label, body, v.labelLast && label, `\\end{${env}}`);
  },
  parse: (block) => {
    if (block.startsWith("\\[")) {
      return { body: dedent(block.slice(2, -2)).trim(), numbered: false, label: "", brackets: true, labelLast: false };
    }
    const env = parseEnv(block);
    if (!env) return null;
    const label = takeCommand(env.body, "label");
    return {
      body: dedent(label?.rest ?? env.body).trim(),
      numbered: env.name === "equation",
      label: label?.arg ?? "",
      brackets: false,
      labelLast: label ? env.body.slice(0, label.index).trim() !== "" : false,
    };
  },
  needs: (v) => (!v.numbered && !v.brackets ? [{ pkg: "amsmath" }] : []),
};

const align: ElementDef = {
  id: "align",
  name: "Aligned equations",
  group: "Math",
  summary: "Several lines lined up at the equals sign",
  keywords: "align gather multiline derivation system steps",
  placement: "display",
  envs: ["align", "align*", "gather", "gather*"],
  fields: [
    { key: "rows", label: "Lines", kind: "lines", item: "line", mono: true, hint: "Put & where the lines should line up, as in a &= b" },
    {
      key: "kind",
      label: "Layout",
      kind: "select",
      options: opts([
        ["align", "Line up at &"],
        ["gather", "Centre each line"],
      ]),
    },
    { key: "numbered", label: "Number each line", kind: "toggle" },
  ],
  defaults: () => ({ kind: "align", numbered: true, rows: ["a &= b + c", "&= d"] }),
  build: (v) => {
    const env = `${s(v.kind)}${v.numbered ? "" : "*"}`;
    const rows = (v.rows as string[]).map((r) => (v.kind === "gather" ? unsplit(safeMath(r), "&") : safeMath(r)).trim());
    return lines(`\\begin{${env}}`, indent(rows.join(" \\\\\n")), `\\end{${env}}`);
  },
  parse: (block) => {
    const env = parseEnv(block);
    if (!env) return null;
    const rows = splitTopLevel(env.body, "\\\\").map((r) => dedent(r).trim());
    if (rows.length > 1 && !rows[rows.length - 1]) rows.pop();
    return { kind: env.name.replace("*", ""), numbered: !env.name.endsWith("*"), rows };
  },
  needs: () => [{ pkg: "amsmath" }],
};

const mathRows = (rows: string[][]): string =>
  rows.map((r) => r.map(mathCell).join(" & ").trim()).join(" \\\\\n");
const readMathRows = (body: string): string[][] => {
  const rows = splitTopLevel(body, "\\\\").map((r) => splitTopLevel(r, "&").map((c) => c.trim()));
  if (rows.length > 1 && rows[rows.length - 1]!.join("") === "") rows.pop();
  return rows;
};

const matrix: ElementDef = {
  id: "matrix",
  name: "Matrix",
  group: "Math",
  summary: "Matrix, vector or determinant",
  keywords: "matrice vector determinant bmatrix pmatrix array",
  placement: "math",
  envs: ["matrix", "pmatrix", "bmatrix", "Bmatrix", "vmatrix", "Vmatrix"],
  fields: [
    {
      key: "env",
      label: "Brackets",
      kind: "select",
      options: opts([
        ["bmatrix", "[ ] Square"],
        ["pmatrix", "( ) Round"],
        ["vmatrix", "| | Determinant"],
        ["Vmatrix", "‖ ‖ Norm"],
        ["Bmatrix", "{ } Curly"],
        ["matrix", "None"],
      ]),
    },
    { key: "cells", label: "Entries", kind: "grid", mono: true, maxColumns: 10 },
  ],
  defaults: () => ({
    env: "bmatrix",
    cells: [
      ["a", "b"],
      ["c", "d"],
    ],
  }),
  build: (v) => lines(`\\begin{${s(v.env)}}`, indent(mathRows(v.cells)), `\\end{${s(v.env)}}`),
  parse: (block) => {
    const env = parseEnv(block);
    if (!env || env.opt != null) return null;
    const cells = readMathRows(env.body);
    return cells.every((r) => r.length === cells[0]!.length) ? { env: env.name, cells } : null;
  },
  needs: () => [{ pkg: "amsmath" }],
};

const cases: ElementDef = {
  id: "cases",
  name: "Cases",
  group: "Math",
  summary: "A function defined piece by piece",
  keywords: "piecewise function condition accolade",
  placement: "math",
  mathLead: "f(x) = ",
  envs: ["cases"],
  fields: [
    {
      key: "rows",
      label: "Cases",
      kind: "records",
      item: "case",
      columns: [
        { key: "value", label: "Value", kind: "text", mono: true },
        { key: "condition", label: "Condition", kind: "text", mono: true },
      ],
      blank: { value: "", condition: "" },
    },
  ],
  defaults: () => ({
    rows: [
      { value: "x", condition: "\\text{if } x \\geq 0" },
      { value: "-x", condition: "\\text{otherwise}" },
    ],
  }),
  build: (v) =>
    lines("\\begin{cases}", indent(mathRows((v.rows as Values[]).map((r) => [r.value, r.condition]))), "\\end{cases}"),
  parse: (block) => {
    const env = parseEnv(block);
    const rows = env && readMathRows(env.body);
    if (!rows || rows.some((r) => r.length !== 2)) return null;
    return { rows: rows.map(([value, condition]) => ({ value, condition })) };
  },
  needs: () => [{ pkg: "amsmath" }],
};

const STATEMENTS: Array<{ env: string; en: string; fr: string; style: string }> = [
  { env: "theorem", en: "Theorem", fr: "Théorème", style: "plain" },
  { env: "lemma", en: "Lemma", fr: "Lemme", style: "plain" },
  { env: "proposition", en: "Proposition", fr: "Proposition", style: "plain" },
  { env: "corollary", en: "Corollary", fr: "Corollaire", style: "plain" },
  { env: "definition", en: "Definition", fr: "Définition", style: "definition" },
  { env: "example", en: "Example", fr: "Exemple", style: "definition" },
  { env: "remark", en: "Remark", fr: "Remarque", style: "remark" },
];

const theorem: ElementDef = {
  id: "theorem",
  name: "Theorem or definition",
  group: "Math",
  summary: "Theorem, lemma, definition, example, remark…",
  keywords: "lemma proposition corollary definition example remark théorème statement",
  placement: "block",
  usesSelection: true,
  envs: STATEMENTS.map((x) => x.env),
  fields: [
    { key: "env", label: "Type", kind: "select", options: STATEMENTS.map((x) => ({ value: x.env, label: x.en })) },
    { key: "title", label: "Name", kind: "text", placeholder: "Optional, e.g. Pythagoras" },
    { key: "text", label: "Statement", kind: "area", rows: 6 },
    { key: "label", label: "Label", kind: "label" },
  ],
  defaults: (_ctx, selected) => ({
    env: "theorem",
    title: "",
    text: selected || "Statement, with maths such as $a^2 + b^2 = c^2$.",
    label: "thm:my-theorem",
  }),
  build: (v) => {
    const name = prose(v.title);
    return lines(
      `\\begin{${s(v.env)}}${name && `[${/[[\]]/.test(name) ? `{${name}}` : name}]`}`,
      indent(lines(labelLine(v.label), prose(v.text))),
      `\\end{${s(v.env)}}`,
    );
  },
  parse: (block) => {
    const env = parseEnv(block);
    if (!env) return null;
    const label = takeCommand(env.body, "label");
    return {
      env: env.name,
      title: unescapeText((env.opt ?? "").replace(/^\{([\s\S]*)\}$/, "$1")),
      label: label?.arg ?? "",
      text: readProse(label?.rest ?? env.body),
    };
  },
  needs: (v, ctx) => {
    const kind = STATEMENTS.find((x) => x.env === v.env);
    if (!kind) return [];
    return [
      { pkg: "amsthm" },
      {
        id: `theorem:${kind.env}`,
        test: new RegExp(`\\\\(?:newtheorem\\*?|declaretheorem(?:\\[[^\\]]*\\])?|spnewtheorem\\*?)\\s*\\{${kind.env}\\}`),
        code: `\\theoremstyle{${kind.style}}\n\\newtheorem{${kind.env}}{${kind[ctx.lang]}}`,
      },
    ];
  },
};

const proof: ElementDef = {
  id: "proof",
  name: "Proof",
  group: "Math",
  summary: "Proof ending with a square",
  keywords: "qed demonstration preuve",
  placement: "block",
  usesSelection: true,
  envs: ["proof"],
  fields: [
    { key: "text", label: "Proof", kind: "area", rows: 8 },
    { key: "title", label: "Heading", kind: "text", placeholder: "Proof" },
  ],
  defaults: (_ctx, selected) => ({ text: selected || "Steps of the proof.", title: "" }),
  build: (v) =>
    lines(`\\begin{proof}${prose(v.title) && `[${prose(v.title)}]`}`, indent(prose(v.text)), "\\end{proof}"),
  parse: (block) => {
    const env = parseEnv(block);
    return env && { title: unescapeText(env.opt ?? ""), text: readProse(env.body) };
  },
  needs: () => [{ pkg: "amsthm" }],
};

// ---------------------------------------------------------------------------
// Code and algorithms
// ---------------------------------------------------------------------------

const LANGUAGES = opts([
  ["", "Plain text"],
  ["Python", "Python"],
  ["C", "C"],
  ["C++", "C++"],
  ["Java", "Java"],
  ["R", "R"],
  ["Matlab", "MATLAB"],
  ["SQL", "SQL"],
  ["bash", "Shell"],
  ["HTML", "HTML"],
  ["XML", "XML"],
  ["PHP", "PHP"],
  ["Ruby", "Ruby"],
  ["Haskell", "Haskell"],
  ["Fortran", "Fortran"],
  ["TeX", "LaTeX"],
]);

/** Lets listings print accented letters with pdfLaTeX. */
const ACCENTS_CODE = `\\lstset{literate=${[
  ["é", "\\'e"], ["è", "\\`e"], ["ê", "\\^e"], ["ë", '\\"e'], ["à", "\\`a"], ["â", "\\^a"], ["ä", '\\"a'], ["á", "\\'a"],
  ["ù", "\\`u"], ["û", "\\^u"], ["ü", '\\"u'], ["ú", "\\'u"], ["î", "\\^i"], ["ï", '\\"i'], ["í", "\\'i"], ["ô", "\\^o"],
  ["ö", '\\"o'], ["ó", "\\'o"], ["ñ", "\\~n"], ["ç", "\\c{c}"], ["É", "\\'E"], ["È", "\\`E"], ["À", "\\`A"], ["Ç", "\\c{C}"],
  ["ß", "\\ss{}"],
]
  .map(([c, tex]) => `{${c}}{{${tex}}}1`)
  .join(" ")}}`;

const code: ElementDef = {
  id: "code",
  name: "Code listing",
  group: "Code and algorithms",
  summary: "Highlighted source code",
  keywords: "listing lstlisting program source python snippet",
  placement: "block",
  usesSelection: true,
  verbatim: true,
  envs: ["lstlisting"],
  fields: [
    { key: "language", label: "Language", kind: "select", options: LANGUAGES },
    { key: "code", label: "Code", kind: "area", rows: 10, mono: true },
    { key: "caption", label: "Caption", kind: "text" },
    { key: "label", label: "Label", kind: "label" },
    { key: "numbers", label: "Line numbers", kind: "toggle" },
    { key: "frame", label: "Frame", kind: "toggle" },
  ],
  defaults: (_ctx, selected) => ({
    language: "Python",
    code: selected || 'def greet(name):\n    return f"Hello, {name}"',
    caption: "Listing caption",
    label: "lst:my-listing",
    numbers: true,
    frame: true,
  }),
  build: (v) => {
    const options = [
      v.language && `language=${s(v.language)}`,
      prose(v.caption) && `caption={${prose(v.caption)}}`,
      labelLine(v.label) && `label={${safeKey(s(v.label))}}`,
      v.numbers && "numbers=left",
      v.frame && "frame=single",
      "basicstyle=\\ttfamily\\small",
      "breaklines=true",
      "columns=fullflexible",
      "keepspaces=true",
      "showstringspaces=false",
    ].filter(Boolean);
    const body = s(v.code).replace(/\r\n?/g, "\n").replaceAll("\\end{lstlisting}", "");
    return `\\begin{lstlisting}[${options.join(", ")}]\n${body}\n\\end{lstlisting}`;
  },
  parse: (block) => {
    const env = parseEnv(block);
    if (!env) return null;
    const options = new Map(
      splitTopLevel(env.opt ?? "", ",").map((o) => {
        const eq = o.indexOf("=");
        return [o.slice(0, eq).trim(), o.slice(eq + 1).trim().replace(/^\{([\s\S]*)\}$/, "$1")] as const;
      }),
    );
    return {
      language: options.get("language") ?? "",
      code: env.body.replace(/^[ \t]*\n/, "").replace(/\n[ \t]*$/, ""),
      caption: unescapeText(options.get("caption") ?? ""),
      label: options.get("label") ?? "",
      numbers: options.has("numbers"),
      frame: options.has("frame"),
    };
  },
  needs: (v) => [
    { pkg: "listings" },
    // eslint-disable-next-line no-control-regex
    ...(/[^\x00-\x7f]/.test(s(v.code)) ? [{ id: "listings-accents", test: /literate\s*=/, code: ACCENTS_CODE }] : []),
  ],
};

interface StepKind {
  value: string;
  label: string;
  command: string;
  /** Text goes in braces after the command. */
  arg?: boolean;
  /** Block opened, continued or closed by this step. */
  opens?: string;
  within?: string;
  closes?: string;
  bare?: boolean;
}

const STEPS: StepKind[] = [
  { value: "input", label: "Require (input)", command: "\\Require" },
  { value: "output", label: "Ensure (output)", command: "\\Ensure" },
  { value: "state", label: "Step", command: "\\State" },
  { value: "if", label: "If", command: "\\If", arg: true, opens: "If" },
  { value: "elsif", label: "Else if", command: "\\ElsIf", arg: true, within: "If" },
  { value: "else", label: "Else", command: "\\Else", within: "If", bare: true },
  { value: "endif", label: "End if", command: "\\EndIf", closes: "If", bare: true },
  { value: "for", label: "For", command: "\\For", arg: true, opens: "For" },
  { value: "endfor", label: "End for", command: "\\EndFor", closes: "For", bare: true },
  { value: "while", label: "While", command: "\\While", arg: true, opens: "While" },
  { value: "endwhile", label: "End while", command: "\\EndWhile", closes: "While", bare: true },
  { value: "return", label: "Return", command: "\\State \\Return" },
];

const algorithm: ElementDef = {
  id: "algorithm",
  name: "Algorithm",
  group: "Code and algorithms",
  summary: "Pseudocode with loops and conditions",
  keywords: "pseudocode algorithmic algorithme loop if while",
  placement: "block",
  envs: ["algorithm", "algorithm*"],
  fields: [
    { key: "caption", label: "Caption", kind: "text" },
    {
      key: "steps",
      label: "Steps",
      kind: "records",
      item: "step",
      columns: [
        { key: "kind", label: "Type", kind: "select", options: STEPS.map(({ value, label }) => ({ value, label })) },
        {
          key: "text",
          label: "Text",
          kind: "text",
          when: (row) => !STEPS.find((k) => k.value === row.kind)?.bare,
        },
      ],
      blank: { kind: "state", text: "" },
    },
    { key: "numbers", label: "Line numbers", kind: "toggle" },
    { key: "label", label: "Label", kind: "label" },
    placementField,
  ],
  defaults: () => ({
    caption: "Algorithm caption",
    label: "alg:my-algorithm",
    placement: "htbp",
    wide: false,
    centered: false,
    captionTop: true,
    numbers: true,
    steps: [
      { kind: "input", text: "a list $A$ of $n$ numbers" },
      { kind: "output", text: "the largest value" },
      { kind: "state", text: "$m \\gets A[1]$" },
      { kind: "for", text: "$i = 2$ to $n$" },
      { kind: "if", text: "$A[i] > m$" },
      { kind: "state", text: "$m \\gets A[i]$" },
      { kind: "endif", text: "" },
      { kind: "endfor", text: "" },
      { kind: "return", text: "$m$" },
    ],
  }),
  build: (v) => {
    const open: string[] = [];
    const out: string[] = [];
    const put = (text: string, depth: number) => out.push("  ".repeat(depth) + text);
    for (const step of v.steps as Values[]) {
      const kind = STEPS.find((k) => k.value === step.kind);
      if (!kind) continue;
      const block = kind.within ?? kind.closes;
      if (block) {
        // Close whatever is still open inside; skip steps that match nothing.
        if (!open.includes(block)) continue;
        while (open[open.length - 1] !== block) put(`\\End${open.pop()}`, open.length);
      }
      if (kind.closes) open.pop();
      const text = prose(step.text);
      put(
        kind.bare ? kind.command : kind.arg ? `${kind.command}{${text}}` : `${kind.command} ${text}`.trimEnd(),
        kind.within ? open.length - 1 : open.length,
      );
      if (kind.opens) open.push(kind.opens);
    }
    while (open.length) put(`\\End${open.pop()}`, open.length);
    if (!out.length) out.push("\\State");
    return writeFloat(
      "algorithm",
      v,
      lines(`\\begin{algorithmic}${v.numbers ? "[1]" : ""}`, indent(out.join("\n")), "\\end{algorithmic}"),
    );
  },
  parse: (block) => {
    const float = readFloat(block, "algorithm");
    if (!float) return null;
    const { rest, ...frame } = float;
    const env = parseEnv(rest);
    if (!env || env.name !== "algorithmic") return null;
    const re = /\\(State|Require|Ensure|If|ElsIf|Else|EndIf|For|EndFor|While|EndWhile)(?![a-zA-Z])/g;
    const marks = [...maskSource(env.body).matchAll(re)];
    if (!marks.length || env.body.slice(0, marks[0]!.index).trim()) return null;
    const steps: Values[] = [];
    marks.forEach((m, i) => {
      let text = env.body.slice(m.index + m[0].length, marks[i + 1]?.index).trim();
      let kind = STEPS.find((k) => k.command === m[0])!;
      if (kind.value === "state" && /^\\Return(?![a-zA-Z])/.test(text)) {
        kind = STEPS.find((k) => k.value === "return")!;
        text = text.slice(7).trim();
      }
      const group = kind.arg ? readGroup(text, 0) : null;
      steps.push({ kind: kind.value, text: unescapeText(group && group.end === text.length ? group.value.trim() : text) });
    });
    return { ...frame, steps, numbers: env.opt === "1" };
  },
  needs: () => [{ pkg: "algorithm" }, { pkg: "algpseudocode" }],
};

// ---------------------------------------------------------------------------
// References
// ---------------------------------------------------------------------------

const CITE_COMMANDS: Record<string, string> = {
  cite: "Standard",
  citep: "In brackets (Author, 2024)",
  citet: "In the sentence, Author (2024)",
  parencite: "In brackets",
  textcite: "In the sentence",
  autocite: "Follow document style",
  footcite: "As a footnote",
};

const citation: ElementDef = {
  id: "citation",
  name: "Citation",
  group: "References",
  summary: "Cite sources from your bibliography",
  keywords: "cite reference source bibliographie",
  placement: "inline",
  regions: (masked, source) =>
    commandSpans(masked, source, Object.fromEntries(Object.keys(CITE_COMMANDS).map((c) => [c, 1]))),
  fields: [
    { key: "keys", label: "Sources", kind: "citations" },
    { key: "note", label: "Page or note", kind: "text", placeholder: "p. 12" },
    {
      key: "command",
      label: "Form",
      kind: "select",
      options: (v, ctx) => {
        const names = ["cite", ...(ctx.hasNatbib ? ["citep", "citet"] : []), ...(ctx.hasBiblatex ? ["parencite", "textcite", "autocite", "footcite"] : [])];
        if (!names.includes(s(v.command))) names.push(s(v.command));
        return names.map((c) => ({ value: c, label: CITE_COMMANDS[c] ?? c }));
      },
    },
  ],
  defaults: (ctx) => ({
    command: ctx.hasNatbib ? "citep" : ctx.hasBiblatex ? "autocite" : "cite",
    keys: ctx.citations.length === 1 ? [ctx.citations[0]!.key] : [],
    note: "",
  }),
  build: (v) =>
    `\\${s(v.command)}${prose(v.note) && `[${prose(v.note)}]`}{${(v.keys as string[]).map(safeKey).filter(Boolean).join(",")}}`,
  parse: (block) => {
    const m = /^\\([a-z]+)(?:\[([^[\]]*)\])?\{([^{}]*)\}$/.exec(block);
    return m && { command: m[1]!, note: unescapeText(m[2] ?? ""), keys: m[3]!.split(",").map((k) => k.trim()).filter(Boolean) };
  },
};

const REF_COMMANDS: Record<string, string> = {
  ref: "Number only: 3",
  autoref: "With its type: Figure 3",
  eqref: "Equation: (3)",
  pageref: "Page number",
  cref: "Clever: fig. 3",
  Cref: "Clever, capitalised: Figure 3",
};

const crossReference: ElementDef = {
  id: "cross-reference",
  name: "Cross-reference",
  group: "References",
  summary: "Point to a figure, table, section or equation",
  keywords: "ref label autoref link to figure table renvoi",
  placement: "inline",
  regions: (masked, source) =>
    commandSpans(masked, source, Object.fromEntries(Object.keys(REF_COMMANDS).map((c) => [c, 1]))),
  fields: [
    {
      key: "target",
      label: "Refers to",
      kind: "select",
      options: (v, ctx) => {
        const labels = [...ctx.labels];
        if (v.target && !labels.includes(s(v.target))) labels.push(s(v.target));
        return labels.length
          ? labels.map((l) => ({ value: l, label: l }))
          : [{ value: "", label: "No labels in this project yet" }];
      },
    },
    {
      key: "command",
      label: "Shows",
      kind: "select",
      options: (v) =>
        Object.entries(REF_COMMANDS)
          .filter(([c]) => !/^[cC]ref$/.test(c) || c === v.command)
          .map(([value, label]) => ({ value, label })),
    },
  ],
  defaults: (ctx) => ({ command: ctx.hasHyperref ? "autoref" : "ref", target: ctx.labels[0] ?? "" }),
  build: (v) => `\\${s(v.command)}{${safeKey(s(v.target))}}`,
  parse: (block) => {
    const m = /^\\([a-zA-Z]+)\{([^{},]*)\}$/.exec(block);
    return m && { command: m[1]!, target: m[2]!.trim() };
  },
  needs: (v): Need[] =>
    v.command === "autoref"
      ? [{ pkg: "hyperref" }]
      : v.command === "eqref"
        ? [{ pkg: "amsmath" }]
        : /^[cC]ref$/.test(s(v.command))
          ? [{ pkg: "cleveref" }]
          : [],
};

const BIB_TYPES: Record<string, { label: string; fields: string[] }> = {
  article: { label: "Journal article", fields: ["journal", "volume", "number", "pages"] },
  inproceedings: { label: "Conference paper", fields: ["booktitle", "pages", "publisher"] },
  book: { label: "Book", fields: ["publisher", "edition", "address"] },
  phdthesis: { label: "PhD thesis", fields: ["school"] },
  mastersthesis: { label: "Master's thesis", fields: ["school"] },
  techreport: { label: "Report", fields: ["institution", "number"] },
  misc: { label: "Website or other", fields: ["howpublished", "note"] },
};
const BIB_COMMON = ["author", "title", "year"];
const BIB_LINKS = ["doi", "url"];
const BIB_LABELS: Record<string, string> = {
  journal: "Journal",
  volume: "Volume",
  number: "Number",
  pages: "Pages",
  booktitle: "Conference or book",
  publisher: "Publisher",
  edition: "Edition",
  address: "City",
  school: "University",
  institution: "Institution",
  howpublished: "Where it appeared",
  note: "Note",
};
const BIB_FIELDS = [...BIB_COMMON, ...Object.keys(BIB_LABELS), ...BIB_LINKS];

/** Entries of a .bib file, as spans. */
export function bibEntries(source: string): Array<Span & { type: string; key: string }> {
  const out: Array<Span & { type: string; key: string }> = [];
  const re = /@([a-zA-Z]+)\s*(?=\{)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(source)) !== null) {
    const body = readGroup(source, re.lastIndex);
    if (!body) continue;
    const type = m[1]!.toLowerCase();
    if (!["comment", "string", "preamble"].includes(type)) {
      out.push({ type, key: body.value.split(",")[0]!.trim(), start: m.index, end: body.end });
    }
    re.lastIndex = body.end;
  }
  return out;
}

export function readBibFields(block: string): Map<string, string> | null {
  const at = block.indexOf("{");
  const body = readGroup(block, at);
  if (!body) return null;
  const text = body.value;
  const fields = new Map<string, string>();
  let i = text.indexOf(",") + 1;
  if (i === 0) return fields;
  for (;;) {
    while (i < text.length && /[\s,]/.test(text[i]!)) i += 1;
    if (i >= text.length) return fields;
    const name = /^([a-zA-Z][\w-]*)\s*=\s*/.exec(text.slice(i));
    if (!name) return null;
    i += name[0].length;
    let value: string;
    if (text[i] === "{") {
      const g = readGroup(text, i);
      if (!g) return null;
      value = g.value;
      i = g.end;
    } else if (text[i] === '"') {
      const g = readGroup(text, i, '"', '"');
      if (!g) return null;
      value = g.value;
      i = g.end;
    } else {
      const number = /^\d+/.exec(text.slice(i));
      if (!number) return null;
      value = number[0];
      i += value.length;
    }
    i = skipSpace(text, i);
    if (i < text.length && text[i] !== ",") return null;
    fields.set(name[1]!.toLowerCase(), value.replace(/\s+/g, " ").trim());
  }
}

const reference: ElementDef = {
  id: "reference",
  name: "New source",
  group: "References",
  summary: "Add an article, book or website, and cite it",
  keywords: "bibtex bib entry article book website reference source",
  placement: "bib",
  regions: () => [],
  fields: [
    {
      key: "type",
      label: "Type",
      kind: "select",
      options: (v) => {
        const known = Object.entries(BIB_TYPES).map(([value, t]) => ({ value, label: t.label }));
        return BIB_TYPES[s(v.type)] ? known : [...known, { value: s(v.type), label: s(v.type) }];
      },
    },
    { key: "author", label: "Authors", kind: "text", placeholder: "Ada Lovelace and Alan Turing", hint: "Separate people with “and”" },
    { key: "title", label: "Title", kind: "text", hint: "Most styles lowercase titles; write {DNA} to keep capitals" },
    { key: "year", label: "Year", kind: "text" },
    ...Object.entries(BIB_LABELS).map(([key, label]) => ({
      key,
      label,
      kind: "text" as const,
      when: (v: Values) => BIB_TYPES[s(v.type)]?.fields.includes(key) || Boolean(v[key]),
    })),
    { key: "doi", label: "DOI", kind: "text", mono: true },
    { key: "url", label: "Web address", kind: "text", mono: true },
    { key: "key", label: "Citation key", kind: "text", mono: true, placeholder: "Made from author and year" },
  ],
  defaults: () => ({
    type: "article",
    ...Object.fromEntries(BIB_FIELDS.map((f) => [f, ""])),
    key: "",
    extra: [],
  }),
  build: (v) => {
    const rows: Array<[string, string]> = [];
    for (const f of BIB_FIELDS) {
      const raw = s(v[f]).trim();
      if (!raw) continue;
      const value = BIB_LINKS.includes(f) ? raw.replace(/[{}\s]/g, "") : prose(raw);
      rows.push([f, value]);
    }
    for (const [name, value] of (v.extra as Array<[string, string]>) ?? []) rows.push([name, value]);
    return `@${s(v.type)}{${referenceKey(v)},\n${rows.map(([k, x]) => `  ${k} = {${x}},`).join("\n")}\n}`;
  },
  parse: (block) => {
    const entry = bibEntries(block)[0];
    const fields = entry && readBibFields(block);
    if (!fields) return null;
    const v: Values = { type: entry.type, key: entry.key, extra: [] };
    for (const f of BIB_FIELDS) v[f] = BIB_LINKS.includes(f) ? (fields.get(f) ?? "") : unescapeText(fields.get(f) ?? "");
    v.extra = [...fields].filter(([name]) => !BIB_FIELDS.includes(name));
    return v;
  },
  faithful: (block, v) => {
    const same = (text: string) => JSON.stringify([...(readBibFields(text) ?? [])].filter((f) => f[1]).sort());
    return same(block) === same(reference.build(v)) && bibEntries(block)[0]?.key === referenceKey(v);
  },
};

export function referenceKey(v: Values): string {
  const typed = safeKey(s(v.key));
  if (typed) return typed;
  const first = s(v.author).split(/\s+and\s+/)[0]!.trim();
  const surname = first.includes(",") ? first.split(",")[0]! : (first.split(/\s+/).pop() ?? "");
  const plain = surname.normalize("NFD").replace(/[^a-zA-Z]/g, "").toLowerCase();
  return `${plain || "source"}${s(v.year).replace(/\D/g, "")}`;
}

const BIB_STYLES: Array<[string, string]> = [
  ["plain", "Numbered, by author"],
  ["unsrt", "Numbered, in order cited"],
  ["ieeetr", "IEEE"],
  ["abbrv", "Numbered, short names"],
  ["alpha", "Letter codes, as [Lov43]"],
  ["apalike", "Author and year (APA-like)"],
];

const bibliography: ElementDef = {
  id: "bibliography",
  name: "Bibliography",
  group: "References",
  summary: "Print the list of sources",
  keywords: "references list works cited bibliographie printbibliography",
  placement: "end",
  single: true,
  regions: (masked, source) =>
    joinAdjacent(source, commandSpans(masked, source, { nocite: 1, bibliographystyle: 1, bibliography: 1, printbibliography: 0 })),
  fields: [
    {
      key: "style",
      label: "Style",
      kind: "select",
      when: (v) => !v.biblatex,
      options: (v, ctx) => {
        const styles = ctx.hasNatbib ? [...BIB_STYLES, ["plainnat", "Author and year (natbib)"] as [string, string]] : BIB_STYLES;
        const known = opts(styles);
        return known.some((o) => o.value === v.style) ? known : [...known, { value: s(v.style), label: s(v.style) }];
      },
    },
    { key: "file", label: "Source file", kind: "text", mono: true, when: (v) => !v.biblatex, hint: "Name of the .bib file, without the extension" },
    { key: "all", label: "Include sources that are not cited", kind: "toggle" },
  ],
  defaults: (ctx) => ({
    style: ctx.hasNatbib ? "plainnat" : "plain",
    file: (ctx.bibFiles[0] ?? "references.bib").replace(/\.bib$/, ""),
    all: !ctx.hasCitations,
    biblatex: ctx.hasBiblatex,
  }),
  build: (v) =>
    v.biblatex
      ? lines(v.all && "\\nocite{*}", "\\printbibliography")
      : lines(v.all && "\\nocite{*}", `\\bibliographystyle{${safeKey(s(v.style))}}`, `\\bibliography{${safePath(s(v.file)) || "references"}}`),
  parse: (block) => {
    const all = /\\nocite\{\*\}/.test(block);
    if (block.includes("\\printbibliography")) return { biblatex: true, all, style: "", file: "" };
    return {
      biblatex: false,
      all,
      style: takeCommand(block, "bibliographystyle")?.arg ?? "",
      file: takeCommand(block, "bibliography")?.arg ?? "",
    };
  },
};

export const ELEMENTS: ElementDef[] = [
  title,
  abstract,
  heading,
  contents,
  appendix,
  pageBreak,
  list,
  quote,
  callout,
  columns,
  footnote,
  link,
  table,
  figure,
  subfigures,
  plot,
  equation,
  align,
  matrix,
  cases,
  theorem,
  proof,
  code,
  algorithm,
  citation,
  crossReference,
  reference,
  bibliography,
];

export const elementById = (id: string): ElementDef | undefined => ELEMENTS.find((e) => e.id === id);
