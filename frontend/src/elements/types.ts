import type { Span } from "./latex.ts";

/** Form state of an element. Each definition knows the shape of its own values. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Values = Record<string, any>;

export interface Option {
  value: string;
  label: string;
}

/** What the rest of the project offers to a form: labels, citations, images… */
export interface ProjectContext {
  labels: string[];
  citations: Array<{ key: string; title: string }>;
  images: string[];
  bibFiles: string[];
  hasChapters: boolean;
  /** Uses a stock LaTeX class rather than a journal's, so layout packages are safe. */
  stockClass: boolean;
  hasNatbib: boolean;
  hasBiblatex: boolean;
  hasHyperref: boolean;
  hasCitations: boolean;
  lang: "en" | "fr";
}

interface FieldBase {
  key: string;
  label: string;
  hint?: string;
  when?: (v: Values) => boolean;
}

export type RecordColumn = {
  key: string;
  label: string;
  kind: "text" | "select" | "image";
  options?: Option[];
  placeholder?: string;
  mono?: boolean;
  when?: (row: Values, all: Values) => boolean;
};

export type Field = FieldBase &
  (
    | { kind: "text"; placeholder?: string; mono?: boolean }
    | { kind: "area"; rows?: number; placeholder?: string; mono?: boolean }
    | { kind: "number"; min: number; max: number; step?: number; suffix?: string; optional?: string }
    | { kind: "select"; options: Option[] | ((v: Values, ctx: ProjectContext) => Option[]) }
    | { kind: "toggle" }
    | { kind: "image" }
    | { kind: "label" }
    | { kind: "citations" }
    | { kind: "lines"; item: string; mono?: boolean }
    | { kind: "records"; item: string; columns: RecordColumn[]; blank: Values }
    | {
        kind: "grid";
        /** Key of a per-column alignment array, if the element has one. */
        alignKey?: string;
        mono?: boolean;
        maxColumns: number;
        minColumns?: number;
        rowLabel?: string;
        columnLabel?: string;
        columnTitle?: string;
      }
  );

/** Something the preamble must contain for the element to compile. */
export type Need =
  | { pkg: string }
  | { id: string; test: RegExp; code: string };

export type Placement =
  /** On its own lines, after the current paragraph. */
  | "block"
  /** On its own lines, inside the current paragraph. */
  | "display"
  /** Inside a formula; wrapped in display math elsewhere. */
  | "math"
  /** At the cursor, within a sentence. */
  | "inline"
  /** Right after \begin{document}. */
  | "top"
  /** After the title and abstract. */
  | "front"
  /** Before \end{document}. */
  | "end"
  /** An entry in a .bib file. */
  | "bib";

export interface ElementDef {
  id: string;
  name: string;
  group: ElementGroup;
  summary: string;
  keywords?: string;
  placement: Placement;
  fields: Field[];
  defaults: (ctx: ProjectContext, selected: string) => Values;
  build: (v: Values) => string;
  /** Environments this element is written as. */
  envs?: string[];
  /** Of `envs`, those that belong to an enclosing element of the same kind when there is one. */
  innerEnvs?: string[];
  /** Finds elements that are not environments. */
  regions?: (masked: string, source: string) => Span[];
  /** Returns candidate readings; one is used only if rebuilding it matches the source. */
  parse?: (block: string) => Values | Values[] | null;
  /** Replaces the default "same canonical source" test. */
  faithful?: (block: string, v: Values) => boolean;
  needs?: (v: Values, ctx: ProjectContext) => Need[];
  usesSelection?: boolean;
  /** Only one per document: choosing it again edits the existing one. */
  single?: boolean;
  /** Content is whitespace-sensitive and must not be re-indented. */
  verbatim?: boolean;
  /** For "math" placement: what precedes the element in new display math. */
  mathLead?: string;
}

export const GROUPS = [
  "Structure",
  "Text",
  "Tables and figures",
  "Math",
  "Code and algorithms",
  "References",
] as const;

export type ElementGroup = (typeof GROUPS)[number];
