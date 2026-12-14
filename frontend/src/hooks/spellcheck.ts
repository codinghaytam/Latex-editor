import nspell from "nspell";
import type { editor } from "monaco-editor";
import type { SpellLang } from "../api/client";

type SpellChecker = ReturnType<typeof nspell>;

const WORD_RE = /[A-Za-zÀ-ÖØ-öø-ÿ']{3,}/g;

const DICT_PATHS: Record<SpellLang, { aff: string; dic: string }> = {
  en: { aff: "/dicts/en/index.aff", dic: "/dicts/en/index.dic" },
  fr: { aff: "/dicts/fr/index.aff", dic: "/dicts/fr/index.dic" },
};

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

function shouldSkipWord(text: string, word: string, index: number): boolean {
  if (/^[A-Z]{2,}$/.test(word)) return true;
  if (index > 0 && text[index - 1] === "\\") return true;
  if (word.includes("@")) return true;
  return false;
}

export async function applySpellMarkers(
  monaco: typeof import("monaco-editor"),
  model: editor.ITextModel,
  lang: SpellLang
): Promise<void> {
  let checker: SpellChecker;
  try {
    checker = await loadDictionary(lang);
  } catch {
    monaco.editor.setModelMarkers(model, "spellcheck", []);
    return;
  }

  if (model.isDisposed()) return;

  const text = model.getValue();
  const markers: editor.IMarkerData[] = [];
  const re = new RegExp(WORD_RE);
  let match: RegExpExecArray | null;

  while ((match = re.exec(text)) !== null) {
    const word = match[0];
    if (shouldSkipWord(text, word, match.index)) continue;
    if (checker.correct(word)) continue;

    const start = model.getPositionAt(match.index);
    const end = model.getPositionAt(match.index + word.length);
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

  if (model.isDisposed()) return;
  monaco.editor.setModelMarkers(model, "spellcheck", markers);
}
