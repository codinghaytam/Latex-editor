import { useMemo } from "react";
import { ListTree } from "lucide-react";

export function Outline({ source, jump }: { source: string; jump: (line: number) => void }) {
  const headings = useMemo(
    () =>
      source.split("\n").flatMap((line, i) => {
        const match = line.match(
          /^\s*\\(part|chapter|(?:sub){0,2}section|paragraph)\*?(?:\[[^\]]*\])?\{((?:[^{}]|\{[^{}]*\})+)\}/,
        );
        if (!match) return [];
        return [{ line: i + 1, title: match[2], indent: match[1]!.split("sub").length - 1 }];
      }),
    [source],
  );
  if (!headings.length) return null;
  return (
    <nav className="outline" aria-label="Document outline">
      <div className="outline-heading">
        <ListTree />
        Outline
      </div>
      {headings.map(({ line, indent, title }) => (
        <button key={line} onClick={() => jump(line)} title={title} style={{ paddingLeft: 16 + indent * 12 }}>
          <span>{title}</span>
          <small>{line}</small>
        </button>
      ))}
    </nav>
  );
}
