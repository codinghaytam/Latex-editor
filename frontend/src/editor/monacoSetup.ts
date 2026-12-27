import { loader } from "@monaco-editor/react";
import * as monaco from "monaco-editor";
import editorWorker from "monaco-editor/esm/vs/editor/editor.worker?worker";
import { registerLatexLanguage } from "./latexLanguage";
import { registerLatexThemes } from "./latexThemes";
import { registerSlashMenu } from "../elements/slash";

// Bind Monaco to the locally bundled package & worker so no CDN requests are made offline.
(globalThis as typeof globalThis & { MonacoEnvironment?: { getWorker: () => Worker } }).MonacoEnvironment = {
  getWorker() {
    return new editorWorker();
  },
};

loader.config({ monaco });

// Register LaTeX/BibTeX grammars, completions and themes before any editor mounts.
// Both calls are idempotent, so HMR re-execution and StrictMode double mounts are safe.
registerLatexLanguage(monaco);
registerLatexThemes(monaco);
registerSlashMenu(monaco);
