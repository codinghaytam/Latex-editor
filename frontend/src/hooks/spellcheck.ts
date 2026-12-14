import nspell from "nspell";
import type { editor } from "monaco-editor";
import type { SpellLang } from "../api/client";

type SpellChecker = ReturnType<typeof nspell>;

const WORD_RE = /[A-Za-zÀ-ÖØ-öø-ÿ']{3,}/g;

const DICT_PATHS: Record<SpellLang, { aff: string; dic: string }> = {
  en: { aff: "/dicts/en/index.aff", dic: "/dicts/en/index.dic" },
  fr: { aff: "/dicts/fr/index.aff", dic: "/dicts/fr/index.dic" },
};

const PROSE_EXTENSIONS = new Set(["tex", "md", "markdown", "txt"]);
const LATEX_EXTENSIONS = new Set(["tex", "ltx", "sty", "cls", "dtx", "ins"]);
const MARKDOWN_EXTENSIONS = new Set(["md", "markdown"]);

function extensionOf(path: string): string {
  const name = path.split(/[\\/]/).pop() ?? "";
  const dot = name.lastIndexOf(".");
  return dot < 0 ? "" : name.slice(dot + 1).toLowerCase();
}

/** Whether a file holds prose that should be spellchecked. */
export function isProseFile(path: string): boolean {
  return PROSE_EXTENSIONS.has(extensionOf(path));
}

const cache = new Map<SpellLang, Promise<SpellChecker>>();

async function loadText(url: string): Promise<string> {
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error("Could not load the spellcheck dictionary.");
  }
  return res.text();
}

function loadDictionary(lang: SpellLang): Promise<SpellChecker> {
  const existing = cache.get(lang);
  if (existing) return existing;

  const paths = DICT_PATHS[lang];
  const promise = (async () => {
    const [aff, dic] = await Promise.all([loadText(paths.aff), loadText(paths.dic)]);
    return nspell({ aff, dic });
  })();

  cache.set(lang, promise);
  promise.catch(() => cache.delete(lang));
  return promise;
}

// ---------------------------------------------------------------------------
// LaTeX masking: replace non-prose regions by spaces of equal length so that
// character offsets in the masked text map 1:1 onto the original model.
// ---------------------------------------------------------------------------

const MATH_ENVS = new Set([
  "equation", "equation*", "align", "align*", "gather", "gather*", "multline", "multline*",
  "eqnarray", "eqnarray*", "flalign", "flalign*", "alignat", "alignat*", "math", "displaymath",
]);

const VERBATIM_ENVS = new Set([
  "verbatim", "verbatim*", "Verbatim", "Verbatim*", "lstlisting", "minted", "comment",
  "filecontents", "filecontents*",
]);

/** Environments whose first mandatory argument after \begin{env} is a spec, not prose. */
const ENV_SPEC_ARGS: Record<string, number> = {
  tabular: 1,
  "tabular*": 2,
  tabularx: 2,
  tabulary: 2,
  longtable: 1,
  array: 1,
  minipage: 1,
  multicols: 1,
  wrapfigure: 2,
  subfigure: 1,
};

/** Commands whose leading brace arguments are not prose: name -> number of args to mask. */
const NON_PROSE_ARGS: Record<string, number> = {
  documentclass: 1,
  usepackage: 1,
  RequirePackage: 1,
  begin: 1,
  end: 1,
  label: 1,
  ref: 1,
  eqref: 1,
  pageref: 1,
  autoref: 1,
  cref: 1,
  Cref: 1,
  nameref: 1,
  vref: 1,
  cite: 1,
  citep: 1,
  citet: 1,
  citeauthor: 1,
  citeyear: 1,
  parencite: 1,
  textcite: 1,
  autocite: 1,
  footcite: 1,
  nocite: 1,
  bibitem: 1,
  input: 1,
  include: 1,
  includeonly: 1,
  includegraphics: 1,
  bibliography: 1,
  bibliographystyle: 1,
  addbibresource: 1,
  url: 1,
  href: 1,
  texttt: 1,
  color: 1,
  textcolor: 1,
  pagecolor: 1,
  definecolor: 3,
  setlength: 2,
  addtolength: 2,
  setcounter: 2,
  newcommand: 1,
  renewcommand: 1,
  providecommand: 1,
  newenvironment: 1,
  renewenvironment: 1,
  DeclareMathOperator: 2,
  newtheorem: 1,
  hspace: 1,
  vspace: 1,
  pagestyle: 1,
  thispagestyle: 1,
  hypersetup: 1,
  lstset: 1,
  graphicspath: 1,
};

function isLetter(ch: string | undefined): boolean {
  return ch !== undefined && /[A-Za-z@]/.test(ch);
}

class Masker {
  private readonly out: string[];

  constructor(private readonly text: string) {
    this.out = text.split("");
  }

  mask(start: number, end: number): void {
    const stop = Math.min(end, this.text.length);
    for (let k = Math.max(0, start); k < stop; k++) {
      if (this.out[k] !== "\n") this.out[k] = " ";
    }
  }

  result(): string {
    return this.out.join("");
  }
}

/** Index just after a balanced {...} group starting at `i` (which must be "{"), or -1. */
function skipBraceGroup(text: string, i: number): number {
  if (text[i] !== "{") return -1;
  let depth = 0;
  for (let j = i; j < text.length; j++) {
    const ch = text[j];
    if (ch === "\\") {
      j++;
      continue;
    }
    if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) return j + 1;
    }
  }
  return text.length;
}

/** Index just after a [...] group starting at `i` (which must be "["), or -1. */
function skipBracketGroup(text: string, i: number): number {
  if (text[i] !== "[") return -1;
  let depth = 0;
  for (let j = i; j < text.length; j++) {
    const ch = text[j];
    if (ch === "\\") {
      j++;
      continue;
    }
    if (ch === "{") depth++;
    else if (ch === "}") depth--;
    else if (ch === "]" && depth <= 0) return j + 1;
    else if (ch === "\n" && text[j + 1] === "\n") return j;
  }
  return text.length;
}

function skipSpaces(text: string, i: number): number {
  let j = i;
  while (j < text.length && (text[j] === " " || text[j] === "\t")) j++;
  return j;
}

/** Skip `count` mandatory {...} args, interleaved with optional [...] args. */
function skipArgs(text: string, i: number, count: number): number {
  let j = i;
  let remaining = count;
  while (j < text.length) {
    const k = skipSpaces(text, j);
    if (text[k] === "[") {
      j = skipBracketGroup(text, k);
      continue;
    }
    if (remaining > 0 && text[k] === "{") {
      j = skipBraceGroup(text, k);
      remaining--;
      continue;
    }
    break;
  }
  return j;
}

/** End of a math region whose body starts at `from`, closed by `close`; honours `\` escapes. */
function findMathClose(text: string, from: number, close: string): number {
  for (let j = from; j < text.length; j++) {
    const ch = text[j];
    if (text.startsWith(close, j)) return j + close.length;
    if (ch === "\\") {
      j++;
      continue;
    }
    // An empty line ends a paragraph, and with it any unterminated inline math.
    if (ch === "\n" && /^\n[ \t]*\n/.test(text.slice(j, j + 64))) return j;
  }
  return text.length;
}

export function maskLatex(text: string): string {
  const m = new Masker(text);
  const n = text.length;
  let i = 0;

  while (i < n) {
    const ch = text[i];

    if (ch === "%") {
      const eol = text.indexOf("\n", i);
      const end = eol < 0 ? n : eol;
      m.mask(i, end);
      i = end;
      continue;
    }

    if (ch === "$") {
      const display = text[i + 1] === "$";
      const end = findMathClose(text, i + (display ? 2 : 1), display ? "$$" : "$");
      m.mask(i, end);
      i = end;
      continue;
    }

    if (ch !== "\\") {
      i++;
      continue;
    }

    const next = text[i + 1];
    if (next === "[" || next === "(") {
      const end = findMathClose(text, i + 2, next === "[" ? "\\]" : "\\)");
      m.mask(i, end);
      i = end;
      continue;
    }
    if (!isLetter(next)) {
      // Control symbol: \\, \%, \$, \&, \{, ...
      m.mask(i, i + 2);
      i += 2;
      continue;
    }

    let j = i + 1;
    while (j < n && isLetter(text[j])) j++;
    const name = text.slice(i + 1, j);
    if (text[j] === "*") j++;

    if (name === "verb") {
      const delim = text[j];
      let end = j + 1;
      if (delim !== undefined && delim !== "\n") {
        const close = text.indexOf(delim, j + 1);
        const eol = text.indexOf("\n", j + 1);
        end = close >= 0 && (eol < 0 || close < eol) ? close + 1 : eol < 0 ? n : eol;
      }
      m.mask(i, end);
      i = end;
      continue;
    }

    if (name === "begin") {
      const k = skipSpaces(text, j);
      if (text[k] === "{") {
        const close = text.indexOf("}", k);
        const env = close >= 0 ? text.slice(k + 1, close) : "";
        if (VERBATIM_ENVS.has(env) || MATH_ENVS.has(env)) {
          const endTag = `\\end{${env}}`;
          const at = text.indexOf(endTag, close);
          const end = at < 0 ? n : at + endTag.length;
          m.mask(i, end);
          i = end;
          continue;
        }
        const extra = ENV_SPEC_ARGS[env] ?? 0;
        const end = skipArgs(text, j, 1 + extra);
        m.mask(i, end);
        i = end;
        continue;
      }
    }

    const argCount = NON_PROSE_ARGS[name];
    if (argCount !== undefined) {
      const end = skipArgs(text, j, argCount);
      m.mask(i, end);
      i = end;
      continue;
    }

    // Any other control word: mask just the command name.
    m.mask(i, j);
    i = j;
  }

  return m.result();
}

function maskMarkdown(text: string): string {
  return text
    .replace(/```[\s\S]*?(```|$)/g, (s) => s.replace(/[^\n]/g, " "))
    .replace(/`[^`\n]*`/g, (s) => " ".repeat(s.length))
    .replace(/\]\([^)\n]*\)/g, (s) => " ".repeat(s.length))
    .replace(/https?:\/\/\S+/g, (s) => " ".repeat(s.length));
}

function prepareText(text: string, path: string): string {
  const ext = extensionOf(path);
  if (LATEX_EXTENSIONS.has(ext)) return maskLatex(text);
  if (MARKDOWN_EXTENSIONS.has(ext)) return maskMarkdown(text);
  return text;
}

function shouldSkipWord(text: string, word: string, index: number): boolean {
  if (/^[A-Z]{2,}$/.test(word)) return true;
  if (index > 0 && text[index - 1] === "\\") return true;
  if (word.includes("@")) return true;
  return false;
}

export async function applySpellMarkers(
  monaco: typeof import("monaco-editor"),
  model: editor.ITextModel,
  lang: SpellLang,
  isStale?: () => boolean
): Promise<void> {
  if (model.isDisposed()) return;

  const path = model.uri.path;
  if (!isProseFile(path)) {
    if (!isStale?.()) monaco.editor.setModelMarkers(model, "spellcheck", []);
    return;
  }

  let checker: SpellChecker;
  try {
    checker = await loadDictionary(lang);
  } catch {
    if (model.isDisposed() || isStale?.()) return;
    monaco.editor.setModelMarkers(model, "spellcheck", []);
    return;
  }

  if (model.isDisposed() || isStale?.()) return;

  const text = prepareText(model.getValue(), path);
  const markers: editor.IMarkerData[] = [];
  const re = new RegExp(WORD_RE);
  let match: RegExpExecArray | null;

  while ((match = re.exec(text)) !== null) {
    // Trim quote-style apostrophes (``like this'') so only the word is checked.
    const raw = match[0];
    const lead = raw.length - raw.replace(/^'+/, "").length;
    const word = raw.replace(/^'+|'+$/g, "");
    if (word.length < 3) continue;
    const index = match.index + lead;
    if (shouldSkipWord(text, word, index)) continue;
    if (checker.correct(word)) continue;

    const start = model.getPositionAt(index);
    const end = model.getPositionAt(index + word.length);
    markers.push({
      severity: monaco.MarkerSeverity.Info,
      message: lang === "fr" ? "Mot inconnu" : "Unknown word",
      startLineNumber: start.lineNumber,
      startColumn: start.column,
      endLineNumber: end.lineNumber,
      endColumn: end.column,
    });
    if (markers.length >= 300) break;
  }

  if (model.isDisposed() || isStale?.()) return;
  monaco.editor.setModelMarkers(model, "spellcheck", markers);
}
