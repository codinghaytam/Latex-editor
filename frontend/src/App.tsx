import { useCallback, useEffect, useRef, useState } from "react";
import { Group, Panel, Separator } from "react-resizable-panels";
import {
  apiClient,
  type Engine,
  type FileNode,
  type ProjectInfo,
  type ProjectSettings,
  type ProviderStatus,
  type SpellLang,
} from "./api/client";
import { FileTree } from "./components/FileTree";
import { MonacoEditor } from "./components/MonacoEditor";
import { PreviewStack } from "./components/PreviewStack";
import { AiPanel } from "./components/AiPanel";
import { useDebouncedCallback } from "./hooks/useDebouncedCallback";

const DEBOUNCE_MS = 1500;
const SAVE_DEBOUNCE_MS = 800;
const LAYOUT_KEY = "latexeditor:main-layout";
const RIGHT_LAYOUT_KEY = "latexeditor:right-layout";

function loadLayout(key: string): Record<string, number> | undefined {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return undefined;
    return JSON.parse(raw) as Record<string, number>;
  } catch {
    return undefined;
  }
}

function saveLayout(key: string, layout: Record<string, number>) {
  try {
    localStorage.setItem(key, JSON.stringify(layout));
  } catch {
    /* ignore */
  }
}

export default function App() {
  const [projects, setProjects] = useState<ProjectInfo[]>([]);
  const [project, setProject] = useState<string>("");
  const [settings, setSettings] = useState<ProjectSettings | null>(null);
  const [tree, setTree] = useState<FileNode[]>([]);
  const [activeFile, setActiveFile] = useState<string>("");
  const [content, setContent] = useState<string>("");
  const [dirty, setDirty] = useState(false);
  const [log, setLog] = useState("");
  const [status, setStatus] = useState("Ready");
  const [statusKind, setStatusKind] = useState<"ok" | "error" | "">("");
  const [compiling, setCompiling] = useState(false);
  const [pdfTick, setPdfTick] = useState(0);
  const [loadError, setLoadError] = useState("");
  const [providers, setProviders] = useState<ProviderStatus[]>([]);
  const contentRef = useRef(content);
  contentRef.current = content;
  const projectRef = useRef(project);
  projectRef.current = project;
  const activeFileRef = useRef(activeFile);
  activeFileRef.current = activeFile;

  const refreshTree = useCallback(async (name: string) => {
    try {
      const t = await apiClient.getTree(name);
      if (projectRef.current === name) setTree(t);
    } catch {
      /* keep previous tree */
    }
  }, []);

  const refreshProjects = useCallback(async () => {
    try {
      const list = await apiClient.listProjects();
      setProjects(list);
      setLoadError("");
      setProject((current) => {
        if (current && list.some((p) => p.name === current)) return current;
        return list[0]?.name ?? "";
      });
      if (list.length === 0) {
        setLoadError("No projects yet. Add a folder under projects/ and reload.");
      }
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : "Could not load projects.");
    }
  }, []);

  const refreshProviders = useCallback(async () => {
    try {
      const list = await apiClient.providers();
      setProviders(list);
    } catch {
      setProviders([]);
    }
  }, []);

  useEffect(() => {
    void refreshProjects();
    void refreshProviders();
  }, [refreshProjects, refreshProviders]);

  // Re-scan projects when the window regains focus (host folder may have changed).
  useEffect(() => {
    const onFocus = () => {
      void refreshProjects();
      if (projectRef.current) void refreshTree(projectRef.current);
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [refreshProjects, refreshTree]);

  useEffect(() => {
    if (!project) return;
    let cancelled = false;
    (async () => {
      try {
        const [s, t] = await Promise.all([
          apiClient.getSettings(project),
          apiClient.getTree(project),
        ]);
        if (cancelled) return;
        setSettings(s);
        setTree(t);
        const main = s.main_file;
        setActiveFile(main);
        const file = await apiClient.getFile(project, main);
        if (cancelled) return;
        setContent(file.content);
        setDirty(false);
        setLog("");
        setStatus("Ready");
        setStatusKind("");
        setPdfTick((n) => n + 1);
      } catch (e) {
        if (cancelled) return;
        setSettings(null);
        setTree([]);
        setContent("");
        setStatus(e instanceof Error ? e.message : "Could not open project.");
        setStatusKind("error");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [project]);

  const openFile = async (path: string) => {
    if (!project) return;
    try {
      if (dirty && activeFile) {
        await apiClient.saveFile(project, activeFile, contentRef.current);
      }
      const file = await apiClient.getFile(project, path);
      setActiveFile(path);
      setContent(file.content);
      setDirty(false);
    } catch (e) {
      setStatus(e instanceof Error ? e.message : "Could not open file.");
      setStatusKind("error");
    }
  };

  const persistSettings = async (next: ProjectSettings) => {
    if (!project) return;
    setSettings(next);
    try {
      await apiClient.saveSettings(project, next);
    } catch (e) {
      setStatus(e instanceof Error ? e.message : "Could not save settings.");
      setStatusKind("error");
    }
  };

  const saveCurrent = useCallback(async () => {
    const name = projectRef.current;
    const path = activeFileRef.current;
    if (!name || !path || !dirty) return;
    try {
      await apiClient.saveFile(name, path, contentRef.current);
      setDirty(false);
    } catch (e) {
      setStatus(e instanceof Error ? e.message : "Could not save file.");
      setStatusKind("error");
    }
  }, [dirty]);

  const debouncedSave = useDebouncedCallback(() => {
    void saveCurrent();
  }, SAVE_DEBOUNCE_MS);

  const compile = useCallback(async () => {
    if (!project || compiling) return;
    setCompiling(true);
    setLog("");
    setStatus("Compiling…");
    setStatusKind("");
    try {
      if (dirty && activeFile) {
        await apiClient.saveFile(project, activeFile, contentRef.current);
        setDirty(false);
      }
      const engine = settings?.engine ?? "pdflatex";
      const wsProto = window.location.protocol === "https:" ? "wss" : "ws";
      const wsUrl = `${wsProto}://${window.location.host}/api/projects/${encodeURIComponent(project)}/compile/ws`;

      await new Promise<void>((resolve) => {
        const ws = new WebSocket(wsUrl);
        let settled = false;
        const finish = () => {
          if (!settled) {
            settled = true;
            resolve();
          }
        };
        ws.onopen = () => {
          ws.send(JSON.stringify({ engine }));
        };
        ws.onmessage = (ev) => {
          try {
            const msg = JSON.parse(ev.data as string) as {
              type: string;
              line?: string;
              ok?: boolean;
              message?: string;
              pdf_available?: boolean;
            };
            if (msg.type === "log" && msg.line != null) {
              setLog((prev) => (prev ? `${prev}\n${msg.line}` : msg.line!));
            } else if (msg.type === "pdfReady" || msg.type === "done" || msg.type === "error") {
              if (msg.ok && msg.pdf_available) {
                setStatus(msg.message ?? "Compile finished.");
                setStatusKind("ok");
                setPdfTick((n) => n + 1);
              } else {
                setStatus(msg.message ?? "Compile failed.");
                setStatusKind("error");
                if (msg.pdf_available) setPdfTick((n) => n + 1);
              }
              finish();
            }
          } catch {
            /* ignore malformed */
          }
        };
        ws.onerror = () => {
          setStatus("Could not reach the compile service.");
          setStatusKind("error");
          finish();
        };
        ws.onclose = () => finish();
      });
      void refreshTree(project);
    } catch (e) {
      setStatus(e instanceof Error ? e.message : "Compile failed.");
      setStatusKind("error");
    } finally {
      setCompiling(false);
    }
  }, [project, compiling, dirty, activeFile, settings?.engine, refreshTree]);

  const debouncedCompile = useDebouncedCallback(() => {
    void compile();
  }, DEBOUNCE_MS);

  const onChange = (value: string) => {
    setContent(value);
    setDirty(true);
    debouncedSave();
    if (settings?.autocompile) {
      debouncedCompile();
    }
  };

  return (
    <div className="app">
      <header className="toolbar">
        <span className="brand">LatexEditor</span>
        <select
          value={project}
          onChange={(e) => setProject(e.target.value)}
          aria-label="Project"
        >
          {projects.length === 0 && <option value="">No projects</option>}
          {projects.map((p) => (
            <option key={p.name} value={p.name}>
              {p.name}
            </option>
          ))}
        </select>
        <button
          type="button"
          className="ghost"
          onClick={() => void refreshProjects()}
          title="Refresh projects"
        >
          Refresh
        </button>
        <select
          value={settings?.engine ?? "pdflatex"}
          disabled={!settings}
          onChange={(e) =>
            settings &&
            void persistSettings({ ...settings, engine: e.target.value as Engine })
          }
          aria-label="Engine"
        >
          <option value="pdflatex">pdflatex</option>
          <option value="xelatex">xelatex</option>
          <option value="lualatex">lualatex</option>
        </select>
        <select
          value={settings?.spell_lang ?? "en"}
          disabled={!settings}
          onChange={(e) =>
            settings &&
            void persistSettings({
              ...settings,
              spell_lang: e.target.value as SpellLang,
            })
          }
          aria-label="Spell language"
        >
          <option value="en">English</option>
          <option value="fr">French</option>
        </select>
        <button
          type="button"
          className={`ghost${settings?.autocompile ? " active" : ""}`}
          disabled={!settings}
          onClick={() =>
            settings &&
            void persistSettings({ ...settings, autocompile: !settings.autocompile })
          }
        >
          Autocompile
        </button>
        <button type="button" disabled={!project || compiling} onClick={() => void compile()}>
          {compiling ? "Compiling…" : "Compile"}
        </button>
        <span className="spacer" />
        <span className={`status ${statusKind}`}>{status}</span>
      </header>

      {loadError && !project ? (
        <div className="empty-state">{loadError}</div>
      ) : (
        <div className="workspace">
          <Group
            orientation="horizontal"
            id="main"
            defaultLayout={loadLayout(LAYOUT_KEY) ?? { files: 16, editor: 46, right: 38 }}
            onLayoutChanged={(layout) => {
              saveLayout(LAYOUT_KEY, layout);
            }}
          >
            <Panel id="files" minSize={10} className="panel">
              <div className="panel-title">Files</div>
              <FileTree tree={tree} active={activeFile} onOpen={(p) => void openFile(p)} />
            </Panel>

            <Separator className="resize-handle vertical" />

            <Panel id="editor" minSize={25} className="editor-wrap panel">
              <div className="panel-title">
                {activeFile || "Editor"}
                {dirty ? " •" : ""}
              </div>
              <div className="monaco-host">
                {activeFile ? (
                  <MonacoEditor
                    value={content}
                    onChange={onChange}
                    spellLang={settings?.spell_lang ?? "en"}
                    path={activeFile}
                  />
                ) : (
                  <div className="empty-state">Open a file from the tree.</div>
                )}
              </div>
            </Panel>

            <Separator className="resize-handle vertical" />

            <Panel id="right" minSize={22} className="right-stack panel">
              <Group
                orientation="vertical"
                id="right"
                defaultLayout={loadLayout(RIGHT_LAYOUT_KEY) ?? { preview: 72, ai: 28 }}
                onLayoutChanged={(layout) => saveLayout(RIGHT_LAYOUT_KEY, layout)}
              >
                <Panel id="preview" minSize={35} className="preview-host">
                  <PreviewStack
                    project={project}
                    tick={pdfTick}
                    log={log}
                    compiling={compiling}
                  />
                </Panel>
                <Separator className="resize-handle horizontal" />
                <Panel id="ai" minSize={12} collapsible className="ai-pane">
                  <div className="panel-title">AI</div>
                  <AiPanel
                    providers={providers}
                    onProvidersChanged={() => void refreshProviders()}
                    getContext={() => contentRef.current}
                  />
                </Panel>
              </Group>
            </Panel>
          </Group>
        </div>
      )}
    </div>
  );
}
