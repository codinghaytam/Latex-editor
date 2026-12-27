/**
 * Run with `npm test`. Uses Node's own test runner; the last suite typesets every
 * element with the bundled TeX Live when it is present.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, it } from "node:test";
import { bibEntries, elementById, ELEMENTS } from "./definitions.ts";
import {
  applyEdits,
  findElementAt,
  findSingle,
  freshLabel,
  planInsert,
  planPreamble,
  planUpdate,
  readElement,
  readProject,
} from "./document.ts";
import { canonical, escapeText, safeMath, unescapeText } from "./latex.ts";
import type { ElementDef, ProjectContext, Values } from "./types.ts";

const DOC = "\\documentclass{article}\n\\usepackage[T1]{fontenc}\n\n\\begin{document}\nFirst paragraph\nstill first.\n\nSecond.\n\\end{document}\n";
const BIB = "@article{ada1843,\n  author = {Ada Lovelace},\n  title = {Notes},\n  journal = {Memoirs},\n  year = {1843},\n}\n";
const context = (texts: Record<string, string> = { "main.tex": DOC }): ProjectContext =>
  readProject(texts, [], Object.keys(texts).filter((p) => p.endsWith(".bib")), "en");
const def = (id: string): ElementDef => elementById(id)!;
const make = (id: string, over: Values = {}): Values => ({ ...def(id).defaults(context(), ""), ...over });

/** Insert into a document together with whatever the preamble needs. */
function insert(source: string, at: number, d: ElementDef, v: Values, ctx = context()): string {
  const plan = planInsert(source, { start: at, end: at }, d, v);
  const pre = planPreamble(source, d.needs?.(v, ctx) ?? []);
  return applyEdits(source, [...plan.edits, ...(pre ? [pre] : [])]);
}

/** Options that change the shape of the output. */
const VARIANTS: Record<string, Values[]> = {
  title: [
    { authors: [{ name: "A & B", affiliation: "Lab, Paris", email: "a_b@x.org" }, { name: "C", affiliation: "", email: "c@x.org" }] },
    { date: "", hasDate: false },
  ],
  abstract: [{ keywords: "one, two" }, { text: "Two\n\nparagraphs at 50%." }],
  heading: [{ numbered: false }, { level: "subsection", label: "sec:x" }, { title: "R&D #1" }],
  contents: [{ figures: true, tables: true }, { contents: false, figures: true }],
  "page-break": [{ kind: "newpage" }],
  list: [
    { kind: "enumerate" },
    { kind: "enumerate", numbering: "label=(\\alph*)" },
    { kind: "description", items: [{ term: "Term [x]", text: "50% off" }, { term: "Plain", text: "b" }] },
    { items: [{ term: "", text: "Two\n\nparagraphs" }, { term: "", text: "[bracket] first" }, { term: "", text: "nested\n\\begin{itemize}\n  \\item a\n  \\item b\n\\end{itemize}" }] },
  ],
  quote: [{ source: "Someone & Co" }],
  callout: [{ title: "" }, { color: "green", title: "A, b = c" }],
  columns: [{ count: 3 }],
  link: [{ url: "https://x.org/a_b?c=1&d=50%25#top", text: "" }, { url: "https://x.org/a_b?c=1&d=2#t", text: "100% this" }],
  table: [
    ...["booktabs", "lines", "grid", "plain"].flatMap((style) => [
      { style, header: true },
      { style, header: false, float: false },
    ]),
    { fit: true, wide: true, captionTop: false, caption: "50% of $x_1$ & more" },
    { cells: [["A_1", "B & C"], ["[1] x", "\\textbf{b}"]], aligns: ["r", "p{0.3\\linewidth}"], placement: "", label: "" },
    { cells: [["one"]], aligns: ["c"], trimEdges: true },
  ],
  figure: [{ width: "" }, { width: 100, captionTop: true }, { width: 45, wide: true, caption: "" }],
  subfigures: [{ columns: 1 }, { columns: 2, images: [1, 2, 3].map((n) => ({ file: "", caption: `N${n}`, label: `fig:n${n}` })) }],
  plot: [
    { type: "bar", cells: [["Year", "A", "B"], ["2020", "1", "2"], ["2021", "3", "4"]] },
    { type: "scatter", grid: false, cells: [["x", ""], ["1.5", "2"], ["-2", "3e2"]] },
  ],
  equation: [{ numbered: false }, { numbered: false, brackets: false }, { body: "\\frac{a}{b}\n+ c", labelLast: true }],
  align: [{ kind: "gather", numbered: false }, { rows: ["x"] }],
  matrix: [{ env: "pmatrix", cells: [["1", "", "3"]] }, { env: "vmatrix" }],
  theorem: [{ env: "definition", title: "Group [finite]", label: "" }, { env: "remark" }],
  proof: [{ title: "Sketch" }],
  code: [
    { code: "x = 1  # 50% {odd\n\n    y = [2]\n", caption: "", label: "", numbers: false, frame: false },
    { language: "", code: "déjà vu" },
  ],
  algorithm: [
    {
      numbers: false,
      steps: [
        { kind: "while", text: "$x < 3$" },
        { kind: "if", text: "a" },
        { kind: "state", text: "b" },
        { kind: "elsif", text: "c" },
        { kind: "state", text: "d" },
        { kind: "else", text: "" },
        { kind: "return", text: "e" },
        { kind: "endif", text: "" },
        { kind: "endwhile", text: "" },
      ],
    },
  ],
  citation: [{ keys: ["ada1843"] }, { keys: ["ada1843"], note: "p. 12" }],
  "cross-reference": ["ref", "autoref", "eqref", "pageref"].map((command) => ({ command, target: "sec:a" })),
  bibliography: [{ all: true }, { all: false, style: "alpha" }],
  reference: [
    { type: "article", author: "Ada Lovelace and Alan Turing", title: "R&D at 50%", year: "1950", journal: "Mind", doi: "10.1/a_b" },
    { type: "misc", author: "{W3C}", title: "HTML", url: "https://x.org/a_b", key: "w3c" },
  ],
};

describe("field text", () => {
  it("escapes what a writer types and leaves LaTeX alone", () => {
    assert.equal(escapeText("50% & #1 a_b"), "50\\% \\& \\#1 a\\_b");
    assert.equal(escapeText("$x_1 & y$ and \\textbf{a_b}"), "$x_1 & y$ and \\textbf{a\\_b}");
    assert.equal(escapeText("\\ref{fig:a_b} costs $5"), "\\ref{fig:a_b} costs \\$5");
    assert.equal(escapeText("a } b { c"), "a \\} b \\{ c");
    assert.equal(escapeText("end\\"), "end\\textbackslash{}");
  });
  it("round-trips", () => {
    for (const t of ["50\\% \\& x\\_y", "a $b_1$ \\cite{k_1}", "\\{x\\} \\$5", "\\href{http://a_b}{c\\_d}", "é — “x”"]) {
      assert.equal(escapeText(unescapeText(t)), t);
    }
  });
  it("keeps formulas inside their environment", () => {
    assert.equal(safeMath("\\frac{a}{b"), "\\frac{a}{b}");
    assert.equal(safeMath("a}\n\n% b\\"), "a\n\\% b");
  });
});

describe("reading back", () => {
  for (const d of ELEMENTS) {
    it(`${d.id}: every variant reads back to the same source`, () => {
      for (const over of [{}, ...(VARIANTS[d.id] ?? [])]) {
        const built = d.build(make(d.id, over));
        if (d.id === "citation" && built.endsWith("{}")) continue;
        const values = readElement(d, built);
        assert.ok(values, `not readable:\n${built}`);
        assert.equal(d.build(values), built);
      }
    });
  }

  it("keeps the user's values, not just the source", () => {
    const v = make("table", { cells: [["A & B", "50%"], ["", "x_1"]], aligns: ["l", "r"], style: "grid" });
    const back = readElement(def("table"), def("table").build(v))!;
    assert.deepEqual(back.cells, v.cells);
    assert.deepEqual(back.aligns, v.aligns);
    assert.equal(back.style, "grid");
  });

  it("numbers chart rows that have no x value", () => {
    const v = make("plot", { cells: [["x", "A"], ["1", "5"], ["", "6"], ["", ""]] });
    assert.match(def("plot").build(v), /\{\(1,5\) \(2,6\)\}/);
  });

  it("accepts hand-written layout", () => {
    const src = "\\begin{table}[h]\n\\centering\n\\begin{tabular}{|l|c|}\n\\hline\nA&B\\\\ \\hline\n1&2\\\\\n\\hline\n\\end{tabular}\n\\caption{Mine}\n\\label{tab:x}\n\\end{table}";
    const v = readElement(def("table"), src)!;
    assert.equal(v.style, "grid");
    assert.equal(v.captionTop, false);
    assert.deepEqual(v.cells, [["A", "B"], ["1", "2"]]);
  });

  it("refuses source it would damage", () => {
    const bad = [
      "\\begin{table}\n\\centering\n\\begin{tabular}{lc}\nA & B \\\\ % keep me\n\\end{tabular}\n\\end{table}",
      "\\begin{tabular}{lc}\n\\multicolumn{2}{c}{A} \\\\\n1 & 2 \\\\\n\\end{tabular}",
      "\\begin{tabular}{lc}\n\\toprule\na & b \\\\\n\\cmidrule(lr){1-2}\n1 & 2 \\\\\n\\bottomrule\n\\end{tabular}",
      "\\begin{tabular}{l|c}\nA & B \\\\\n\\end{tabular}",
    ];
    for (const b of bad) assert.equal(readElement(def("table"), b), null, b);
    assert.equal(readElement(def("figure"), "\\begin{figure}\n\\includegraphics[angle=90]{a}\n\\end{figure}"), null);
    assert.equal(readElement(def("code"), "\\begin{lstlisting}[language=C, tabsize=2]\nx\n\\end{lstlisting}"), null);
    assert.equal(readElement(def("abstract"), "\\begin{abstract}\nText % note\n\\end{abstract}"), null);
    assert.equal(readElement(def("reference"), "@article{a, month = jan, title = {T}}"), null);
  });

  it("keeps unknown .bib fields", () => {
    const src = '@Book{k, title = "T", isbn = {123}, year = 1999}';
    const v = readElement(def("reference"), src)!;
    assert.match(def("reference").build({ ...v, title: "New" }), /isbn = \{123\}/);
  });
});

describe("finding the element at the cursor", () => {
  const at = (src: string, needle: string) => findElementAt(src, src.indexOf(needle) + 1);
  it("prefers the innermost element, but a table over its tabular", () => {
    const table = def("table").build(make("table"));
    const eq = def("equation").build(make("equation"));
    const src = `\\begin{document}\n${table}\n\\begin{theorem}\n  Text\n  ${eq.split("\n").join("\n  ")}\n\\end{theorem}\n\\end{document}`;
    assert.equal(at(src, "Column 1")!.def.id, "table");
    assert.ok(src.slice(at(src, "Column 1")!.start).startsWith("\\begin{table}"));
    assert.equal(at(src, "mc^2")!.def.id, "equation");
    assert.equal(at(src, "Text")!.def.id, "theorem");
  });
  it("tells figures, groups and charts apart", () => {
    for (const id of ["figure", "subfigures", "plot"]) {
      assert.equal(findElementAt(def(id).build(make(id)), 5)!.def.id, id);
    }
  });
  it("ignores comments and verbatim", () => {
    assert.equal(at("% \\section{No}\ntext", "No"), null);
    assert.equal(at("\\begin{verbatim}\n\\section{No}\n\\end{verbatim}", "No"), null);
  });
  it("reports custom source without values", () => {
    const f = at("\\begin{figure}\nanything\n\\end{figure}", "anything")!;
    assert.equal(f.values, null);
  });
  it("finds the title in a preamble", () => {
    const src = "\\documentclass{article}\n\\title{Hello}\n\\author{Me}\n\\date{\\today}\n\\begin{document}\n\\maketitle\n\\end{document}";
    assert.equal(at(src, "Hello")!.values!.title, "Hello");
    assert.ok(findSingle(src, def("title")));
  });
  it("updates indented blocks in place", () => {
    const src = "\\begin{itemize}\n  \\item x\n    \\begin{equation}\n      a\n    \\end{equation}\n\\end{itemize}";
    const f = at(src, "      a")!;
    const out = applyEdits(src, [planUpdate(src, f, f.def, { ...f.values!, body: "b\n+ c" })]);
    assert.equal(out, src.replace("      a", "      b\n      + c"));
  });
});

describe("placing", () => {
  const table = make("table");
  it("does not split a paragraph", () => {
    const out = insert(DOC, DOC.indexOf("paragraph"), def("table"), table);
    assert.match(out, /still first\.\n\n\\begin\{table\}/);
    assert.match(out, /\\end\{table\}\n\nSecond/);
  });
  it("goes to the end of the text when the cursor is outside it", () => {
    for (const at of [0, DOC.length]) {
      assert.match(insert(DOC, at, def("table"), table), /Second\.\n\n\\begin\{table\}[\s\S]*\\end\{table\}\n\n\\end\{document\}/);
    }
  });
  it("never lands inside a table, formula or listing", () => {
    for (const id of ["table", "equation", "code", "algorithm", "figure"]) {
      const once = insert(DOC, DOC.indexOf("Second"), def(id), make(id));
      const block = def(id).build(make(id));
      const inside = once.indexOf(block) + block.indexOf("\n") + 3;
      const twice = insert(once, inside, def("list"), make("list"));
      assert.ok(twice.includes(block), id);
      assert.ok(twice.indexOf("\\begin{itemize}") > twice.indexOf(block), id);
    }
  });
  it("puts a matrix inside a formula, or gives it one", () => {
    const src = DOC.replace("Second.", "\\[ A =  \\]");
    const inside = insert(src, src.indexOf("A = ") + 4, def("matrix"), make("matrix"));
    assert.match(inside, /\\\[ A = \\begin\{bmatrix\}/);
    const alone = insert(DOC, DOC.indexOf("Second"), def("matrix"), make("matrix"));
    assert.match(alone, /\\\[\n {2}\\begin\{bmatrix\}[\s\S]*\\end\{bmatrix\}\n\\\]/);
  });
  it("points at the element it inserted, wherever that is", () => {
    const spots = [0, DOC.indexOf("First"), DOC.indexOf("Second") + 3, DOC.indexOf("\n\nSecond") + 1, DOC.length];
    for (const d of ELEMENTS.filter((e) => e.placement !== "bib")) {
      for (const at of spots) {
        const v = make(d.id, d.id === "citation" ? { keys: ["a"] } : {});
        const plan = planInsert(DOC, { start: at, end: at }, d, v);
        const out = applyEdits(DOC, plan.edits);
        const start = plan.edits[plan.main]!.start + plan.lead;
        assert.ok(out.slice(start).startsWith(d.build(v).split("\n")[0]!), `${d.id} at ${at}:\n${out}`);
        if (d.id !== "appendix") assert.equal(findElementAt(out, start + 1)?.def.id, d.id, `${d.id} at ${at}`);
      }
    }
  });
  it("wraps the selection", () => {
    const start = DOC.indexOf("Second.");
    const plan = planInsert(DOC, { start, end: start + 7 }, def("quote"), def("quote").defaults(context(), "Second."));
    assert.match(applyEdits(DOC, plan.edits), /first\.\n\n\\begin\{quote\}\n {2}Second\.\n\\end\{quote\}\n\\end\{document\}/);
  });
  it("makes labels unique", () => {
    assert.equal(freshLabel("tab:a", ["tab:a", "tab:a-2"]), "tab:a-3");
  });
});

describe("preamble", () => {
  const add = (src: string, ...pkgs: string[]) => {
    const e = planPreamble(src, pkgs.map((pkg) => ({ pkg })));
    return e ? applyEdits(src, [e]) : src;
  };
  it("adds missing packages once", () => {
    const once = add(DOC, "booktabs", "graphicx", "booktabs");
    assert.match(once, /fontenc\}\n\\usepackage\{booktabs\}\n\\usepackage\{graphicx\}\n/);
    assert.equal(add(once, "booktabs", "graphicx"), once);
  });
  it("recognises packages loaded in lists, with options or by the class", () => {
    assert.equal(planPreamble("\\documentclass{article}\n\\usepackage[a]{x, booktabs}\n\\begin{document}", [{ pkg: "booktabs" }]), null);
    assert.equal(planPreamble("\\documentclass{beamer}\n\\begin{document}", [{ pkg: "amsthm" }]), null);
    assert.ok(planPreamble("\\documentclass{article}\n% \\usepackage{booktabs}\n\\begin{document}", [{ pkg: "booktabs" }]));
  });
  it("copes with one-line and unusual preambles", () => {
    assert.match(add("\\documentclass{article}\\begin{document}x\\end{document}", "booktabs"), /article\}\n\\usepackage\{booktabs\}\n\\begin/);
    assert.match(add("\\documentclass{article}\n\\usepackage[\n  a=b\n]{geometry}\n\\begin{document}", "x"), /\]\{geometry\}\n\\usepackage\{x\}/);
  });
});

it("reads labels, sources and packages across a project", () => {
  const ctx = context({ "main.tex": "\\documentclass{report}\\usepackage{natbib}\\label{a}% \\label{no}", "b.tex": "\\label{b} \\citep{x}", "r.bib": BIB });
  assert.deepEqual(ctx.labels, ["a", "b"]);
  assert.equal(ctx.citations[0]!.key, "ada1843");
  assert.equal(ctx.hasChapters && ctx.hasNatbib && ctx.hasCitations, true);
  assert.equal(bibEntries(BIB).length, 1);
});

const TEX = resolve(import.meta.dirname, "../../../dist-offline/latexeditor-offline/runtime/tex/bin/x86_64-linux");

describe("typesetting", { skip: !existsSync(TEX) && "no bundled TeX Live" }, () => {
  const env = { ...process.env, PATH: `${TEX}:${process.env.PATH}` };
  const compile = (source: string, engine: string, name: string) => {
    const dir = mkdtempSync(join(tmpdir(), "latexeditor-elements-"));
    try {
      writeFileSync(join(dir, "main.tex"), source);
      writeFileSync(join(dir, "references.bib"), BIB);
      try {
        execFileSync("latexmk", ["-norc", engine, "-no-shell-escape", "-interaction=nonstopmode", "-file-line-error", "main.tex"], { cwd: dir, env, stdio: "pipe" });
      } catch {
        const log = existsSync(join(dir, "main.log")) ? readFileSync(join(dir, "main.log"), "utf8") : "";
        assert.fail(`${name} (${engine})\n${log.split("\n").filter((l) => /^(!|\.\/|l\.)/.test(l)).slice(0, 8).join("\n")}\n${source}`);
      }
      const log = readFileSync(join(dir, "main.log"), "utf8");
      assert.doesNotMatch(log, /undefined references|undefined citations/, name);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  const base = "\\documentclass{article}\n\\begin{document}\n\\section{A}\\label{sec:a}\nText.\n\n\\end{document}\n";
  const at = base.indexOf("Text.") + 5;

  for (const d of ELEMENTS.filter((e) => e.placement !== "bib")) {
    it(`${d.id} on its own`, () => {
      const v = make(d.id, d.id === "citation" ? VARIANTS.citation![0] : d.id === "cross-reference" ? { target: "sec:a" } : {});
      let src = insert(base, at, d, v);
      if (d.id === "citation") src = insert(src, 0, def("bibliography"), make("bibliography", { all: false }));
      compile(src, "-pdf", d.id);
    });
  }

  for (const engine of ["-pdf", "-xelatex", "-lualatex"]) {
    it(`everything together with ${engine.slice(1)}`, () => {
      let src = base;
      let n = 0;
      for (const d of ELEMENTS.filter((e) => e.placement !== "bib" && e.id !== "bibliography" && e.id !== "appendix")) {
        for (const over of d.single ? [VARIANTS[d.id]?.[0] ?? {}] : [{}, ...(VARIANTS[d.id] ?? [])]) {
          const v = make(d.id, over);
          if (d.id === "citation" && !v.keys.length) continue;
          if (d.id === "cross-reference") v.target = "sec:a";
          if (typeof v.label === "string" && v.label) v.label = `x:${(n += 1)}`;
          if (d.id === "subfigures") v.images = (v.images as Values[]).map((i) => ({ ...i, label: "" }));
          src = insert(src, src.lastIndexOf("\\end{document}") - 1, d, v);
        }
        if (d.placement === "block") src = insert(src, src.lastIndexOf("\\end{document}") - 1, def("page-break"), make("page-break"));
      }
      src = insert(src, 0, def("bibliography"), make("bibliography", { all: false }));
      assert.equal(canonical(src).includes("undefined"), false);
      compile(src, engine, "everything");
    });
  }
});
