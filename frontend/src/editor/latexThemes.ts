import type * as Monaco from "monaco-editor";

export type EditorThemeId = "ink" | "latex-dark-plus" | "latex-monokai" | "latex-light-plus";

export const EDITOR_THEMES: ReadonlyArray<{ id: EditorThemeId; label: string }> = [
  { id: "ink", label: "Ink" },
  { id: "latex-dark-plus", label: "Dark+ (VS Code)" },
  { id: "latex-monokai", label: "Monokai" },
  { id: "latex-light-plus", label: "Light+ (VS Code)" },
];

interface Palette {
  comment: string;
  keyword: string;
  envKeyword: string;
  envName: string;
  section: string;
  title: string;
  ref: string;
  refKey: string;
  func: string;
  escape: string;
  param: string;
  special: string;
  option: string;
  operator: string;
  number: string;
  mathDelim: string;
  mathFunc: string;
  mathVar: string;
  mathNumber: string;
  mathOperator: string;
  mathText: string;
  verbatim: string;
  pkg: string;
  delimiter: string;
  string: string;
  identifier: string;
}

function tokenRules(p: Palette): Monaco.editor.ITokenThemeRule[] {
  const c = (hex: string) => hex.replace(/^#/, "");
  return [
    // LaTeX
    { token: "comment.latex", foreground: c(p.comment), fontStyle: "italic" },
    { token: "keyword.control.latex", foreground: c(p.keyword) },
    { token: "keyword.control.env.latex", foreground: c(p.envKeyword) },
    { token: "type.identifier.env.latex", foreground: c(p.envName) },
    { token: "type.identifier.package.latex", foreground: c(p.pkg) },
    { token: "keyword.section.latex", foreground: c(p.section), fontStyle: "bold" },
    { token: "string.title.latex", foreground: c(p.title), fontStyle: "bold" },
    { token: "support.function.ref.latex", foreground: c(p.ref) },
    { token: "variable.ref.latex", foreground: c(p.refKey), fontStyle: "underline" },
    { token: "entity.name.function.latex", foreground: c(p.func) },
    { token: "constant.character.escape.latex", foreground: c(p.escape) },
    { token: "variable.parameter.latex", foreground: c(p.param) },
    { token: "operator.special.latex", foreground: c(p.special) },
    { token: "string.option.latex", foreground: c(p.option) },
    { token: "operator.latex", foreground: c(p.operator) },
    { token: "number.latex", foreground: c(p.number) },
    { token: "delimiter.math.latex", foreground: c(p.mathDelim), fontStyle: "bold" },
    { token: "support.function.math.latex", foreground: c(p.mathFunc) },
    { token: "variable.math.latex", foreground: c(p.mathVar), fontStyle: "italic" },
    { token: "number.math.latex", foreground: c(p.mathNumber) },
    { token: "operator.math.latex", foreground: c(p.mathOperator) },
    { token: "string.math.text.latex", foreground: c(p.mathText) },
    { token: "string.verbatim.latex", foreground: c(p.verbatim) },
    { token: "delimiter.curly.latex", foreground: c(p.delimiter) },
    { token: "delimiter.square.latex", foreground: c(p.delimiter) },
    { token: "delimiter.parenthesis.latex", foreground: c(p.delimiter) },
    { token: "delimiter.latex", foreground: c(p.delimiter) },
    // BibTeX
    { token: "comment.bibtex", foreground: c(p.comment), fontStyle: "italic" },
    { token: "keyword.bibtex", foreground: c(p.keyword), fontStyle: "bold" },
    { token: "type.identifier.bibtex", foreground: c(p.envName) },
    { token: "variable.parameter.bibtex", foreground: c(p.param) },
    { token: "string.bibtex", foreground: c(p.string) },
    { token: "constant.character.escape.bibtex", foreground: c(p.escape) },
    { token: "number.bibtex", foreground: c(p.number) },
    { token: "operator.bibtex", foreground: c(p.operator) },
    { token: "identifier.bibtex", foreground: c(p.identifier) },
    { token: "delimiter.bibtex", foreground: c(p.delimiter) },
    { token: "delimiter.bracket.bibtex", foreground: c(p.delimiter) },
  ];
}

const DARK_PLUS: Palette = {
  comment: "#6A9955",
  keyword: "#C586C0",
  envKeyword: "#C586C0",
  envName: "#4EC9B0",
  section: "#569CD6",
  title: "#D7BA7D",
  ref: "#4FC1FF",
  refKey: "#9CDCFE",
  func: "#DCDCAA",
  escape: "#D7BA7D",
  param: "#9CDCFE",
  special: "#D16969",
  option: "#CE9178",
  operator: "#D4D4D4",
  number: "#B5CEA8",
  mathDelim: "#DA70D6",
  mathFunc: "#569CD6",
  mathVar: "#9CDCFE",
  mathNumber: "#B5CEA8",
  mathOperator: "#D4D4D4",
  mathText: "#CE9178",
  verbatim: "#CE9178",
  pkg: "#4EC9B0",
  delimiter: "#D4D4D4",
  string: "#CE9178",
  identifier: "#DCDCAA",
};

const MONOKAI: Palette = {
  comment: "#88846F",
  keyword: "#F92672",
  envKeyword: "#F92672",
  envName: "#66D9EF",
  section: "#F92672",
  title: "#E6DB74",
  ref: "#66D9EF",
  refKey: "#FD971F",
  func: "#A6E22E",
  escape: "#AE81FF",
  param: "#FD971F",
  special: "#F92672",
  option: "#E6DB74",
  operator: "#F8F8F2",
  number: "#AE81FF",
  mathDelim: "#FD971F",
  mathFunc: "#66D9EF",
  mathVar: "#F8F8F2",
  mathNumber: "#AE81FF",
  mathOperator: "#F92672",
  mathText: "#E6DB74",
  verbatim: "#E6DB74",
  pkg: "#A6E22E",
  delimiter: "#F8F8F2",
  string: "#E6DB74",
  identifier: "#A6E22E",
};

const LIGHT_PLUS: Palette = {
  comment: "#008000",
  keyword: "#AF00DB",
  envKeyword: "#AF00DB",
  envName: "#267F99",
  section: "#0000FF",
  title: "#A31515",
  ref: "#0070C1",
  refKey: "#001080",
  func: "#795E26",
  escape: "#EE0000",
  param: "#001080",
  special: "#CD3131",
  option: "#A31515",
  operator: "#000000",
  number: "#098658",
  mathDelim: "#AF00DB",
  mathFunc: "#0000FF",
  mathVar: "#001080",
  mathNumber: "#098658",
  mathOperator: "#000000",
  mathText: "#A31515",
  verbatim: "#A31515",
  pkg: "#267F99",
  delimiter: "#000000",
  string: "#A31515",
  identifier: "#795E26",
};

const DARK_PLUS_COLORS: Monaco.editor.IColors = {
  "editor.background": "#1E1E1E",
  "editor.foreground": "#D4D4D4",
  "editorLineNumber.foreground": "#858585",
  "editorLineNumber.activeForeground": "#C6C6C6",
  "editorCursor.foreground": "#AEAFAD",
  "editor.selectionBackground": "#264F78",
  "editor.inactiveSelectionBackground": "#3A3D41",
  "editor.selectionHighlightBackground": "#ADD6FF26",
  "editor.wordHighlightBackground": "#575757B8",
  "editor.findMatchBackground": "#515C6A",
  "editor.findMatchHighlightBackground": "#EA5C0055",
  "editor.lineHighlightBackground": "#FFFFFF0A",
  "editor.lineHighlightBorder": "#282828",
  "editorIndentGuide.background1": "#404040",
  "editorIndentGuide.activeBackground1": "#707070",
  "editorWhitespace.foreground": "#E3E4E229",
  "editorBracketMatch.background": "#0064001A",
  "editorBracketMatch.border": "#888888",
  "editorBracketHighlight.foreground1": "#FFD700",
  "editorBracketHighlight.foreground2": "#DA70D6",
  "editorBracketHighlight.foreground3": "#179FFF",
  "editorBracketHighlight.foreground4": "#FFD700",
  "editorBracketHighlight.foreground5": "#DA70D6",
  "editorBracketHighlight.foreground6": "#179FFF",
  "editorBracketHighlight.unexpectedBracket.foreground": "#FF1212CC",
  "editorBracketPairGuide.activeBackground1": "#FFD70080",
  "editorBracketPairGuide.activeBackground2": "#DA70D680",
  "editorBracketPairGuide.activeBackground3": "#179FFF80",
  "editorGutter.background": "#1E1E1E",
  "editorWidget.background": "#252526",
  "editorSuggestWidget.background": "#252526",
  "editorSuggestWidget.selectedBackground": "#04395E",
  "editorHoverWidget.background": "#252526",
  "scrollbarSlider.background": "#79797966",
  "scrollbarSlider.hoverBackground": "#646464B3",
};

const MONOKAI_COLORS: Monaco.editor.IColors = {
  "editor.background": "#272822",
  "editor.foreground": "#F8F8F2",
  "editorLineNumber.foreground": "#90908A",
  "editorLineNumber.activeForeground": "#C2C2BF",
  "editorCursor.foreground": "#F8F8F0",
  "editor.selectionBackground": "#878B9180",
  "editor.inactiveSelectionBackground": "#48473E",
  "editor.selectionHighlightBackground": "#575B6180",
  "editor.wordHighlightBackground": "#4A4A7680",
  "editor.findMatchBackground": "#FFE79266",
  "editor.lineHighlightBackground": "#3E3D32",
  "editorIndentGuide.background1": "#464741",
  "editorIndentGuide.activeBackground1": "#767771",
  "editorWhitespace.foreground": "#464741",
  "editorBracketMatch.background": "#49483E",
  "editorBracketMatch.border": "#888888",
  "editorBracketHighlight.foreground1": "#F8F8F2",
  "editorBracketHighlight.foreground2": "#A6E22E",
  "editorBracketHighlight.foreground3": "#66D9EF",
  "editorBracketHighlight.foreground4": "#FD971F",
  "editorBracketHighlight.foreground5": "#AE81FF",
  "editorBracketHighlight.foreground6": "#F92672",
  "editorBracketHighlight.unexpectedBracket.foreground": "#F92672",
  "editorGutter.background": "#272822",
  "editorWidget.background": "#1E1F1C",
  "editorSuggestWidget.background": "#272822",
  "editorSuggestWidget.selectedBackground": "#414339",
  "editorHoverWidget.background": "#414339",
  "scrollbarSlider.background": "#79797966",
};

const LIGHT_PLUS_COLORS: Monaco.editor.IColors = {
  "editor.background": "#FFFFFF",
  "editor.foreground": "#000000",
  "editorLineNumber.foreground": "#237893",
  "editorLineNumber.activeForeground": "#0B216F",
  "editorCursor.foreground": "#000000",
  "editor.selectionBackground": "#ADD6FF",
  "editor.inactiveSelectionBackground": "#E5EBF1",
  "editor.selectionHighlightBackground": "#ADD6FF80",
  "editor.wordHighlightBackground": "#57575740",
  "editor.findMatchBackground": "#A8AC94",
  "editor.lineHighlightBackground": "#0000000A",
  "editor.lineHighlightBorder": "#EEEEEE",
  "editorIndentGuide.background1": "#D3D3D3",
  "editorIndentGuide.activeBackground1": "#939393",
  "editorWhitespace.foreground": "#33333333",
  "editorBracketMatch.background": "#0064001A",
  "editorBracketMatch.border": "#B9B9B9",
  "editorBracketHighlight.foreground1": "#0431FA",
  "editorBracketHighlight.foreground2": "#319331",
  "editorBracketHighlight.foreground3": "#7B3814",
  "editorBracketHighlight.foreground4": "#0431FA",
  "editorBracketHighlight.foreground5": "#319331",
  "editorBracketHighlight.foreground6": "#7B3814",
  "editorBracketHighlight.unexpectedBracket.foreground": "#FF1212CC",
  "editorGutter.background": "#FFFFFF",
  "editorWidget.background": "#F3F3F3",
  "editorSuggestWidget.background": "#F3F3F3",
  "editorSuggestWidget.selectedBackground": "#D6EBFF",
  "editorHoverWidget.background": "#F3F3F3",
};

export function registerLatexThemes(monaco: typeof import("monaco-editor")): void {
  // defineTheme is idempotent: re-defining under HMR simply replaces the theme.
  monaco.editor.defineTheme("ink", {
    base: "vs-dark",
    inherit: true,
    rules: tokenRules({
      ...DARK_PLUS, comment: "#91a4b7", keyword: "#90bcff", envKeyword: "#baabff",
      envName: "#79dec9", section: "#ffae91", title: "#ffd074", func: "#98caff",
      pkg: "#79dec9", delimiter: "#a9bbd4", option: "#f6ad97", mathVar: "#92e4cf",
    }),
    colors: {
      ...DARK_PLUS_COLORS,
      "editor.background": "#151E2B", "editorGutter.background": "#151E2B",
      "editor.foreground": "#E3EBF5", "editor.lineHighlightBackground": "#202D40",
      "editorLineNumber.foreground": "#8496AF", "editorLineNumber.activeForeground": "#FFD074",
      "editorCursor.foreground": "#FFD074", "editor.selectionBackground": "#37567B",
    },
  });
  monaco.editor.defineTheme("latex-dark-plus", {
    base: "vs-dark",
    inherit: true,
    rules: tokenRules(DARK_PLUS),
    colors: DARK_PLUS_COLORS,
  });
  monaco.editor.defineTheme("latex-monokai", {
    base: "vs-dark",
    inherit: true,
    rules: [
      { token: "comment", foreground: "88846F", fontStyle: "italic" },
      { token: "keyword", foreground: "F92672" },
      { token: "string", foreground: "E6DB74" },
      { token: "number", foreground: "AE81FF" },
      { token: "type", foreground: "66D9EF", fontStyle: "italic" },
      ...tokenRules(MONOKAI),
    ],
    colors: MONOKAI_COLORS,
  });
  monaco.editor.defineTheme("latex-light-plus", {
    base: "vs",
    inherit: true,
    rules: tokenRules(LIGHT_PLUS),
    colors: LIGHT_PLUS_COLORS,
  });
}

const LANGUAGE_BY_EXTENSION: Record<string, string> = {
  tex: "latex",
  sty: "latex",
  cls: "latex",
  ltx: "latex",
  dtx: "latex",
  ins: "latex",
  bib: "bibtex",
  md: "markdown",
  markdown: "markdown",
  json: "json",
  py: "python",
  js: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  jsx: "javascript",
  ts: "typescript",
  tsx: "typescript",
  css: "css",
  html: "html",
  htm: "html",
  sh: "shell",
  bash: "shell",
  yml: "yaml",
  yaml: "yaml",
  xml: "xml",
};

export function detectMonacoLanguage(path: string): string {
  const name = path.split(/[\\/]/).pop() ?? "";
  const dot = name.lastIndexOf(".");
  if (dot <= 0 && !name.startsWith(".")) return "plaintext";
  const ext = name.slice(dot + 1).toLowerCase();
  return LANGUAGE_BY_EXTENSION[ext] ?? "plaintext";
}
