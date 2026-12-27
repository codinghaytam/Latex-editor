import { useEffect, useState } from "react";
import type { EditorHandle } from "../components/MonacoEditor";
import { findElementAt, isBib, isTex, type FoundElement } from "../elements/document";

export interface CursorElement extends FoundElement {
  path: string;
  /** Exact source of the element when it was read. */
  block: string;
}

const DELAY_MS = 100;

/** Follow the cursor and report the element it is in. `tick` changes with every move or edit. */
export function useElementAtCursor(
  editor: EditorHandle | null,
  path: string,
): { found: CursorElement | null; tick: number } {
  const [state, setState] = useState<{ found: CursorElement | null; tick: number }>({ found: null, tick: 0 });

  useEffect(() => {
    let timer = 0;
    const read = () => {
      let found: CursorElement | null = null;
      if (editor && (isTex(path) || isBib(path))) {
        const source = editor.text();
        const at = findElementAt(source, editor.selection().end, path);
        if (at) found = { ...at, path, block: source.slice(at.start, at.end) };
      }
      setState((prev) => ({ found, tick: prev.tick + 1 }));
    };
    const later = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(read, DELAY_MS);
    };
    later();
    const stop = editor?.subscribe(later);
    return () => {
      window.clearTimeout(timer);
      stop?.();
    };
  }, [editor, path]);

  return state.found && state.found.path !== path ? { found: null, tick: state.tick } : state;
}
