import Editor, { type OnMount } from "@monaco-editor/react";
import type { editor } from "monaco-editor";
import { useEffect, useRef } from "react";
import type { SpellLang } from "../api/client";
import { applySpellMarkers } from "../hooks/spellcheck";

interface Props {
  value: string;
  onChange: (value: string) => void;
  spellLang: SpellLang;
  path: string;
}

export function MonacoEditor({ value, onChange, spellLang, path }: Props) {
  const editorRef = useRef<editor.IStandaloneCodeEditor | null>(null);
  const monacoRef = useRef<typeof import("monaco-editor") | null>(null);
  const requestId = useRef(0);

  const refreshSpell = () => {
    const ed = editorRef.current;
    const monaco = monacoRef.current;
    if (!ed || !monaco) return;
    const model = ed.getModel();
    if (!model) return;
    const id = ++requestId.current;
    void applySpellMarkers(monaco, model, spellLang).then(() => {
      // Drop stale results if language/content changed mid-flight.
      if (id !== requestId.current) return;
    });
  };

  const handleMount: OnMount = (ed, monaco) => {
    editorRef.current = ed;
    monacoRef.current = monaco;
    refreshSpell();
  };

  useEffect(() => {
    refreshSpell();
  }, [spellLang, value, path]);

  return (
    <Editor
      height="100%"
      path={path}
      language="plaintext"
      theme="vs-dark"
      value={value}
      onChange={(v) => onChange(v ?? "")}
      onMount={handleMount}
      options={{
        fontSize: 13,
        minimap: { enabled: false },
        wordWrap: "on",
        automaticLayout: true,
        scrollBeyondLastLine: false,
      }}
    />
  );
}
