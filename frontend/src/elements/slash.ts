/** Typing "/" on an empty line offers the elements that can be inserted. */
import { ELEMENTS } from "./definitions.ts";

type MonacoApi = typeof import("monaco-editor");

const COMMAND = "latexeditor.insertElement";
let handler: (id: string) => void = () => {};

export function onSlashPick(next: (id: string) => void): void {
  handler = next;
}

let registered = false;

export function registerSlashMenu(monaco: MonacoApi): void {
  if (registered) return;
  registered = true;
  monaco.editor.registerCommand(COMMAND, (_accessor, id: string) => handler(id));
  monaco.languages.registerCompletionItemProvider("latex", {
    triggerCharacters: ["/"],
    provideCompletionItems(model, position) {
      const line = model.getLineContent(position.lineNumber);
      const typed = /^\s*(\/[a-zA-Z]*)$/.exec(line.slice(0, position.column - 1));
      if (!typed || line.slice(position.column - 1).trim()) return { suggestions: [] };
      const range = new monaco.Range(
        position.lineNumber,
        position.column - typed[1]!.length,
        position.lineNumber,
        position.column,
      );
      return {
        suggestions: ELEMENTS.map((def, i) => ({
          label: { label: def.name, description: def.group },
          detail: def.summary,
          kind: monaco.languages.CompletionItemKind.Struct,
          filterText: `/${def.name} ${def.keywords ?? ""}`,
          sortText: String(i).padStart(3, "0"),
          insertText: "",
          range,
          command: { id: COMMAND, title: def.name, arguments: [def.id] },
        })),
      };
    },
  });
}
