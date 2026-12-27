import Editor, { type BeforeMount, type OnMount } from "@monaco-editor/react";
import type { editor } from "monaco-editor";
import { useEffect, useRef, useState } from "react";
import type { SpellLang } from "../api/client";
import type { TextEdit } from "../elements/document";
import type { Span } from "../elements/latex";
import { registerLatexLanguage } from "../editor/latexLanguage";
import { detectMonacoLanguage, registerLatexThemes, type EditorThemeId } from "../editor/latexThemes";
import { applySpellMarkers, isProseFile } from "../hooks/spellcheck";

export interface EditorDiagnostic {
  file: string;
  line: number;
  column?: number | null;
  severity: "error" | "warning";
  message: string;
}

export interface JumpTarget {
  line: number;
  column?: number;
  nonce: number;
}

export interface MonacoEditorProps {
  value: string;
  onChange: (value: string) => void;
  spellLang: SpellLang;
  path: string;
  theme?: EditorThemeId; // default "latex-dark-plus"
  diagnostics?: EditorDiagnostic[]; // optional, default []
  jumpTo?: JumpTarget | null; // optional
  onSaveShortcut?: () => void; // optional
  insertRequest?: { text: string; nonce: number } | null; // optional
  onHandle?: (handle: EditorHandle | null) => void;
  onInsertShortcut?: () => void;
}

function createHandle(ed: editor.IStandaloneCodeEditor, monaco: MonacoApi): EditorHandle {
  const range = (span: Span) => {
    const model = ed.getModel()!;
    return monaco.Range.fromPositions(model.getPositionAt(span.start), model.getPositionAt(span.end));
  };
  return {
    text: () => ed.getModel()?.getValue() ?? "",
    selection: () => {
      const model = ed.getModel();
      const sel = ed.getSelection();
      if (!model || !sel) return { start: 0, end: 0 };
      return { start: model.getOffsetAt(sel.getStartPosition()), end: model.getOffsetAt(sel.getEndPosition()) };
    },
    apply: (edits, newUndoStep) => {
      if (!ed.getModel()) return;
      if (newUndoStep) ed.pushUndoStop();
      ed.executeEdits("elements", edits.map((e) => ({ range: range(e), text: e.text, forceMoveMarkers: true })));
    },
    moveTo: (offset, reveal) => {
      const position = ed.getModel()?.getPositionAt(offset);
      if (!position) return;
      ed.setPosition(position);
      if (reveal) ed.revealPositionInCenterIfOutsideViewport(position);
    },
    focus: () => ed.focus(),
    subscribe: (listener) => {
      const subs = [
        ed.onDidChangeCursorSelection(listener),
        ed.onDidChangeModelContent(listener),
        ed.onDidChangeModel(listener),
      ];
      return () => subs.forEach((x) => x.dispose());
    },
  };
}

/** Direct access to the open document for the element sidebar. Offsets index into `text()`. */
export interface EditorHandle {
  text(): string;
  selection(): Span;
  /** Apply edits together; `newUndoStep` separates them from the previous change. */
  apply(edits: TextEdit[], newUndoStep: boolean): void;
  moveTo(offset: number, reveal: boolean): void;
  focus(): void;
  /** Called after every cursor move, edit or file switch. */
  subscribe(listener: () => void): () => void;
}

type MonacoApi = typeof import("monaco-editor");

const SPELL_DEBOUNCE_MS = 450;
const COMPILE_MARKER_OWNER = "latex-compile";
const NO_DIAGNOSTICS: EditorDiagnostic[] = [];

function normalizePath(p: string): string {
  return p.replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+/, "");
}

function sameFile(diagnosticFile: string, activePath: string): boolean {
  const a = normalizePath(diagnosticFile);
  const b = normalizePath(activePath);
  if (!a || !b) return false;
  return a === b || a.endsWith(`/${b}`) || b.endsWith(`/${a}`);
}

export function MonacoEditor({
  value,
  onChange,
  spellLang,
  path,
  theme = "latex-dark-plus",
  diagnostics = NO_DIAGNOSTICS,
  jumpTo = null,
  onSaveShortcut,
  insertRequest = null,
  onHandle,
  onInsertShortcut,
}: MonacoEditorProps) {
  const editorRef = useRef<editor.IStandaloneCodeEditor | null>(null);
  const monacoRef = useRef<MonacoApi | null>(null);
  const spellRequestId = useRef(0);
  const onSaveShortcutRef = useRef(onSaveShortcut);
  const lastJumpNonce = useRef<number | null>(null);
  const lastInsertNonce = useRef<number | null>(null);
  const [mounted, setMounted] = useState(false);

  onSaveShortcutRef.current = onSaveShortcut;
  const onHandleRef = useRef(onHandle);
  onHandleRef.current = onHandle;
  const onInsertShortcutRef = useRef(onInsertShortcut);
  onInsertShortcutRef.current = onInsertShortcut;
  useEffect(() => () => onHandleRef.current?.(null), []);

  const language = detectMonacoLanguage(path);
  const isTexLike = language === "latex" || language === "bibtex";

  const handleBeforeMount: BeforeMount = (monaco) => {
    // Already done in monacoSetup; repeated here (idempotently) as a safety net.
    registerLatexLanguage(monaco);
    registerLatexThemes(monaco);
  };

  const handleMount: OnMount = (ed, monaco) => {
    editorRef.current = ed;
    monacoRef.current = monaco;
    ed.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => {
      onSaveShortcutRef.current?.();
    });
    ed.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyI, () => {
      onInsertShortcutRef.current?.();
    });
    onHandleRef.current?.(createHandle(ed, monaco));
    setMounted(true);
  };

  // Debounced spellcheck (prose files only); stale results are dropped.
  useEffect(() => {
    const ed = editorRef.current;
    const monaco = monacoRef.current;
    if (!mounted || !ed || !monaco) return;
    const model = ed.getModel();
    if (!model) return;

    const id = ++spellRequestId.current;
    const isStale = () => id !== spellRequestId.current || model.isDisposed() || ed.getModel() !== model;

    if (!isProseFile(path)) {
      monaco.editor.setModelMarkers(model, "spellcheck", []);
      return;
    }

    const timer = window.setTimeout(() => {
      void applySpellMarkers(monaco, model, spellLang, isStale);
    }, SPELL_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [mounted, spellLang, value, path]);

  // Compiler diagnostics as markers on the active model.
  useEffect(() => {
    const ed = editorRef.current;
    const monaco = monacoRef.current;
    if (!mounted || !ed || !monaco) return;
    const model = ed.getModel();
    if (!model || model.isDisposed()) return;

    const lineCount = model.getLineCount();
    const markers: editor.IMarkerData[] = diagnostics
      .filter((d) => sameFile(d.file, path))
      .map((d) => {
        const line = Math.min(Math.max(1, Math.floor(d.line) || 1), lineCount);
        const maxColumn = model.getLineMaxColumn(line);
        let startColumn: number;
        let endColumn: number;
        if (d.column != null && d.column > 0) {
          startColumn = Math.min(d.column, maxColumn);
          const word = model.getWordAtPosition({ lineNumber: line, column: startColumn });
          endColumn = word ? word.endColumn : Math.min(startColumn + 1, maxColumn);
          if (endColumn <= startColumn) endColumn = maxColumn;
        } else {
          startColumn = model.getLineFirstNonWhitespaceColumn(line) || 1;
          endColumn = maxColumn;
        }
        return {
          severity: d.severity === "error" ? monaco.MarkerSeverity.Error : monaco.MarkerSeverity.Warning,
          message: d.message,
          source: "LaTeX",
          startLineNumber: line,
          startColumn,
          endLineNumber: line,
          endColumn,
        };
      });
    monaco.editor.setModelMarkers(model, COMPILE_MARKER_OWNER, markers);
  }, [mounted, diagnostics, path, value]);

  // Jump to a line (e.g. from the log panel).
  useEffect(() => {
    const ed = editorRef.current;
    if (!mounted || !ed || !jumpTo) return;
    if (lastJumpNonce.current === jumpTo.nonce) return;
    const model = ed.getModel();
    if (!model) return;
    lastJumpNonce.current = jumpTo.nonce;
    const lineNumber = Math.min(Math.max(1, Math.floor(jumpTo.line) || 1), model.getLineCount());
    const column = Math.min(Math.max(1, jumpTo.column ?? 1), model.getLineMaxColumn(lineNumber));
    ed.revealLineInCenter(lineNumber);
    ed.setPosition({ lineNumber, column });
    ed.focus();
  }, [mounted, jumpTo, path]);

  // Insert text at the current selection (e.g. from the AI panel).
  useEffect(() => {
    const ed = editorRef.current;
    if (!mounted || !ed || !insertRequest) return;
    if (lastInsertNonce.current === insertRequest.nonce) return;
    const selection = ed.getSelection();
    if (!selection) return;
    lastInsertNonce.current = insertRequest.nonce;
    ed.pushUndoStop();
    ed.executeEdits("insert-request", [{ range: selection, text: insertRequest.text, forceMoveMarkers: true }]);
    ed.pushUndoStop();
    ed.focus();
  }, [mounted, insertRequest]);

  return (
    <Editor
      height="100%"
      path={path}
      language={language}
      theme={theme}
      value={value}
      onChange={(v) => onChange(v ?? "")}
      beforeMount={handleBeforeMount}
      onMount={handleMount}
      options={{
        fontSize: 14,
        fontFamily: "IBM Plex Mono, monospace",
        lineHeight: 23,
        lineNumbersMinChars: 3,
        padding: { top: 16, bottom: 20 },
        minimap: { enabled: false },
        wordWrap: "on",
        automaticLayout: true,
        scrollBeyondLastLine: false,
        bracketPairColorization: { enabled: true },
        matchBrackets: "always",
        autoClosingBrackets: "always",
        autoClosingQuotes: "always",
        guides: { bracketPairs: true, indentation: true },
        fontLigatures: true,
        renderLineHighlight: "all",
        smoothScrolling: true,
        quickSuggestions: { other: true, comments: false, strings: false },
        suggestOnTriggerCharacters: true,
        // Word-based suggestions are noisy while writing prose; LaTeX gets its own provider.
        wordBasedSuggestions: isTexLike ? "off" : "matchingDocuments",
        snippetSuggestions: "inline",
        tabCompletion: "on",
      }}
    />
  );
}
