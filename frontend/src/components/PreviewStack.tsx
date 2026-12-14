import { useState } from "react";
import { Group, Panel, Separator } from "react-resizable-panels";
import { PdfPreview } from "./PdfPreview";
import { LogPanel } from "./LogPanel";

interface Props {
  project: string;
  tick: number;
  log: string;
  compiling: boolean;
}

const LOG_STORAGE_KEY = "latexeditor:log-collapsed";

export function PreviewStack({ project, tick, log, compiling }: Props) {
  const [logCollapsed, setLogCollapsed] = useState(() => {
    try {
      return localStorage.getItem(LOG_STORAGE_KEY) === "1";
    } catch {
      return false;
    }
  });

  const toggleLog = () => {
    setLogCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(LOG_STORAGE_KEY, next ? "1" : "0");
      } catch {
        /* ignore */
      }
      return next;
    });
  };

  return (
    <div className="preview-stack">
      <Group
        key={logCollapsed ? "collapsed" : "expanded"}
        orientation="vertical"
        id="preview-log"
        className="preview-group"
        defaultLayout={logCollapsed ? { pdf: 100 } : { pdf: 78, log: 22 }}
      >
        <Panel id="pdf" minSize={40} className="preview-pdf-panel">
          <div className="panel-title-row">
            <span className="panel-title-text">PDF</span>
            {compiling ? <span className="panel-badge">Compiling…</span> : null}
          </div>
          <PdfPreview project={project} tick={tick} />
        </Panel>

        {!logCollapsed ? (
          <>
            <Separator className="resize-handle horizontal" />
            <Panel id="log" minSize={8} className="preview-log-panel">
              <div className="panel-title-row">
                <span className="panel-title-text">Log</span>
                <button type="button" className="ghost tiny" onClick={toggleLog}>
                  Hide log
                </button>
              </div>
              <LogPanel log={log} />
            </Panel>
          </>
        ) : null}
      </Group>

      {logCollapsed ? (
        <div className="log-collapsed-bar">
          <button type="button" className="ghost tiny" onClick={toggleLog}>
            Show log
          </button>
          {log ? <span className="log-collapsed-hint">Output available</span> : null}
        </div>
      ) : null}
    </div>
  );
}
