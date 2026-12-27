import type { editor } from "monaco-editor";
import type { SpellLang } from "../api/client";
import { isProseFile, type Word } from "./proseWords";
import type { SpellRequest, SpellResponse } from "./spell.worker";
import SpellWorker from "./spell.worker?worker";

export { isProseFile };

let worker: Worker | null = null;
let lastId = 0;
const waiting = new Map<number, (unknown: Word[]) => void>();

function findUnknownWords(text: string, path: string, lang: SpellLang): Promise<Word[]> {
  if (!worker) {
    worker = new SpellWorker();
    worker.onmessage = ({ data }: MessageEvent<SpellResponse>) => {
      waiting.get(data.id)?.(data.unknown);
      waiting.delete(data.id);
    };
  }
  const request: SpellRequest = { id: ++lastId, lang, path, text };
  const target = worker;
  return new Promise((resolve) => {
    waiting.set(request.id, resolve);
    target.postMessage(request);
  });
}

export async function applySpellMarkers(
  monaco: typeof import("monaco-editor"),
  model: editor.ITextModel,
  lang: SpellLang,
  isStale: () => boolean,
): Promise<void> {
  const unknown = await findUnknownWords(model.getValue(), model.uri.path, lang);
  if (model.isDisposed() || isStale()) return;

  const markers = unknown.map(({ word, index }): editor.IMarkerData => {
    const start = model.getPositionAt(index);
    const end = model.getPositionAt(index + word.length);
    return {
      severity: monaco.MarkerSeverity.Info,
      message: lang === "fr" ? "Mot inconnu" : "Unknown word",
      startLineNumber: start.lineNumber,
      startColumn: start.column,
      endLineNumber: end.lineNumber,
      endColumn: end.column,
    };
  });
  monaco.editor.setModelMarkers(model, "spellcheck", markers);
}
