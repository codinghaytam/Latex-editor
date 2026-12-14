import type * as Monaco from "monaco-editor";

type MonacoApi = typeof import("monaco-editor");

// ---------------------------------------------------------------------------
// Shared vocabularies
// ---------------------------------------------------------------------------

export const MATH_ENVIRONMENTS = [
  "equation",
  "equation*",
  "align",
  "align*",
  "gather",
  "gather*",
  "multline",
  "multline*",
  "eqnarray",
  "eqnarray*",
  "flalign",
  "flalign*",
  "alignat",
  "alignat*",
  "math",
  "displaymath",
] as const;

export const VERBATIM_ENVIRONMENTS = [
  "verbatim",
  "verbatim*",
  "Verbatim",
  "Verbatim*",
  "lstlisting",
  "minted",
  "comment",
  "filecontents",
  "filecontents*",
] as const;

const withStars = (names: string[]): string[] => names.flatMap((n) => [n, `${n}*`]);
const asCommands = (names: string[]): string[] => names.map((n) => `\\${n}`);

/** Preamble / definition keywords whose arguments are file or package names. */
const FILE_ARG_KEYWORDS = asCommands([
  "documentclass",
  "usepackage",
  "RequirePackage",
  "ProvidesPackage",
  "ProvidesClass",
  "input",
  "include",
  "includeonly",
  "bibliography",
  "bibliographystyle",
  "addbibresource",
]);

/** Remaining control keywords (definitions, conditionals, catcode tricks). */
const CONTROL_KEYWORDS = asCommands([
  "newcommand",
  "renewcommand",
  "providecommand",
  "newenvironment",
  "renewenvironment",
  "DeclareMathOperator",
  "DeclareRobustCommand",
  "NewDocumentCommand",
  "RenewDocumentCommand",
  "newtheorem",
  "def",
  "edef",
  "gdef",
  "xdef",
  "let",
  "makeatletter",
  "makeatother",
  "if",
  "ifx",
  "ifnum",
  "ifdim",
  "else",
  "elseif",
  "fi",
  "or",
  "relax",
  "expandafter",
]);

const SECTION_WITH_ARG = asCommands(
  withStars(["part", "chapter", "section", "subsection", "subsubsection", "paragraph", "subparagraph", "title", "author", "date"])
);

const SECTION_NO_ARG = asCommands(withStars(["maketitle", "tableofcontents", "listoffigures", "listoftables", "appendix"]));

const REF_KEYWORDS = asCommands(
  withStars([
    "label",
    "ref",
    "eqref",
    "pageref",
    "autoref",
    "cref",
    "Cref",
    "nameref",
    "vref",
    "cite",
    "citep",
    "citet",
    "citeauthor",
    "citeyear",
    "parencite",
    "textcite",
    "autocite",
    "footcite",
    "nocite",
    "url",
    "href",
    "hyperref",
    "bibitem",
  ])
);

const keywordGroup = (words: string[]): string => words.map((w) => w.replace(/[\\*]/g, "\\$&")).join("|");

// ---------------------------------------------------------------------------
// LaTeX Monarch grammar
// ---------------------------------------------------------------------------

const ESCAPE_RE = /\\[\\%$&#_{}~^,;:!/ |]/;
const MATH_TEXT_RE = /(\\(?:text|textrm|textbf|textit|textsf|texttt|textup|textnormal|mbox|hbox|intertext))(\s*)(\{)/;
const UNIT = "(?:pt|mm|cm|in|ex|em|bp|pc|dd|cc|sp|mu|px)";

const latexMonarch: Monaco.languages.IMonarchLanguage = {
  defaultToken: "",
  tokenPostfix: "",
  fileArgKeywords: FILE_ARG_KEYWORDS,
  controlKeywords: CONTROL_KEYWORDS,
  sectionWithArg: SECTION_WITH_ARG,
  sectionNoArg: SECTION_NO_ARG,
  refKeywords: REF_KEYWORDS,
  mathEnvs: keywordGroup([...MATH_ENVIRONMENTS]),
  verbatimEnvs: keywordGroup([...VERBATIM_ENVIRONMENTS]),
  escapes: ESCAPE_RE,
  tokenizer: {
    root: [
      { include: "@comments" },
      { include: "@verb" },

      // Verbatim-like environments: raw text until the matching \end{...}.
      [
        /(\\begin)(\s*)(\{)(@verbatimEnvs)(\})((?:\[[^\]]*\])?(?:\{[\w+#.-]*\})?)/,
        [
          "keyword.control.env.latex",
          "",
          "delimiter.curly.latex",
          "type.identifier.env.latex",
          // The transition sits on "}" because Monarch skips actions of an empty trailing group at EOL.
          { token: "delimiter.curly.latex", next: "@verbatimEnv.$4" },
          "string.option.latex",
        ],
      ],

      // Math environments: full math highlighting until the matching \end{...}.
      [
        /(\\begin)(\s*)(\{)(@mathEnvs)(\})/,
        [
          "keyword.control.env.latex",
          "",
          "delimiter.curly.latex",
          "type.identifier.env.latex",
          { token: "delimiter.curly.latex", next: "@mathEnv.$4" },
        ],
      ],

      // Generic environment boundaries.
      [
        /(\\(?:begin|end))(\s*)(\{)([^}]*)(\})/,
        [
          "keyword.control.env.latex",
          "",
          "delimiter.curly.latex",
          "type.identifier.env.latex",
          { token: "delimiter.curly.latex", next: "@cmdArgs" },
        ],
      ],

      { include: "@mathStart" },
      [/@escapes/, "constant.character.escape.latex"],

      // Control sequences.
      [
        /\\[a-zA-Z@]+\*?/,
        {
          cases: {
            "@fileArgKeywords": { token: "keyword.control.latex", next: "@fileArgs" },
            "@controlKeywords": { token: "keyword.control.latex", next: "@cmdArgs" },
            "@sectionWithArg": { token: "keyword.section.latex", next: "@sectionArg" },
            "@sectionNoArg": "keyword.section.latex",
            "@refKeywords": { token: "support.function.ref.latex", next: "@refArg" },
            "@default": { token: "entity.name.function.latex", next: "@cmdArgs" },
          },
        },
      ],
      [/\\./, "constant.character.escape.latex"],

      { include: "@textCommon" },
    ],

    comments: [[/%.*$/, "comment.latex"]],

    verb: [
      [/(\\verb\*?)([^a-zA-Z\s*])(.*?)(\2)/, ["keyword.control.latex", "string.verbatim.latex", "string.verbatim.latex", "string.verbatim.latex"]],
      [/(\\verb\*?)([^a-zA-Z\s*])(.*)$/, ["keyword.control.latex", "string.verbatim.latex", "string.verbatim.latex"]],
    ],

    textCommon: [
      [/#[1-9]/, "variable.parameter.latex"],
      [/[&~#^_]/, "operator.special.latex"],
      [/[{}]/, "delimiter.curly.latex"],
      [/[[\]]/, "delimiter.square.latex"],
      [/[()]/, "delimiter.parenthesis.latex"],
      [/[a-zA-Z][a-zA-Z0-9]*/, ""],
      [new RegExp(`\\d+(?:\\.\\d+)?${UNIT}?|\\.\\d+${UNIT}?`), "number.latex"],
      [/\s+/, ""],
      [/[^\\%${}[\]()&~#^_a-zA-Z0-9\s]+/, ""],
    ],

    // After a control word: optional [..] arguments directly attached.
    cmdArgs: [
      [/\[/, { token: "delimiter.square.latex", next: "@optArg" }],
      [/[^[]/, { token: "@rematch", next: "@pop" }],
    ],

    // \usepackage[opts]{pkg1,pkg2}, \documentclass, \input{file}, ...
    fileArgs: [
      [/\s+/, ""],
      [/\[/, { token: "delimiter.square.latex", next: "@optArg" }],
      [/\{/, { token: "delimiter.curly.latex", switchTo: "@fileName" }],
      [/./, { token: "@rematch", next: "@pop" }],
    ],
    fileName: [
      [/\}/, { token: "delimiter.curly.latex", next: "@pop" }],
      [/,/, "delimiter.latex"],
      [/%.*$/, "comment.latex"],
      [/\s+/, ""],
      [/[^},%\s]+/, "type.identifier.package.latex"],
    ],

    // \section*[short]{Title with $math$ and \commands}
    sectionArg: [
      [/\s+/, ""],
      [/\[/, { token: "delimiter.square.latex", next: "@optArg" }],
      [/\{/, { token: "delimiter.curly.latex", switchTo: "@sectionTitle" }],
      [/./, { token: "@rematch", next: "@pop" }],
    ],
    sectionTitle: [
      [/%.*$/, "comment.latex"],
      { include: "@verb" },
      { include: "@mathStart" },
      [/@escapes/, "constant.character.escape.latex"],
      [/\\[a-zA-Z@]+\*?/, "entity.name.function.latex"],
      [/\{/, { token: "delimiter.curly.latex", next: "@sectionTitle" }],
      [/\}/, { token: "delimiter.curly.latex", next: "@pop" }],
      [/[^\\{}$%]+/, "string.title.latex"],
      [/./, "string.title.latex"],
    ],

    // \ref{key}, \cite[p.~4]{a,b}, \url{...}
    refArg: [
      [/\s+/, ""],
      [/\[/, { token: "delimiter.square.latex", next: "@optArg" }],
      [/\{/, { token: "delimiter.curly.latex", switchTo: "@refKey" }],
      [/./, { token: "@rematch", next: "@pop" }],
    ],
    refKey: [
      [/\}/, { token: "delimiter.curly.latex", next: "@pop" }],
      [/,/, "delimiter.latex"],
      [/\s+/, ""],
      [/[^},\s]+/, "variable.ref.latex"],
    ],

    // [key=value, 11pt, width=0.8\textwidth]
    optArg: [
      [/\]/, { token: "delimiter.square.latex", next: "@pop" }],
      [/%.*$/, "comment.latex"],
      { include: "@mathStart" },
      [/@escapes/, "constant.character.escape.latex"],
      [/\\[a-zA-Z@]+\*?/, "entity.name.function.latex"],
      [/[a-zA-Z@][\w@ .-]*?(?=\s*=)/, "variable.parameter.latex"],
      [/=/, "operator.latex"],
      [/,/, "delimiter.latex"],
      [/\{/, { token: "delimiter.curly.latex", next: "@optBrace" }],
      [/}/, "delimiter.curly.latex"],
      [new RegExp(`-?(?:\\d+(?:\\.\\d+)?|\\.\\d+)${UNIT}?`), "number.latex"],
      [/[a-zA-Z][\w.:/+-]*/, "string.option.latex"],
      [/\s+/, ""],
      [/[^\]\\,={}$%\s]+/, "string.option.latex"],
    ],
    optBrace: [
      [/\}/, { token: "delimiter.curly.latex", next: "@pop" }],
      [/\{/, { token: "delimiter.curly.latex", next: "@optBrace" }],
      [/@escapes/, "constant.character.escape.latex"],
      [/\\[a-zA-Z@]+\*?/, "entity.name.function.latex"],
      [/[^{}\\]+/, "string.option.latex"],
      [/./, "string.option.latex"],
    ],

    verbatimEnv: [
      [
        /\\end\s*\{([^}]*)\}/,
        {
          cases: {
            "$1==$S2": { token: "@rematch", next: "@pop" },
            "@default": "string.verbatim.latex",
          },
        },
      ],
      [/[^\\]+/, "string.verbatim.latex"],
      [/\\/, "string.verbatim.latex"],
    ],

    // ---------------------------------------------------------------- math
    mathStart: [
      [/\$\$/, { token: "delimiter.math.latex", next: "@mathDisplayDollar" }],
      [/\$/, { token: "delimiter.math.latex", next: "@mathInlineDollar" }],
      [/\\\[/, { token: "delimiter.math.latex", next: "@mathDisplayBracket" }],
      [/\\\(/, { token: "delimiter.math.latex", next: "@mathInlineParen" }],
    ],
    mathDisplayDollar: [[/\$\$/, { token: "delimiter.math.latex", next: "@pop" }], { include: "@mathCommon" }],
    mathInlineDollar: [
      [/^\s*$/, { token: "", next: "@pop" }],
      [/\$/, { token: "delimiter.math.latex", next: "@pop" }],
      { include: "@mathCommon" },
    ],
    mathDisplayBracket: [[/\\\]/, { token: "delimiter.math.latex", next: "@pop" }], { include: "@mathCommon" }],
    mathInlineParen: [[/\\\)/, { token: "delimiter.math.latex", next: "@pop" }], { include: "@mathCommon" }],
    mathEnv: [
      [
        /\\end(?=\s*\{([^}]*)\})/,
        {
          cases: {
            "$1==$S2": { token: "@rematch", next: "@pop" },
            "@default": { token: "keyword.control.env.latex", next: "@envName" },
          },
        },
      ],
      { include: "@mathCommon" },
    ],
    envName: [
      [
        /(\s*)(\{)([^}]*)(\})/,
        ["", "delimiter.curly.latex", "type.identifier.env.latex", { token: "delimiter.curly.latex", next: "@pop" }],
      ],
      [/./, { token: "@rematch", next: "@pop" }],
    ],
    mathCommon: [
      [/%.*$/, "comment.latex"],
      [/@escapes/, "constant.character.escape.latex"],
      [MATH_TEXT_RE, ["support.function.math.latex", "", { token: "delimiter.curly.latex", next: "@mathText" }]],
      [
        /(\\(?:begin|end))(\s*)(\{)([^}]*)(\})/,
        ["keyword.control.env.latex", "", "delimiter.curly.latex", "type.identifier.env.latex", "delimiter.curly.latex"],
      ],
      [/\\label(?=\s*\{)/, { token: "support.function.ref.latex", next: "@refArg" }],
      [/\\[a-zA-Z@]+\*?/, "support.function.math.latex"],
      [/\\./, "constant.character.escape.latex"],
      [/#[1-9]/, "variable.parameter.latex"],
      [/\d*\.\d+|\d+/, "number.math.latex"],
      [/[a-zA-Z]+/, "variable.math.latex"],
      [/[\^_+\-=<>/*|!&]/, "operator.math.latex"],
      [/[{}]/, "delimiter.curly.latex"],
      [/[[\]]/, "delimiter.square.latex"],
      [/[()]/, "delimiter.parenthesis.latex"],
      [/\s+/, ""],
      [/[^\\%$a-zA-Z0-9{}[\]()\s]/, "operator.math.latex"],
    ],
    mathText: [
      [/\{/, { token: "delimiter.curly.latex", next: "@mathText" }],
      [/\}/, { token: "delimiter.curly.latex", next: "@pop" }],
      [/\$/, { token: "delimiter.math.latex", next: "@mathInlineDollar" }],
      [/@escapes/, "constant.character.escape.latex"],
      [/\\[a-zA-Z@]+\*?/, "entity.name.function.latex"],
      [/[^{}$\\]+/, "string.math.text.latex"],
      [/./, "string.math.text.latex"],
    ],
  },
};

// ---------------------------------------------------------------------------
// BibTeX Monarch grammar
// ---------------------------------------------------------------------------

const bibtexMonarch: Monaco.languages.IMonarchLanguage = {
  defaultToken: "",
  tokenPostfix: "",
  ignoreCase: true,
  tokenizer: {
    root: [
      [/%.*$/, "comment.bibtex"],
      [/(@@comment)(\s*)([{(])/, ["comment.bibtex", "", { token: "comment.bibtex", next: "@commentBlock" }]],
      [/(@(?:string|preamble))(\s*)([{(])/, ["keyword.bibtex", "", { token: "delimiter.bracket.bibtex", next: "@entryBody" }]],
      [/(@[a-zA-Z]+)(\s*)([{(])/, ["keyword.bibtex", "", { token: "delimiter.bracket.bibtex", next: "@entryKey" }]],
      [/[^@%]+/, "comment.bibtex"],
      [/./, "comment.bibtex"],
    ],
    commentBlock: [
      [/[{(]/, { token: "comment.bibtex", next: "@commentBlock" }],
      [/[})]/, { token: "comment.bibtex", next: "@pop" }],
      [/[^{}()]+/, "comment.bibtex"],
    ],
    entryKey: [
      [/\s+/, ""],
      [/[a-zA-Z][\w\-:.]*(?=\s*=)/, { token: "@rematch", switchTo: "@entryBody" }],
      [/[^,\s{}()=]+/, "type.identifier.bibtex"],
      [/,/, { token: "delimiter.bibtex", switchTo: "@entryBody" }],
      [/[})]/, { token: "delimiter.bracket.bibtex", next: "@pop" }],
    ],
    entryBody: [
      [/%.*$/, "comment.bibtex"],
      [/\s+/, ""],
      [/[a-zA-Z][\w\-:.]*(?=\s*=)/, "variable.parameter.bibtex"],
      [/=/, "operator.bibtex"],
      [/#/, "operator.bibtex"],
      [/,/, "delimiter.bibtex"],
      [/"/, { token: "string.bibtex", next: "@dqString" }],
      [/\{/, { token: "string.bibtex", next: "@braceString" }],
      [/\d+/, "number.bibtex"],
      [/[a-zA-Z][\w\-:.]*/, "identifier.bibtex"],
      [/[})]/, { token: "delimiter.bracket.bibtex", next: "@pop" }],
    ],
    dqString: [
      [/[^"{}\\]+/, "string.bibtex"],
      [/\\./, "constant.character.escape.bibtex"],
      [/\{/, { token: "string.bibtex", next: "@braceString" }],
      [/"/, { token: "string.bibtex", next: "@pop" }],
      [/./, "string.bibtex"],
    ],
    braceString: [
      [/[^{}\\]+/, "string.bibtex"],
      [/\\./, "constant.character.escape.bibtex"],
      [/\{/, { token: "string.bibtex", next: "@braceString" }],
      [/\}/, { token: "string.bibtex", next: "@pop" }],
      [/./, "string.bibtex"],
    ],
  },
};

// ---------------------------------------------------------------------------
// Language configuration
// ---------------------------------------------------------------------------

function latexConfiguration(monaco: MonacoApi): Monaco.languages.LanguageConfiguration {
  return {
    comments: { lineComment: "%" },
    brackets: [
      ["{", "}"],
      ["[", "]"],
      ["(", ")"],
    ],
    autoClosingPairs: [
      { open: "{", close: "}" },
      { open: "[", close: "]" },
      { open: "(", close: ")" },
      { open: "$", close: "$", notIn: ["comment", "string"] },
      { open: "`", close: "'", notIn: ["comment", "string"] },
    ],
    surroundingPairs: [
      { open: "{", close: "}" },
      { open: "[", close: "]" },
      { open: "(", close: ")" },
      { open: "$", close: "$" },
      { open: "`", close: "'" },
    ],
    autoCloseBefore: ";:.,=}])>$ \n\t",
    wordPattern: /(-?\d*\.\d\w*)|([^`~!@#%^&*()\-=+[{\]}\\|;:'",.<>/?\s$]+)/,
    folding: {
      markers: {
        start: /^\s*(?:\\begin\{|%\s*#?region\b)/,
        end: /^\s*(?:\\end\{|%\s*#?endregion\b)/,
      },
    },
    indentationRules: {
      increaseIndentPattern: /\\begin\{(?!document\})[^}]*\}(?!.*\\end\{)/,
      decreaseIndentPattern: /^\s*\\end\{(?!document\})[^}]*\}/,
    },
    onEnterRules: [
      {
        beforeText: /^\s*\\item\b.*$/,
        action: { indentAction: monaco.languages.IndentAction.None, appendText: "\\item " },
      },
    ],
  };
}

const bibtexConfiguration: Monaco.languages.LanguageConfiguration = {
  comments: { lineComment: "%" },
  brackets: [
    ["{", "}"],
    ["(", ")"],
  ],
  autoClosingPairs: [
    { open: "{", close: "}" },
    { open: "(", close: ")" },
    { open: '"', close: '"', notIn: ["string"] },
  ],
  surroundingPairs: [
    { open: "{", close: "}" },
    { open: "(", close: ")" },
    { open: '"', close: '"' },
  ],
  folding: {
    markers: {
      start: /^\s*@\w+\s*[{(]/,
      end: /^\s*[})]\s*$/,
    },
  },
};

// ---------------------------------------------------------------------------
// IntelliSense
// ---------------------------------------------------------------------------

interface CommandSpec {
  label: string;
  snippet: string;
  detail: string;
  kind?: "function" | "keyword" | "constant" | "module";
}

const GREEK = [
  "alpha", "beta", "gamma", "delta", "epsilon", "varepsilon", "zeta", "eta", "theta", "vartheta",
  "iota", "kappa", "lambda", "mu", "nu", "xi", "pi", "varpi", "rho", "varrho", "sigma", "varsigma",
  "tau", "upsilon", "phi", "varphi", "chi", "psi", "omega",
  "Gamma", "Delta", "Theta", "Lambda", "Xi", "Pi", "Sigma", "Upsilon", "Phi", "Psi", "Omega",
];

const MATH_SYMBOLS = [
  "infty", "partial", "nabla", "cdot", "cdots", "ldots", "vdots", "ddots", "times", "div", "pm", "mp",
  "leq", "geq", "neq", "approx", "equiv", "sim", "simeq", "propto", "in", "notin", "subset", "subseteq",
  "supset", "supseteq", "cup", "cap", "setminus", "emptyset", "forall", "exists", "neg", "land", "lor",
  "to", "rightarrow", "leftarrow", "Rightarrow", "Leftarrow", "Leftrightarrow", "mapsto", "implies", "iff",
  "sum", "prod", "int", "iint", "oint", "lim", "sup", "inf", "max", "min", "log", "ln", "exp", "sin",
  "cos", "tan", "det", "dim", "ker", "quad", "qquad", "left", "right", "langle", "rangle",
];

const COMMANDS: CommandSpec[] = [
  { label: "\\documentclass", snippet: "\\documentclass[${1:11pt}]{${2:article}}", detail: "Document class", kind: "keyword" },
  { label: "\\usepackage", snippet: "\\usepackage{${1:package}}", detail: "Load a package", kind: "module" },
  { label: "\\usepackage[]", snippet: "\\usepackage[${1:options}]{${2:package}}", detail: "Load a package with options", kind: "module" },
  { label: "\\part", snippet: "\\part{${1:title}}", detail: "Part", kind: "keyword" },
  { label: "\\chapter", snippet: "\\chapter{${1:title}}\n\\label{chap:${2:label}}\n$0", detail: "Chapter", kind: "keyword" },
  { label: "\\section", snippet: "\\section{${1:title}}\n\\label{sec:${2:label}}\n$0", detail: "Section", kind: "keyword" },
  { label: "\\section*", snippet: "\\section*{${1:title}}", detail: "Unnumbered section", kind: "keyword" },
  { label: "\\subsection", snippet: "\\subsection{${1:title}}\n$0", detail: "Subsection", kind: "keyword" },
  { label: "\\subsubsection", snippet: "\\subsubsection{${1:title}}\n$0", detail: "Subsubsection", kind: "keyword" },
  { label: "\\paragraph", snippet: "\\paragraph{${1:title}} $0", detail: "Paragraph", kind: "keyword" },
  { label: "\\title", snippet: "\\title{${1:title}}", detail: "Document title", kind: "keyword" },
  { label: "\\author", snippet: "\\author{${1:name}}", detail: "Document author", kind: "keyword" },
  { label: "\\date", snippet: "\\date{${1:\\today}}", detail: "Document date", kind: "keyword" },
  { label: "\\maketitle", snippet: "\\maketitle", detail: "Typeset the title", kind: "keyword" },
  { label: "\\tableofcontents", snippet: "\\tableofcontents", detail: "Table of contents", kind: "keyword" },
  { label: "\\textbf", snippet: "\\textbf{${1:${TM_SELECTED_TEXT:text}}}", detail: "Bold text" },
  { label: "\\textit", snippet: "\\textit{${1:${TM_SELECTED_TEXT:text}}}", detail: "Italic text" },
  { label: "\\texttt", snippet: "\\texttt{${1:${TM_SELECTED_TEXT:text}}}", detail: "Monospace text" },
  { label: "\\textsc", snippet: "\\textsc{${1:${TM_SELECTED_TEXT:text}}}", detail: "Small caps" },
  { label: "\\underline", snippet: "\\underline{${1:${TM_SELECTED_TEXT:text}}}", detail: "Underlined text" },
  { label: "\\emph", snippet: "\\emph{${1:${TM_SELECTED_TEXT:text}}}", detail: "Emphasis" },
  { label: "\\footnote", snippet: "\\footnote{${1:text}}", detail: "Footnote" },
  { label: "\\item", snippet: "\\item ${0}", detail: "List item" },
  { label: "\\begin", snippet: "\\begin{${1:environment}}\n\t$0\n\\end{${1:environment}}", detail: "Environment", kind: "keyword" },
  { label: "\\includegraphics", snippet: "\\includegraphics[width=${1:0.8}\\linewidth]{${2:file}}", detail: "Include an image" },
  { label: "\\caption", snippet: "\\caption{${1:caption}}", detail: "Caption" },
  { label: "\\label", snippet: "\\label{${1:key}}", detail: "Label" },
  { label: "\\ref", snippet: "\\ref{${1:key}}", detail: "Reference" },
  { label: "\\eqref", snippet: "\\eqref{${1:key}}", detail: "Equation reference" },
  { label: "\\autoref", snippet: "\\autoref{${1:key}}", detail: "Automatic reference" },
  { label: "\\cref", snippet: "\\cref{${1:key}}", detail: "Clever reference" },
  { label: "\\pageref", snippet: "\\pageref{${1:key}}", detail: "Page reference" },
  { label: "\\cite", snippet: "\\cite{${1:key}}", detail: "Citation" },
  { label: "\\citep", snippet: "\\citep{${1:key}}", detail: "Parenthetical citation" },
  { label: "\\citet", snippet: "\\citet{${1:key}}", detail: "Textual citation" },
  { label: "\\url", snippet: "\\url{${1:https://}}", detail: "URL" },
  { label: "\\href", snippet: "\\href{${1:https://}}{${2:text}}", detail: "Hyperlink" },
  { label: "\\input", snippet: "\\input{${1:file}}", detail: "Input a file", kind: "keyword" },
  { label: "\\include", snippet: "\\include{${1:file}}", detail: "Include a file", kind: "keyword" },
  { label: "\\newcommand", snippet: "\\newcommand{\\\\${1:name}}[${2:0}]{${3:definition}}", detail: "Define a command", kind: "keyword" },
  { label: "\\renewcommand", snippet: "\\renewcommand{\\\\${1:name}}{${2:definition}}", detail: "Redefine a command", kind: "keyword" },
  { label: "\\bibliography", snippet: "\\bibliography{${1:references}}", detail: "BibTeX database", kind: "keyword" },
  { label: "\\bibliographystyle", snippet: "\\bibliographystyle{${1:plain}}", detail: "Bibliography style", kind: "keyword" },
  { label: "\\addbibresource", snippet: "\\addbibresource{${1:references.bib}}", detail: "biblatex resource", kind: "keyword" },
  { label: "\\frac", snippet: "\\frac{${1:num}}{${2:den}}", detail: "Fraction" },
  { label: "\\dfrac", snippet: "\\dfrac{${1:num}}{${2:den}}", detail: "Display fraction" },
  { label: "\\sqrt", snippet: "\\sqrt{${1:x}}", detail: "Square root" },
  { label: "\\sqrt[]", snippet: "\\sqrt[${1:n}]{${2:x}}", detail: "n-th root" },
  { label: "\\sum", snippet: "\\sum_{${1:i=1}}^{${2:n}}", detail: "Summation" },
  { label: "\\prod", snippet: "\\prod_{${1:i=1}}^{${2:n}}", detail: "Product" },
  { label: "\\int", snippet: "\\int_{${1:a}}^{${2:b}}", detail: "Integral" },
  { label: "\\lim", snippet: "\\lim_{${1:x \\to \\infty}}", detail: "Limit" },
  { label: "\\mathbb", snippet: "\\mathbb{${1:R}}", detail: "Blackboard bold" },
  { label: "\\mathcal", snippet: "\\mathcal{${1:A}}", detail: "Calligraphic" },
  { label: "\\mathbf", snippet: "\\mathbf{${1:x}}", detail: "Bold math" },
  { label: "\\mathrm", snippet: "\\mathrm{${1:x}}", detail: "Roman math" },
  { label: "\\text", snippet: "\\text{${1:text}}", detail: "Text in math" },
  { label: "\\left(", snippet: "\\left( $1 \\right)", detail: "Scaled parentheses" },
  { label: "\\left[", snippet: "\\left[ $1 \\right]", detail: "Scaled brackets" },
  { label: "\\hat", snippet: "\\hat{${1:x}}", detail: "Hat accent" },
  { label: "\\bar", snippet: "\\bar{${1:x}}", detail: "Bar accent" },
  { label: "\\vec", snippet: "\\vec{${1:x}}", detail: "Vector accent" },
  { label: "\\overline", snippet: "\\overline{${1:x}}", detail: "Overline" },
  { label: "\\hspace", snippet: "\\hspace{${1:1em}}", detail: "Horizontal space" },
  { label: "\\vspace", snippet: "\\vspace{${1:1em}}", detail: "Vertical space" },
  { label: "\\newpage", snippet: "\\newpage", detail: "New page" },
  { label: "\\centering", snippet: "\\centering", detail: "Center content" },
  { label: "\\today", snippet: "\\today", detail: "Today's date", kind: "constant" },
  ...GREEK.map((g): CommandSpec => ({ label: `\\${g}`, snippet: `\\${g}`, detail: "Greek letter", kind: "constant" })),
  ...MATH_SYMBOLS.map((s): CommandSpec => ({ label: `\\${s}`, snippet: `\\${s}`, detail: "Math symbol", kind: "constant" })),
];

const ENVIRONMENTS: Array<{ name: string; body?: string; detail: string }> = [
  { name: "document", detail: "Document body" },
  { name: "abstract", detail: "Abstract" },
  { name: "itemize", body: "\t\\item $0", detail: "Bulleted list" },
  { name: "enumerate", body: "\t\\item $0", detail: "Numbered list" },
  { name: "description", body: "\t\\item[${2:term}] $0", detail: "Description list" },
  { name: "figure", body: "\t\\centering\n\t\\includegraphics[width=${2:0.8}\\linewidth]{${3:file}}\n\t\\caption{${4:caption}}\n\t\\label{fig:${5:label}}", detail: "Figure float" },
  { name: "table", body: "\t\\centering\n\t\\caption{${2:caption}}\n\t\\label{tab:${3:label}}\n\t$0", detail: "Table float" },
  { name: "tabular", body: "\t$0", detail: "Tabular" },
  { name: "center", detail: "Centered block" },
  { name: "flushleft", detail: "Left-aligned block" },
  { name: "flushright", detail: "Right-aligned block" },
  { name: "minipage", detail: "Minipage" },
  { name: "quote", detail: "Quotation" },
  { name: "quotation", detail: "Long quotation" },
  { name: "verbatim", detail: "Verbatim text" },
  { name: "lstlisting", detail: "Code listing" },
  { name: "minted", detail: "Highlighted code" },
  { name: "theorem", detail: "Theorem" },
  { name: "lemma", detail: "Lemma" },
  { name: "proof", detail: "Proof" },
  { name: "definition", detail: "Definition" },
  { name: "cases", detail: "Cases (math)" },
  { name: "matrix", detail: "Matrix" },
  { name: "pmatrix", detail: "Parenthesised matrix" },
  { name: "bmatrix", detail: "Bracketed matrix" },
  { name: "array", detail: "Array (math)" },
  { name: "split", detail: "Split (math)" },
  { name: "frame", detail: "Beamer frame" },
  { name: "thebibliography", detail: "Bibliography list" },
  ...MATH_ENVIRONMENTS.map((name) => ({ name, detail: "Math environment" })),
];

const LABEL_RE = /\\label\s*\{([^}\s]+)\}/g;
const BIBITEM_RE = /\\bibitem(?:\[[^\]]*\])?\s*\{([^}\s]+)\}/g;

function collectMatches(text: string, re: RegExp): string[] {
  const out = new Set<string>();
  const r = new RegExp(re.source, re.flags);
  let m: RegExpExecArray | null;
  while ((m = r.exec(text)) !== null) {
    if (m[1]) out.add(m[1]);
  }
  return [...out];
}

function registerCompletions(monaco: MonacoApi): void {
  const { CompletionItemKind, CompletionItemInsertTextRule } = monaco.languages;
  const kindOf = (k: CommandSpec["kind"]) =>
    k === "keyword"
      ? CompletionItemKind.Keyword
      : k === "constant"
        ? CompletionItemKind.Constant
        : k === "module"
          ? CompletionItemKind.Module
          : CompletionItemKind.Function;

  monaco.languages.registerCompletionItemProvider("latex", {
    triggerCharacters: ["\\", "{", ","],
    provideCompletionItems(model, position) {
      const lineText = model.getLineContent(position.lineNumber);
      const before = lineText.slice(0, position.column - 1);
      const nextChar = lineText.charAt(position.column - 1);

      // \ref{...}, \eqref{...}: suggest labels defined in the document.
      const refMatch = /\\(?:ref|eqref|pageref|autoref|cref|Cref|nameref|vref)\*?\s*\{([^}]*)$/.exec(before);
      if (refMatch) {
        const partial = (refMatch[1] ?? "").split(",").pop() ?? "";
        const range = new monaco.Range(position.lineNumber, position.column - partial.trimStart().length, position.lineNumber, position.column);
        const labels = collectMatches(model.getValue(), LABEL_RE);
        return {
          suggestions: labels.map((label) => ({
            label,
            kind: CompletionItemKind.Reference,
            detail: "\\label",
            insertText: label,
            range,
          })),
        };
      }

      // \cite{...}: suggest \bibitem keys found in the document.
      const citeMatch = /\\(?:cite|citep|citet|citeauthor|citeyear|parencite|textcite|autocite|footcite|nocite)\*?(?:\[[^\]]*\])*\s*\{([^}]*)$/.exec(before);
      if (citeMatch) {
        const partial = (citeMatch[1] ?? "").split(",").pop() ?? "";
        const range = new monaco.Range(position.lineNumber, position.column - partial.trimStart().length, position.lineNumber, position.column);
        const keys = collectMatches(model.getValue(), BIBITEM_RE);
        return {
          suggestions: keys.map((key) => ({
            label: key,
            kind: CompletionItemKind.Reference,
            detail: "\\bibitem",
            insertText: key,
            range,
          })),
        };
      }

      // \begin{...}: environments, closed with a matching \end{...}.
      const beginMatch = /\\begin\s*\{([a-zA-Z*]*)$/.exec(before);
      if (beginMatch) {
        const partial = beginMatch[1] ?? "";
        const endColumn = nextChar === "}" ? position.column + 1 : position.column;
        const range = new monaco.Range(position.lineNumber, position.column - partial.length, position.lineNumber, endColumn);
        return {
          suggestions: ENVIRONMENTS.map((env) => ({
            label: env.name,
            kind: CompletionItemKind.Struct,
            detail: env.detail,
            insertText: `${env.name}}\n${env.body ?? "\t$0"}\n\\end{${env.name}}`,
            insertTextRules: CompletionItemInsertTextRule.InsertAsSnippet,
            range,
          })),
        };
      }

      // \end{...}: suggest the innermost unclosed environment first.
      const endMatch = /\\end\s*\{([a-zA-Z*]*)$/.exec(before);
      if (endMatch) {
        const partial = endMatch[1] ?? "";
        const endColumn = nextChar === "}" ? position.column + 1 : position.column;
        const range = new monaco.Range(position.lineNumber, position.column - partial.length, position.lineNumber, endColumn);
        const textBefore = model.getValueInRange(new monaco.Range(1, 1, position.lineNumber, position.column));
        const stack: string[] = [];
        const envRe = /\\(begin|end)\s*\{([^}]+)\}/g;
        let m: RegExpExecArray | null;
        while ((m = envRe.exec(textBefore)) !== null) {
          if (m[1] === "begin") stack.push(m[2] ?? "");
          else if (stack[stack.length - 1] === m[2]) stack.pop();
        }
        const open = [...stack].reverse();
        const names = [...new Set([...open, ...ENVIRONMENTS.map((e) => e.name)])];
        return {
          suggestions: names.map((name, i) => ({
            label: name,
            kind: CompletionItemKind.Struct,
            insertText: `${name}}`,
            sortText: String(i).padStart(4, "0"),
            preselect: i === 0 && open.length > 0,
            range,
          })),
        };
      }

      // \command
      const cmdMatch = /\\([a-zA-Z@]*)$/.exec(before);
      if (cmdMatch) {
        const startColumn = position.column - (cmdMatch[1]?.length ?? 0) - 1;
        const range = new monaco.Range(position.lineNumber, startColumn, position.lineNumber, position.column);
        return {
          suggestions: COMMANDS.map((c) => ({
            label: c.label,
            kind: kindOf(c.kind),
            detail: c.detail,
            insertText: c.snippet,
            filterText: c.label,
            insertTextRules: CompletionItemInsertTextRule.InsertAsSnippet,
            range,
          })),
        };
      }

      return { suggestions: [] };
    },
  });
}

// ---------------------------------------------------------------------------
// Registration
// ---------------------------------------------------------------------------

const REGISTERED_FLAG = "__latexEditorLanguagesRegistered";

export function registerLatexLanguage(monaco: MonacoApi): void {
  const g = globalThis as typeof globalThis & { [REGISTERED_FLAG]?: boolean };
  if (g[REGISTERED_FLAG]) return;
  g[REGISTERED_FLAG] = true;

  const known = new Set(monaco.languages.getLanguages().map((l) => l.id));
  if (!known.has("latex")) {
    monaco.languages.register({
      id: "latex",
      extensions: [".tex", ".sty", ".cls", ".ltx", ".dtx", ".ins"],
      aliases: ["LaTeX", "latex", "tex"],
      mimetypes: ["text/x-latex"],
    });
  }
  if (!known.has("bibtex")) {
    monaco.languages.register({
      id: "bibtex",
      extensions: [".bib"],
      aliases: ["BibTeX", "bibtex"],
      mimetypes: ["text/x-bibtex"],
    });
  }

  monaco.languages.setMonarchTokensProvider("latex", latexMonarch);
  monaco.languages.setLanguageConfiguration("latex", latexConfiguration(monaco));
  monaco.languages.setMonarchTokensProvider("bibtex", bibtexMonarch);
  monaco.languages.setLanguageConfiguration("bibtex", bibtexConfiguration);
  registerCompletions(monaco);
}
