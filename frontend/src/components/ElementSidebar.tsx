import {
  AlignCenterHorizontal,
  AlignLeft,
  AppWindow,
  Asterisk,
  BookMarked,
  BookOpen,
  BookPlus,
  Braces,
  Brackets,
  ChartLine,
  ChevronLeft,
  Columns2,
  FileCode,
  FilePlus2,

  Heading,
  Images,
  Image as ImageIcon,
  Lightbulb,
  Link2,
  List,
  ListOrdered,
  ListTree,
  Quote,
  Scissors,
  Search,
  Sigma,
  SquareCheckBig,
  Table2,
  TextQuote,
  Trash2,
  Type,
  Workflow,
  X,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { elementById, ELEMENTS, referenceKey } from "../elements/definitions";
import {
  applyEdits,
  findElementAt,
  findSingle,
  freshLabel,
  hasPreamble,
  isBib,
  planInsert,
  planPreamble,
  planRemove,
  planUpdate,

  resolvePlan,
  withEol,
} from "../elements/document";
import { maskSource } from "../elements/latex";
import { GROUPS, type ElementDef, type Need, type ProjectContext, type Values } from "../elements/types";
import type { CursorElement } from "../hooks/useElementAtCursor";
import { ElementFields } from "./ElementFields";
import type { EditorHandle } from "./MonacoEditor";

const ICONS: Record<string, LucideIcon> = {
  title: Type,
  abstract: AlignLeft,
  heading: Heading,
  contents: ListTree,
  appendix: FilePlus2,
  "page-break": Scissors,
  list: List,
  quote: Quote,
  callout: AppWindow,
  columns: Columns2,
  footnote: Asterisk,
  link: Link2,
  table: Table2,
  figure: ImageIcon,
  subfigures: Images,
  plot: ChartLine,
  equation: Sigma,
  align: AlignCenterHorizontal,
  matrix: Brackets,
  cases: Braces,
  theorem: Lightbulb,
  proof: SquareCheckBig,
  code: FileCode,
  algorithm: Workflow,
  citation: TextQuote,
  "cross-reference": ListOrdered,
  reference: BookPlus,
  bibliography: BookMarked,
};

const UNDO_PAUSE_MS = 900;

interface Props {
  editor: EditorHandle | null;
  /** Project-relative path of the open file. */
  path: string;
  mainFile: string;
  found: CursorElement | null;
  tick: number;
  context: ProjectContext;
  /** Source of the project's other text files. */
  texts: Record<string, string>;
  /** Element requested from elsewhere, e.g. the "/" menu. */
  request: { id: string; nonce: number } | null;
  readFile: (path: string) => Promise<string | null>;
  writeFile: (path: string, content: string) => Promise<boolean>;
  uploadImage: (file: File) => Promise<string | null>;
  notify: (message: string, kind: "ok" | "error") => void;
  onClose: () => void;
}

interface Session {
  path: string;
  def: ElementDef;
  start: number;
  block: string;
}

export function ElementSidebar({
  editor,
  path,
  mainFile,
  found,
  tick,
  context,
  texts,
  request,
  readFile,
  writeFile,
  uploadImage,
  notify,
  onClose,
}: Props) {
  const [query, setQuery] = useState("");
  const [adding, setAdding] = useState<{ def: ElementDef; values: Values } | null>(null);
  /** The element under the cursor, as last read or written by this form. */
  const session = useRef<Session | null>(null);
  const [draft, setDraft] = useState<Values | null>(null);
  /** Set while the user browses the list although the cursor is in an element. */
  const [browsing, setBrowsing] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const lastWrite = useRef(0);
  const ensured = useRef("");
  const root = useRef<HTMLElement>(null);
  const search = useRef<HTMLInputElement>(null);

  const foundKey = found ? `${found.path}:${found.def.id}:${found.start}` : null;

  // Follow the cursor, but keep what is being typed when the source is our own.
  useEffect(() => {
    const now = session.current;
    if (!found) {
      session.current = null;
      setDraft(null);
      setBrowsing(null);
      return;
    }
    const same = now && now.path === found.path && now.def.id === found.def.id && now.start === found.start;
    if (same && now.block === found.block) return;
    session.current = { path: found.path, def: found.def, start: found.start, block: found.block };
    setDraft(found.values);
    if (!same) setBrowsing(null);
  }, [found]);

  // ------------------------------------------------------------- preamble

  /** Sources that may already load packages: \input preambles and local styles. */
  const preambleExtra = () =>
    Object.entries(texts)
      .filter(([p, t]) => p !== path && !isBib(p) && !hasPreamble(t))
      .map(([, t]) => t)
      .join("\n");

  /** When the open file has no preamble, add packages to the main file on disk. */
  const ensureMainPreamble = async (needs: Need[]) => {
    if (!needs.length || !mainFile || mainFile === path) return;
    const key = `${mainFile}|${needs.map((n) => ("pkg" in n ? n.pkg : n.id)).join()}`;
    if (ensured.current === key) return;
    ensured.current = key;
    const main = await readFile(mainFile);
    const edit = main === null ? null : planPreamble(main, needs, preambleExtra());
    if (main !== null && edit && !(await writeFile(mainFile, applyEdits(main, [withEol(main, edit)])))) {
      ensured.current = "";
      notify(`Could not add the required packages to ${mainFile}.`, "error");
    }
  };

  // -------------------------------------------------------------- editing

  const change = (def: ElementDef, values: Values) => {
    setDraft(values);
    const now = session.current;
    if (!editor || !now) return;
    const source = editor.text();
    const span = { start: now.start, end: now.start + now.block.length };
    // The text moved under us: wait for the cursor tracker to read it again.
    if (source.slice(span.start, span.end) !== now.block) return;
    const edit = withEol(source, planUpdate(source, span, def, values));
    if (edit.text === now.block) return;
    const needs = def.needs?.(values, context) ?? [];
    const pre = hasPreamble(source) ? planPreamble(source, needs, preambleExtra()) : null;
    const preamble = pre && pre.end <= span.start ? withEol(source, pre) : null;
    const start = span.start + (preamble ? preamble.text.length - (preamble.end - preamble.start) : 0);
    session.current = { ...now, start, block: edit.text };
    const time = Date.now();
    editor.apply([edit, ...(preamble ? [preamble] : [])], time - lastWrite.current > UNDO_PAUSE_MS);
    lastWrite.current = time;
    editor.moveTo(start, false);
    if (!hasPreamble(source)) void ensureMainPreamble(needs);
  };

  const remove = () => {
    const now = session.current;
    if (!editor || !now) return;
    const source = editor.text();
    const span = { start: now.start, end: now.start + now.block.length };
    if (source.slice(span.start, span.end) !== now.block) return;
    const edit = planRemove(source, span);
    editor.apply([edit], true);
    editor.moveTo(edit.start, true);
    notify(`Removed ${now.def.name.toLowerCase()}. Undo with Ctrl+Z in the editor.`, "ok");
  };

  // ------------------------------------------------------------ inserting

  const start = (def: ElementDef) => {
    if (!editor) return;
    const source = editor.text();
    const existing = findSingle(source, def);
    if (existing) {
      setAdding(null);
      setBrowsing(null);
      editor.moveTo(existing.start, true);
      return;
    }
    const sel = editor.selection();
    const selected = def.usesSelection ? source.slice(sel.start, sel.end).replace(/\r\n/g, "\n").trim() : "";
    const values = def.defaults(context, selected);
    if (values.label) values.label = freshLabel(values.label, context.labels);
    setAdding({ def, values });
  };

  const handled = useRef(0);
  useEffect(() => {
    if (!request || handled.current === request.nonce || !editor) return;
    handled.current = request.nonce;
    const def = elementById(request.id);
    if (def) start(def);
    else {
      setAdding(null);
      setBrowsing(foundKey ?? "");
      requestAnimationFrame(() => search.current?.focus());
    }
  });

  /** Put a new element into the open file and show its form. */
  const place = (def: ElementDef, values: Values, newUndoStep = true) => {
    const source = editor!.text();
    const needs = def.needs?.(values, context) ?? [];
    const plan = planInsert(source, editor!.selection(), def, values, path);
    const pre = hasPreamble(source) ? planPreamble(source, needs, preambleExtra()) : null;
    const { edits, start: at } = resolvePlan(source, plan, pre ? [pre] : []);
    editor!.apply(edits, newUndoStep);
    editor!.moveTo(at, true);
    if (!hasPreamble(source)) void ensureMainPreamble(needs);
  };

  /** Save a source to the .bib file, cite it here, and print a bibliography if there is none. */
  const addSource = async (values: Values) => {
    const project = [editor!.text(), ...Object.entries(texts).filter(([p]) => p !== path && !isBib(p)).map(([, t]) => t)]
      .map(maskSource)
      .join("\n");
    const named = /\\(?:bibliography|addbibresource)\s*(?:\[[^\]]*\])?\s*\{([^{},]+)/.exec(project)?.[1]?.trim();
    const file = named ? named.replace(/(?:\.bib)?$/, ".bib") : (context.bibFiles[0] ?? "references.bib");
    const taken = new Set(context.citations.map((c) => c.key));
    const base = referenceKey(values);
    let key = base;
    for (let n = 0; taken.has(key); n += 1) key = `${base}${n < 26 ? String.fromCharCode(97 + n) : n}`;
    const exists = context.bibFiles.includes(file);
    const bib = exists ? await readFile(file) : "";
    if (bib === null) return false;
    const end = { start: bib.length, end: bib.length };
    const { edits } = resolvePlan(bib, planInsert(bib, end, elementById("reference")!, { ...values, key }, file));
    if (!(await writeFile(file, applyEdits(bib, edits)))) return false;

    const citation = elementById("citation")!;
    const source = editor!.text();
    const here = findElementAt(source, editor!.selection().end, path);
    const listed = /\\(?:bibliography|printbibliography)(?![a-zA-Z])|\\begin\{thebibliography\}/.test(project);
    if (here?.def.id === "citation" && here.values) {
      const next = { ...here.values, keys: [...here.values.keys, key] };
      editor!.apply([withEol(source, planUpdate(source, here, citation, next))], true);
      editor!.moveTo(here.start, true);
    } else {
      place(citation, { ...citation.defaults(context, ""), keys: [key], note: "" });
    }
    if (!listed && /\\end\{document\}/.test(maskSource(editor!.text()))) {
      const cursor = editor!.selection().end;
      place(
        elementById("bibliography")!,
        { ...elementById("bibliography")!.defaults(context, ""), file: file.replace(/\.bib$/, ""), all: false },
        false,
      );
      editor!.moveTo(cursor, true);
      notify(`Added ${key} to ${file}, cited it, and added a bibliography.`, "ok");
    } else {
      notify(
        listed ? `Added ${key} to ${file} and cited it.` : `Added ${key} to ${file}. Add a Bibliography to ${mainFile} to print it.`,
        "ok",
      );
    }
    return true;
  };

  const insert = async () => {
    if (!adding || !editor || busy) return;
    const { def, values } = adding;
    if (def.placement === "bib" && !isBib(path)) {
      setBusy(true);
      const done = await addSource(values);
      setBusy(false);
      if (!done) {
        notify("Could not save the source to your .bib file.", "error");
        return;
      }
    } else {
      place(def, values);
      notify(`Inserted ${def.name.toLowerCase()}.`, "ok");
    }
    setAdding(null);
    setBrowsing(null);
  };

  // ----------------------------------------------------------------- view

  const available = useMemo(() => (isBib(path) ? ELEMENTS.filter((e) => e.placement === "bib") : ELEMENTS), [path]);
  const matches = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    const hits = available.filter((e) => {
      const text = `${e.name} ${e.keywords ?? ""} ${e.summary} ${e.group}`.toLowerCase();
      return words.every((w) => text.includes(w));
    });
    if (!words.length) return hits;
    const rank = (e: ElementDef) => {
      const name = e.name.toLowerCase();
      return name.startsWith(words[0]!) ? 0 : name.includes(words[0]!) ? 1 : (e.keywords ?? "").includes(words[0]!) ? 2 : 3;
    };
    // Of equal matches the shorter name is the closer one: "tab" means Table first.
    return [...hits].sort((a, b) => rank(a) - rank(b) || (rank(a) === 0 ? a.name.length - b.name.length : 0));
  }, [available, query]);

  const line = useMemo(
    () => (adding && editor && (adding.def.placement !== "bib" || isBib(path)) ? planInsert(editor.text(), editor.selection(), adding.def, adding.values, path).line : 0),
    // `tick` stands for the editor's text and cursor.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [adding, editor, path, tick],
  );

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== "Escape") return;
    e.stopPropagation();
    if (adding) setAdding(null);
    else {
      onClose();
      editor?.focus();
    }
  };

  const moveInList = (e: KeyboardEvent) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const items = [...(root.current?.querySelectorAll<HTMLElement>(".el-pick") ?? [])];
    const at = items.indexOf(document.activeElement as HTMLElement);
    const next = at + (e.key === "ArrowDown" ? 1 : -1);
    e.preventDefault();
    if (next < 0) search.current?.focus();
    else items[Math.min(next, items.length - 1)]?.focus();
  };

  const fieldContext = { project: context, uploadImage };
  const editing = !adding && found && browsing !== foundKey ? found : null;
  const active = adding?.def ?? editing?.def ?? null;
  const Icon = active ? (ICONS[active.id] ?? BookOpen) : null;

  const needsSource = adding && !context.citations.length && ["citation", "bibliography"].includes(adding.def.id);
  const needsLabel = adding?.def.id === "cross-reference" && !context.labels.length;
  const incomplete =
    adding?.def.id === "citation" ? !adding.values.keys.length : adding?.def.id === "reference" ? !String(adding.values.title).trim() : false;

  return (
    <aside ref={root} className="element-sidebar" aria-label="Insert and edit elements" onKeyDown={onKeyDown}>
      <div className="panel-title-row">
        {active && (
          <button
            className="tool"
            aria-label="All elements"
            title="All elements"
            onClick={() => {
              setAdding(null);
              setBrowsing(foundKey ?? "");
            }}
          >
            <ChevronLeft />
          </button>
        )}
        {Icon && <Icon />}
        <h2>{adding ? adding.def.name : editing ? `Edit ${editing.def.name.toLowerCase()}` : "Insert"}</h2>
        <button className="tool" aria-label="Close" title="Close (Esc)" onClick={onClose}>
          <X />
        </button>
      </div>

      {adding ? (
        <form
          className="el-form"
          onSubmit={(e) => {
            e.preventDefault();
            void insert();
          }}
        >
          <div className="el-body" key={adding.def.id}>
            {needsSource ? (
              <div className="el-notice">
                <p>This project has no sources yet. Add one and it will be cited where your cursor is.</p>
                <button type="button" className="compile" onClick={() => start(elementById("reference")!)}>
                  Add a source
                </button>
              </div>
            ) : needsLabel ? (
              <div className="el-notice">
                <p>Nothing to refer to yet. Give a figure, table, section or equation a label first.</p>
              </div>
            ) : (
              <ElementFields
                fields={adding.def.fields}
                values={adding.values}
                context={fieldContext}
                onChange={(values) => setAdding({ def: adding.def, values })}
              />
            )}
          </div>
          {!needsSource && !needsLabel && (
            <div className="el-footer">
              <button type="submit" className="compile" disabled={busy || incomplete}>
                {adding.def.placement === "bib" && !isBib(path) ? "Add and cite" : "Insert"}
              </button>
              {line > 0 && <span>at line {line}</span>}
            </div>
          )}
        </form>
      ) : editing ? (
        <>
          <div className="el-body" key={editing.def.id}>
            {draft && session.current?.def.id === editing.def.id ? (
              <ElementFields
                fields={editing.def.fields}
                values={draft}
                context={fieldContext}
                onChange={(values) => change(editing.def, values)}
              />
            ) : (
              <div className="el-notice">
                <p>
                  This {editing.def.name.toLowerCase()} uses LaTeX the form can’t show, such as comments, merged cells or
                  extra options. Edit it in the source so nothing is lost.
                </p>
              </div>
            )}
          </div>
          <div className="el-footer">
            <span>Changes apply as you type</span>
            <button type="button" className="tool danger" onClick={remove}>
              <Trash2 />
              Remove
            </button>
          </div>
        </>
      ) : (
        <div className="el-picker" onKeyDown={moveInList}>
          <div className="el-search">
            <Search />
            <input
              ref={search}
              type="search"
              value={query}
              placeholder="Table, figure, equation…"
              aria-label="Search elements"
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && matches[0]) {
                  e.preventDefault();
                  start(matches[0]);
                }
              }}
            />
          </div>
          <div className="el-list">
            {(query.trim() ? [null] : GROUPS).map((group) => {
              const items = group ? matches.filter((e) => e.group === group) : matches;
              if (!items.length) return null;
              return (
                <section key={group ?? "results"} aria-label={group ?? "Results"}>
                  {group && <h3>{group}</h3>}
                  {items.map((e) => {
                    const ItemIcon = ICONS[e.id] ?? BookOpen;
                    return (
                      <button key={e.id} type="button" className="el-pick" onClick={() => start(e)}>
                        <ItemIcon />
                        <span>
                          {e.name}
                          <small>{e.summary}</small>
                        </span>
                      </button>
                    );
                  })}
                </section>
              );
            })}
            {!matches.length && <p className="el-none">Nothing matches “{query}”.</p>}
          </div>
        </div>
      )}
    </aside>
  );
}
