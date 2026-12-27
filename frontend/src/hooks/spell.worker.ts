import nspell from "nspell";
import type { SpellLang } from "../api/client";
import { proseWords, type Word } from "./proseWords";

/** Loading a dictionary takes seconds for French, so all of this runs off the page's thread. */

export interface SpellRequest {
  id: number;
  lang: SpellLang;
  path: string;
  text: string;
}

export interface SpellResponse {
  id: number;
  unknown: Word[];
}

type SpellChecker = ReturnType<typeof nspell>;

const MAX_UNKNOWN = 300;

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

self.onmessage = async ({ data }: MessageEvent<SpellRequest>) => {
  const unknown: Word[] = [];
  try {
    const checker = await loadDictionary(data.lang);
    for (const found of proseWords(data.text, data.path)) {
      if (checker.correct(found.word)) continue;
      unknown.push(found);
      if (unknown.length >= MAX_UNKNOWN) break;
    }
  } catch {
    // Without a dictionary nothing is underlined.
  }
  const reply: SpellResponse = { id: data.id, unknown };
  self.postMessage(reply);
};
