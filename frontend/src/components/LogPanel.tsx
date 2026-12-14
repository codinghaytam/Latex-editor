import { useLayoutEffect, useMemo, useRef } from "react";
import type { CompileDiagnostic } from "../api/client";

interface Props {
  log: string;
  diagnostics?: CompileDiagnostic[];
  onSelectDiagnostic?: (diag: CompileDiagnostic) => void;
}

type LineKind = "cmd" | "error" | "warning" | "ok" | "";

function classify(line: string): LineKind {
  if (line.startsWith("$")) return "cmd";
  if (
    /^!/.test(line) ||
    /^l\.\d+/.test(line) ||
    /^\.?\/?[^\s:][^:]*\.[A-Za-z0-9]+:\d+:\s/.test(line) ||
    /(LaTeX|Package \S+|Class \S+) Error/.test(line) ||
    /\b(Fatal error|Emergency stop|error:|Error:)/.test(line) ||
    /Undefined control sequence/.test(line)
  ) {
    return "error";
  }
  if (/warning/i.test(line) || /^(Overfull|Underfull) \\[hv]box/.test(line)) return "warning";
  if (/^Output written on/.test(line) || /\b(succeeded|successfully|Compile (finished|OK))\b/i.test(line)) {
    return "ok";
  }
  return "";
}

export function countDiagnostics(diagnostics: CompileDiagnostic[] | undefined) {
  let errors = 0;
  let warnings = 0;
  for (const d of diagnostics ?? []) {
    if (d.severity === "error") errors += 1;
    else warnings += 1;
  }
  return { errors, warnings };
}

function plural(n: number, word: string) {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

export function LogPanel({ log, diagnostics = [], onSelectDiagnostic }: Props) {
  const outRef = useRef<HTMLDivElement>(null);
  const stickRef = useRef(true);
  const lines = useMemo(() => (log ? log.split("\n") : []), [log]);
  const { errors, warnings } = countDiagnostics(diagnostics);

  // Keep the raw log pinned to the bottom while streaming unless the user scrolled up.
  useLayoutEffect(() => {
    const el = outRef.current;
    if (!el) return;
    if (!log) {
      stickRef.current = true;
      el.scrollTop = 0;
      return;
    }
    if (stickRef.current) el.scrollTop = el.scrollHeight;
  }, [log]);

  const onScroll = () => {
    const el = outRef.current;
    if (!el) return;
    stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
  };

  return (
    <div className="log-panel">
      {diagnostics.length > 0 ? (
        <div className="problems">
          <div className="problems-header">
            Problems <span className="problems-count">({plural(errors, "error")} · {plural(warnings, "warning")})</span>
          </div>
          <ul className="problems-list">
            {diagnostics.map((d, i) => (
              <li key={`${d.file}:${d.line}:${i}`}>
                <button
                  type="button"
                  className={`problem-item ${d.severity}`}
                  onClick={() => onSelectDiagnostic?.(d)}
                  title={`Go to ${d.file}:${d.line}`}
                >
                  <span className={`problem-sev ${d.severity}`}>
                    {d.severity === "error" ? "E" : "W"}
                  </span>
                  <span className="problem-msg">{d.message}</span>
                  <span className="problem-loc">
                    {d.file}:{d.line}
                    {d.column ? `:${d.column}` : ""}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {lines.length === 0 ? (
        <div className="log-empty">Compile output will appear here.</div>
      ) : (
        <div className="log-output" ref={outRef} onScroll={onScroll}>
          {lines.map((line, i) => {
            const kind = classify(line);
            return (
              <div key={i} className={kind ? `log-line ${kind}` : "log-line"}>
                {line || "\u00a0"}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
