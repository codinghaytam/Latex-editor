import { Terminal, ChevronUp } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Group, Panel, Separator } from "react-resizable-panels";
import type { CompileDiagnostic } from "../api/client";
import { PdfPreview } from "./PdfPreview";
import { LogPanel, countDiagnostics } from "./LogPanel";

interface Props {
  project: string;
  tick: number;
  log: string;
  compiling: boolean;
  diagnostics?: CompileDiagnostic[];
  onSelectDiagnostic?: (diag: CompileDiagnostic) => void;
}

const LOG_STORAGE_KEY = "latexeditor:log-collapsed";

function CountBadges({ errors, warnings }: { errors: number; warnings: number }) {
  return (
    <>
      {errors > 0 ? (
        <span className="count-badge error" title={`${errors} error(s)`}>
          {errors}
        </span>
      ) : null}
      {warnings > 0 ? (
        <span className="count-badge warning" title={`${warnings} warning(s)`}>
          {warnings}
        </span>
      ) : null}
    </>
  );
}

export function PreviewStack({
  project,
  tick,
  log,
  compiling,
  diagnostics = [],
  onSelectDiagnostic,
}: Props) {
  const [logCollapsed, setLogCollapsed] = useState(() => {
    try {
      return localStorage.getItem(LOG_STORAGE_KEY) !== "0";
    } catch {
      return false;
    }
  });
  const { errors, warnings } = countDiagnostics(diagnostics);
  const prevErrorsRef = useRef(0);

  const setCollapsed = (next: boolean) => {
    setLogCollapsed(next);
    try {
      localStorage.setItem(LOG_STORAGE_KEY, next ? "1" : "0");
    } catch {
      /* ignore */
    }
  };

  // Auto-expand the log when a compile newly produces errors.
  useEffect(() => {
    if (errors > 0 && prevErrorsRef.current === 0 && logCollapsed) {
      setLogCollapsed(false);
    }
    prevErrorsRef.current = errors;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [errors]);

  return (
    <div className="preview-stack">
      <Group
        key={logCollapsed ? "collapsed" : "expanded"}
        orientation="vertical"
        id="preview-log"
        className="preview-group"
        defaultLayout={logCollapsed ? { pdf: 100 } : { pdf: 74, log: 26 }}
      >
        <Panel id="pdf" minSize="35%" className="preview-pdf-panel">
          <PdfPreview project={project} tick={tick} compiling={compiling} />
        </Panel>

        {!logCollapsed ? (
          <>
            <Separator className="resize-handle horizontal" />
            <Panel id="log" minSize="12%" className="preview-log-panel">
              <div className={`panel-title-row${errors > 0 ? " has-errors" : ""}`}>
                <span className="panel-title-text">
                  Log <CountBadges errors={errors} warnings={warnings} />
                </span>
                {compiling ? <span className="panel-badge">Compiling…</span> : null}
                <button type="button" className="ghost tiny" onClick={() => setCollapsed(true)}>
                  Hide log
                </button>
              </div>
              <LogPanel
                log={log}
                diagnostics={diagnostics}
                onSelectDiagnostic={onSelectDiagnostic}
              />
            </Panel>
          </>
        ) : null}
      </Group>

      {logCollapsed ? (
        <div className={`log-collapsed-bar${errors > 0 ? " has-errors" : ""}`}>
          <button type="button" className="ghost tiny" onClick={() => setCollapsed(false)}>
            <Terminal />Compile log<ChevronUp />
          </button>
          <CountBadges errors={errors} warnings={warnings} />
          {compiling ? (
            <span className="log-collapsed-hint">Compiling…</span>
          ) : log && errors === 0 && warnings === 0 ? (
            <span className="log-collapsed-hint">Output available</span>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
