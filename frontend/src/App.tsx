import {
  Check,
  ChevronDown,
  CodeXml,
  FileText,
  Play,
  Plus,
  RefreshCw,
  Pencil,
  SlidersHorizontal,
  Sparkles,
  Square,
  SquarePlus,
  Trash2,
  X,
} from "lucide-react";
import { Outline } from "./components/Outline";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Group, Panel, Separator } from "react-resizable-panels";
import {
  apiClient,
  type CompileDiagnostic,
  type Engine,
  type FileNode,
  type ProjectInfo,
  type ProjectSettings,
  type ProviderStatus,
  type SpellLang,
} from "./api/client";
import { FileTree } from "./components/FileTree";
import { ElementSidebar } from "./components/ElementSidebar";
import { MonacoEditor, type EditorHandle } from "./components/MonacoEditor";
import { PreviewStack } from "./components/PreviewStack";
import { AiPanel } from "./components/AiPanel";
import { isBib, isTex, readProject } from "./elements/document";
import { onSlashPick } from "./elements/slash";
import { useDebouncedCallback } from "./hooks/useDebouncedCallback";
import { useElementAtCursor } from "./hooks/useElementAtCursor";
import { EDITOR_THEMES, type EditorThemeId } from "./editor/latexThemes";

const DEFAULT_COMPILE_DEBOUNCE_MS = 600;
const SAVE_DEBOUNCE_MS = 800;
const LAYOUT_KEY = "latexeditor:main-layout";
const THEME_KEY = "latexeditor:theme";
const DEFAULT_THEME: EditorThemeId = "ink";
const MAIN_LAYOUT_DEFAULT = { files: 16, editor: 43, right: 41 };

const BINARY_EXTENSIONS = new Set([
  "pdf",
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "svg",
  "eps",
  "ps",
  "bmp",
  "tif",
  "tiff",
  "ico",
  "zip",
  "gz",
  "tgz",
  "tar",
  "7z",
  "rar",
  "otf",
  "ttf",
  "woff",
  "woff2",
  "mp3",
  "mp4",
  "wav",
  "ogg",
  "mov",
  "avi",
  "dvi",
  "xdv",
  "synctex",
  "docx",
  "xlsx",
  "pptx",
]);

/** Formats every supported engine can include. */
const IMAGE_FILE = /\.(?:png|jpe?g|pdf|eps)$/i;
/** Files that may hold labels, sources or package loads. */
const SOURCE_FILE = /\.(?:tex|ltx|bib|sty|cls)$/i;
const MAX_SOURCE_FILES = 80;

function listFiles(nodes: FileNode[]): string[] {
  return nodes.flatMap((n) => (n.type === "directory" ? listFiles(n.children ?? []) : [n.path]));
}

type SaveState = "saved" | "saving" | "unsaved" | "error";
type StatusKind = "ok" | "error" | "";

interface CompileMessage {
  type: "log" | "pdfReady" | "done" | "error" | "cancelled";
  line?: string;
  ok?: boolean;
  message?: string;
  pdf_available?: boolean;
  pdf_updated?: boolean;
  cancelled?: boolean;
  diagnostics?: CompileDiagnostic[];
}

function isBinaryPath(path: string): boolean {
  const name = path.split("/").pop() ?? "";
  if (name.toLowerCase().endsWith(".synctex.gz")) return true;
  const dot = name.lastIndexOf(".");
  if (dot < 0) return false;
  return BINARY_EXTENSIONS.has(name.slice(dot + 1).toLowerCase());
}

function normalizePath(path: string): string {
  return path
    .replace(/\\/g, "/")
    .replace(/^(\.\/)+/, "")
    .replace(/^\/+/, "");
}

function loadLayout(key: string, ids: string[]): Record<string, number> | undefined {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return undefined;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
    const layout = parsed as Record<string, unknown>;
    const keys = Object.keys(layout);
    if (keys.length !== ids.length || !ids.every((id) => keys.includes(id))) return undefined;
    let sum = 0;
    for (const id of ids) {
      const v = layout[id];
      if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > 100) return undefined;
      sum += v;
    }
    if (Math.abs(sum - 100) > 1) return undefined;
    return layout as Record<string, number>;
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

function loadTheme(): EditorThemeId {
  try {
    const raw = localStorage.getItem(THEME_KEY);
    if (raw && EDITOR_THEMES.some((t) => t.id === raw)) return raw as EditorThemeId;
  } catch {
    /* ignore */
  }
  return DEFAULT_THEME;
}

function errorText(e: unknown, fallback: string): string {
  return e instanceof Error && e.message ? e.message : fallback;
}

export default function App() {
  const [projects, setProjects] = useState<ProjectInfo[]>([]);
  const [project, setProject] = useState<string>("");
  const [settings, setSettings] = useState<ProjectSettings | null>(null);
  const [tree, setTree] = useState<FileNode[]>([]);
  const [activeFile, setActiveFile] = useState<string>("");
  const [content, setContent] = useState<string>("");
  const [dirty, setDirty] = useState(false);
  const [saveState, setSaveState] = useState<SaveState>("saved");
  const [log, setLog] = useState("");
  const [diagnostics, setDiagnostics] = useState<CompileDiagnostic[]>([]);
  const [status, setStatus] = useState("Ready");
  const [statusKind, setStatusKind] = useState<StatusKind>("");
  const [compiling, setCompiling] = useState(false);
  const [pdfTick, setPdfTick] = useState(0);
  const [loadError, setLoadError] = useState("");
  const [providers, setProviders] = useState<ProviderStatus[]>([]);
  const [compileDebounceMs, setCompileDebounceMs] = useState(DEFAULT_COMPILE_DEBOUNCE_MS);
  const [theme, setTheme] = useState<EditorThemeId>(loadTheme);
  const [jumpTo, setJumpTo] = useState<{ line: number; column?: number; nonce: number } | null>(null);
  const [insertRequest, setInsertRequest] = useState<{ text: string; nonce: number } | null>(null);
  const [newProjectOpen, setNewProjectOpen] = useState(false);
  const [newProjectName, setNewProjectName] = useState("");
  const [projectBusy, setProjectBusy] = useState(false);

  // Refs mirror state for async callbacks (avoid stale closures).
  const contentRef = useRef(content);
  contentRef.current = content;
  const projectRef = useRef(project);
  projectRef.current = project;
  const activeFileRef = useRef(activeFile);
  activeFileRef.current = activeFile;
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const diagnosticsRef = useRef(diagnostics);
  diagnosticsRef.current = diagnostics;
  const dirtyRef = useRef(false);
  const editVersionRef = useRef(0);
  /** The (project, file) the editor buffer actually belongs to. */
  const loadedDocRef = useRef<{ project: string; file: string } | null>(null);
  const savePromiseRef = useRef<Promise<boolean> | null>(null);

  const activeWsRef = useRef<WebSocket | null>(null);
  const compileGenRef = useRef(0);
  const compilingRef = useRef(false);
  const logBufferRef = useRef<string[]>([]);
  const logFrameRef = useRef<number | null>(null);
  const jumpNonceRef = useRef(0);
  const insertNonceRef = useRef(0);
  const lastShortcutRef = useRef(0);
  const newProjectInputRef = useRef<HTMLInputElement>(null);

  const setStatusMsg = (msg: string, kind: StatusKind = "") => {
    setStatus(msg);
    setStatusKind(kind);
  };

  const markClean = () => {
    dirtyRef.current = false;
    setDirty(false);
    setSaveState("saved");
  };

  // ---------------------------------------------------------------- saving

  /** Save the editor buffer once. Only clears `dirty` if nothing changed meanwhile. */
  const saveOnce = async (): Promise<boolean> => {
    const doc = loadedDocRef.current;
    if (!dirtyRef.current || !doc || !doc.file || isBinaryPath(doc.file)) return true;
    const targetProject = doc.project;
    const targetFile = doc.file;
    const targetContent = contentRef.current;
    const targetVersion = editVersionRef.current;
    setSaveState("saving");
    try {
      await apiClient.saveFile(targetProject, targetFile, targetContent);
      if (
        projectRef.current === targetProject &&
        activeFileRef.current === targetFile &&
        editVersionRef.current === targetVersion
      ) {
        markClean();
      } else if (
        loadedDocRef.current?.project === targetProject &&
        loadedDocRef.current?.file === targetFile
      ) {
        // Edited while saving: still dirty, a debounced save is (re)scheduled by onChange.
        setSaveState("unsaved");
      }
      return true;
    } catch (e) {
      setSaveState("error");
      setStatusMsg(errorText(e, "Could not save file."), "error");
      return false;
    }
  };

  /** Serialized save: waits for any in-flight save before starting another. */
  const saveCurrent = async (): Promise<boolean> => {
    while (savePromiseRef.current) {
      await savePromiseRef.current;
    }
    const p = saveOnce();
    savePromiseRef.current = p;
    try {
      return await p;
    } finally {
      if (savePromiseRef.current === p) savePromiseRef.current = null;
    }
  };

  const debouncedSave = useDebouncedCallback(() => {
    void saveCurrent();
  }, SAVE_DEBOUNCE_MS);

  /** Cancel the pending debounce and persist all edits right now. */
  const flushPendingSave = async (): Promise<boolean> => {
    debouncedSave.cancel();
    for (let i = 0; i < 3; i += 1) {
      if (!dirtyRef.current) return true;
      const ok = await saveCurrent();
      if (!ok) return false;
    }
    return !dirtyRef.current;
  };

  // ------------------------------------------------------------- compiling

  const flushLogBuffer = () => {
    logFrameRef.current = null;
    if (logBufferRef.current.length === 0) return;
    const chunk = logBufferRef.current.join("\n");
    logBufferRef.current = [];
    setLog((prev) => (prev ? `${prev}\n${chunk}` : chunk));
  };

  const resetLog = () => {
    logBufferRef.current = [];
    if (logFrameRef.current !== null) {
      cancelAnimationFrame(logFrameRef.current);
      logFrameRef.current = null;
    }
    setLog("");
  };

  /** Invalidate and close any running compile socket (stale callbacks are ignored). */
  const abandonCompile = () => {
    compileGenRef.current += 1;
    const ws = activeWsRef.current;
    activeWsRef.current = null;
    if (ws && ws.readyState <= WebSocket.OPEN) {
      try {
        ws.close();
      } catch {
        /* ignore */
      }
    }
    compilingRef.current = false;
    setCompiling(false);
  };

  const refreshTree = useCallback(async (name: string) => {
    try {
      const t = await apiClient.getTree(name);
      if (projectRef.current === name) setTree(t);
    } catch {
      /* keep previous tree */
    }
  }, []);

  const compile = async (engineOverride?: Engine) => {
    const name = projectRef.current;
    if (!name) return;
    debouncedCompile.cancel();
    // Latest wins: supersede any running compile.
    abandonCompile();
    const gen = compileGenRef.current;
    compilingRef.current = true;
    setCompiling(true);
    setStatusMsg("Compiling…");

    const saved = await flushPendingSave();
    if (gen !== compileGenRef.current) return;
    if (!saved) {
      compilingRef.current = false;
      setCompiling(false);
      return;
    }

    resetLog();
    const engine = engineOverride ?? settingsRef.current?.engine ?? null;
    let ws: WebSocket;
    try {
      ws = new WebSocket(apiClient.compileWsUrl(name));
    } catch (e) {
      compilingRef.current = false;
      setCompiling(false);
      setStatusMsg(errorText(e, "Could not reach the compile service."), "error");
      return;
    }
    activeWsRef.current = ws;
    let finished = false;
    const isCurrent = () => gen === compileGenRef.current && projectRef.current === name;

    const finish = () => {
      finished = true;
      if (activeWsRef.current === ws) activeWsRef.current = null;
      compilingRef.current = false;
      setCompiling(false);
      flushLogBuffer();
    };

    ws.onopen = () => {
      if (!isCurrent()) return;
      ws.send(JSON.stringify({ engine, force: true }));
    };
    ws.onmessage = (ev) => {
      if (!isCurrent() || finished) return;
      let msg: CompileMessage;
      try {
        msg = JSON.parse(ev.data as string) as CompileMessage;
      } catch {
        return;
      }
      if (msg.type === "log") {
        if (msg.line != null) {
          logBufferRef.current.push(msg.line);
          if (logFrameRef.current === null) {
            logFrameRef.current = requestAnimationFrame(flushLogBuffer);
          }
        }
        return;
      }
      if (
        msg.type === "pdfReady" ||
        msg.type === "done" ||
        msg.type === "error" ||
        msg.type === "cancelled"
      ) {
        finish();
        setDiagnostics(Array.isArray(msg.diagnostics) ? msg.diagnostics : []);
        if (msg.pdf_updated || (msg.ok && msg.pdf_available)) {
          setPdfTick((n) => n + 1);
        }
        if (msg.type === "cancelled" || msg.cancelled) {
          setStatusMsg(msg.message || "Compile cancelled.");
        } else if (msg.ok) {
          setStatusMsg(msg.message || "Compile finished.", "ok");
        } else {
          setStatusMsg(
            msg.message ||
              (msg.pdf_available ? "Compile failed — showing last good PDF." : "Compile failed."),
            "error",
          );
        }
        void refreshTree(name);
        try {
          ws.close();
        } catch {
          /* ignore */
        }
      }
    };
    ws.onerror = () => {
      if (!isCurrent() || finished) return;
      finish();
      setStatusMsg("Could not reach the compile service.", "error");
    };
    ws.onclose = () => {
      if (!isCurrent() || finished) return;
      finish();
      setStatusMsg("Compile connection closed unexpectedly.", "error");
    };
  };

  const debouncedCompile = useDebouncedCallback(() => {
    void compile();
  }, compileDebounceMs);

  const cancelCompile = async () => {
    const name = projectRef.current;
    abandonCompile();
    flushLogBuffer();
    setStatusMsg("Compile cancelled.");
    if (!name) return;
    try {
      await apiClient.cancelCompile(name);
    } catch {
      /* the socket is closed already; nothing else to do */
    }
  };

  const triggerSaveAndCompile = () => {
    const now = Date.now();
    // Monaco and the window listener can both see the same keypress.
    if (now - lastShortcutRef.current < 250) return;
    lastShortcutRef.current = now;
    void compile();
  };

  // --------------------------------------------------------- project flow

  /** Tear down per-project activity before the project changes. */
  const leaveProject = () => {
    debouncedSave.cancel();
    debouncedCompile.cancel();
    abandonCompile();
    resetLog();
    setDiagnostics([]);
    setJumpTo(null);
    loadedDocRef.current = null;
    markClean();
    setActiveFile("");
    setContent("");
  };

  const switchProject = async (name: string) => {
    if (name === projectRef.current) return;
    const saved = await flushPendingSave();
    if (!saved && !window.confirm("Could not save your changes. Switch project anyway?")) {
      return;
    }
    leaveProject();
    setProject(name);
  };

  const refreshProjects = useCallback(async () => {
    try {
      const list = await apiClient.listProjects();
      setProjects(list);
      setLoadError(list.length === 0 ? "No projects yet. Create one with “New project”." : "");
      const current = projectRef.current;
      const next = current && list.some((p) => p.name === current) ? current : (list[0]?.name ?? "");
      if (next !== current) {
        leaveProject();
        setProject(next);
      }
      return list;
    } catch (e) {
      setLoadError(errorText(e, "Could not load projects."));
      return null;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const refreshProviders = useCallback(async () => {
    try {
      setProviders(await apiClient.providers());
    } catch {
      setProviders([]);
    }
  }, []);

  useEffect(() => {
    void refreshProjects();
    void refreshProviders();
    void apiClient
      .health()
      .then((h) => {
        if (typeof h.autocompile_debounce_ms === "number" && h.autocompile_debounce_ms > 0) {
          setCompileDebounceMs(h.autocompile_debounce_ms);
        }
        if (h.tex_available === false) {
          setStatusMsg("No TeX engine found on the server — compiling is unavailable.", "error");
        }
      })
      .catch(() => {
        /* keep defaults */
      });
  }, [refreshProjects, refreshProviders]);

  // Load the selected project.
  useEffect(() => {
    if (!project) {
      setSettings(null);
      setTree([]);
      setActiveFile("");
      setContent("");
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const [s, t] = await Promise.all([apiClient.getSettings(project), apiClient.getTree(project)]);
        if (cancelled) return;
        setSettings(s);
        setTree(t);
        const main = s.main_file;
        if (!main || isBinaryPath(main)) {
          loadedDocRef.current = null;
          setActiveFile(main || "");
          setContent("");
        } else {
          let text = "";
          try {
            text = (await apiClient.getFile(project, main)).content;
          } catch {
            text = "";
          }
          if (cancelled) return;
          loadedDocRef.current = { project, file: main };
          editVersionRef.current += 1;
          setActiveFile(main);
          setContent(text);
        }
        markClean();
        setStatusMsg("Ready");
      } catch (e) {
        if (cancelled) return;
        loadedDocRef.current = null;
        setSettings(null);
        setTree([]);
        setActiveFile("");
        setContent("");
        setStatusMsg(errorText(e, "Could not open project."), "error");
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project]);

  // Close the socket and timers on unmount.
  useEffect(
    () => () => {
      compileGenRef.current += 1;
      activeWsRef.current?.close();
      if (logFrameRef.current !== null) cancelAnimationFrame(logFrameRef.current);
    },
    [],
  );

  // The desktop window asks for this just before it closes.
  const flushRef = useRef(flushPendingSave);
  flushRef.current = flushPendingSave;
  useEffect(() => {
    const save = () => void flushRef.current();
    window.addEventListener("latexeditor:save", save);
    return () => window.removeEventListener("latexeditor:save", save);
  }, []);

  // Warn before leaving with unsaved edits.
  useEffect(() => {
    if (!dirty) return;
    const handler = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [dirty]);

  // Global Ctrl/Cmd+S → save + compile now.
  const shortcutRef = useRef(triggerSaveAndCompile);
  shortcutRef.current = triggerSaveAndCompile;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "s") {
        e.preventDefault();
        shortcutRef.current();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // On focus: re-scan projects/tree; reload the open file only if there are no unsaved edits.
  useEffect(() => {
    const onFocus = () => {
      void refreshProjects();
      const name = projectRef.current;
      if (!name) return;
      void refreshTree(name);
      const doc = loadedDocRef.current;
      if (!doc || doc.project !== name || dirtyRef.current || isBinaryPath(doc.file)) return;
      const version = editVersionRef.current;
      void apiClient
        .getFile(name, doc.file)
        .then((file) => {
          if (
            dirtyRef.current ||
            editVersionRef.current !== version ||
            loadedDocRef.current?.project !== name ||
            loadedDocRef.current?.file !== doc.file
          ) {
            return;
          }
          if (file.content !== contentRef.current) {
            editVersionRef.current += 1;
            setContent(file.content);
          }
        })
        .catch(() => {
          /* file may have been removed externally */
        });
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [refreshProjects, refreshTree]);

  // ------------------------------------------------------------ file flow

  const openFile = async (rawPath: string): Promise<boolean> => {
    const name = projectRef.current;
    const path = normalizePath(rawPath);
    if (!name || !path) return false;
    if (path === activeFileRef.current && loadedDocRef.current?.file === path) return true;
    const saved = await flushPendingSave();
    if (!saved) return false;
    if (projectRef.current !== name) return false;
    if (isBinaryPath(path)) {
      loadedDocRef.current = null;
      setActiveFile(path);
      setContent("");
      markClean();
      return true;
    }
    try {
      const file = await apiClient.getFile(name, path);
      if (projectRef.current !== name) return false;
      loadedDocRef.current = { project: name, file: path };
      editVersionRef.current += 1;
      setActiveFile(path);
      setContent(file.content);
      markClean();
      return true;
    } catch (e) {
      setStatusMsg(errorText(e, "Could not open file."), "error");
      return false;
    }
  };

  const persistSettings = async (next: ProjectSettings) => {
    const name = projectRef.current;
    if (!name) return;
    setSettings(next);
    try {
      await apiClient.saveSettings(name, next);
    } catch (e) {
      setStatusMsg(errorText(e, "Could not save settings."), "error");
    }
  };

  const changeEngine = async (engine: Engine) => {
    const current = settingsRef.current;
    if (!current) return;
    await persistSettings({ ...current, engine });
    void compile(engine);
  };

  const onChange = (value: string) => {
    if (!loadedDocRef.current) return;
    if (value === contentRef.current) return;
    contentRef.current = value;
    editVersionRef.current += 1;
    dirtyRef.current = true;
    setContent(value);
    setDirty(true);
    setSaveState("unsaved");
    debouncedSave();
    if (settingsRef.current?.autocompile) debouncedCompile();
  };

  const onSelectDiagnostic = async (diag: CompileDiagnostic) => {
    const file = normalizePath(diag.file || "") || settingsRef.current?.main_file || "";
    if (file && file !== activeFileRef.current) {
      const ok = await openFile(file);
      if (!ok) return;
    }
    jumpNonceRef.current += 1;
    setJumpTo({ line: Math.max(1, diag.line), column: diag.column ?? 1, nonce: jumpNonceRef.current });
  };

  const onInsertText = (text: string) => {
    if (!loadedDocRef.current) {
      setStatusMsg("Open a text file to insert the reply.", "error");
      return;
    }
    insertNonceRef.current += 1;
    setInsertRequest({ text, nonce: insertNonceRef.current });
  };

  // File-tree CRUD.
  const onCreateFile = async (rawPath: string) => {
    const name = projectRef.current;
    const path = normalizePath(rawPath);
    if (!name || !path) return;
    try {
      await apiClient.createFile(name, path, { content: "" });
      await refreshTree(name);
      if (!isBinaryPath(path) && (await openFile(path))) setPane("editor");
      setStatusMsg(`Created ${path}`, "ok");
    } catch (e) {
      setStatusMsg(errorText(e, "Could not create file."), "error");
    }
  };

  const onCreateFolder = async (rawPath: string) => {
    const name = projectRef.current;
    const path = normalizePath(rawPath);
    if (!name || !path) return;
    try {
      await apiClient.createFile(name, path, { isDirectory: true });
      await refreshTree(name);
      setStatusMsg(`Created folder ${path}`, "ok");
    } catch (e) {
      setStatusMsg(errorText(e, "Could not create folder."), "error");
    }
  };

  const onDeletePath = async (path: string, isDirectory: boolean) => {
    const name = projectRef.current;
    if (!name) return;
    const affects = (p: string) => p === path || (isDirectory && p.startsWith(`${path}/`));
    const activeAffected = affects(activeFileRef.current);
    if (activeAffected) {
      // Discard pending edits for the file being deleted.
      debouncedSave.cancel();
      loadedDocRef.current = null;
      markClean();
    }
    try {
      await apiClient.deleteFile(name, path);
      await refreshTree(name);
      setStatusMsg(`Deleted ${path}`, "ok");
      if (activeAffected && projectRef.current === name) {
        const main = settingsRef.current?.main_file ?? "";
        if (main && !affects(main)) {
          await openFile(main);
        } else {
          setActiveFile("");
          setContent("");
        }
      }
    } catch (e) {
      setStatusMsg(errorText(e, "Could not delete."), "error");
    }
  };

  const onSetMainFile = async (path: string) => {
    const current = settingsRef.current;
    if (!current) return;
    await persistSettings({ ...current, main_file: path });
    setStatusMsg(`Main file set to ${path}`, "ok");
  };

  // Project CRUD.
  const createProject = async () => {
    const name = newProjectName.trim();
    if (!name || projectBusy) return;
    setProjectBusy(true);
    try {
      await apiClient.createProject(name);
      setNewProjectOpen(false);
      setNewProjectName("");
      await refreshProjects();
      await switchProject(name);
      setStatusMsg(`Created project ${name}`, "ok");
    } catch (e) {
      setStatusMsg(errorText(e, "Could not create project."), "error");
    } finally {
      setProjectBusy(false);
    }
  };

  const deleteProject = async () => {
    const name = projectRef.current;
    if (!name || projectBusy) return;
    if (!window.confirm(`Delete project "${name}" and all of its files? This cannot be undone.`)) {
      return;
    }
    setProjectBusy(true);
    try {
      leaveProject();
      await apiClient.deleteProject(name);
      await refreshProjects();
      setStatusMsg(`Deleted project ${name}`, "ok");
    } catch (e) {
      setStatusMsg(errorText(e, "Could not delete project."), "error");
    } finally {
      setProjectBusy(false);
    }
  };

  useEffect(() => {
    if (newProjectOpen) newProjectInputRef.current?.focus();
  }, [newProjectOpen]);

  const changeTheme = (id: EditorThemeId) => {
    setTheme(id);
    try {
      localStorage.setItem(THEME_KEY, id);
    } catch {
      /* ignore */
    }
  };

  // ----------------------------------------------------------------- view

  const activeIsBinary = Boolean(activeFile) && isBinaryPath(activeFile);
  const fileDiagnostics = diagnostics.filter(
    (d) => normalizePath(d.file || settings?.main_file || "") === activeFile,
  );
  const saveLabel =
    saveState === "saving" ? "Saving…" : saveState === "error" ? "Save failed" : dirty ? "Unsaved" : "Saved";
  const saveClass =
    saveState === "saving" ? "saving" : saveState === "error" ? "error" : dirty ? "unsaved" : "saved";

  const [assistant, setAssistant] = useState(false);
  const [pane, setPane] = useState("editor");

  // -------------------------------------------------------------- elements

  const [inserting, setInserting] = useState(false);
  const [editorHandle, setEditorHandle] = useState<EditorHandle | null>(null);
  const [elementRequest, setElementRequest] = useState<{ id: string; nonce: number } | null>(null);
  const [otherTexts, setOtherTexts] = useState<Record<string, string>>({});
  const canInsert = Boolean(activeFile) && !activeIsBinary && (isTex(activeFile) || isBib(activeFile));
  const { found, tick } = useElementAtCursor(editorHandle, activeFile);

  /** Open the sidebar, on a given element or on the list. */
  const openElements = (id: string) => {
    if (!canInsert) return;
    setAssistant(false);
    setInserting(true);
    setPane("insert");
    setElementRequest((prev) => ({ id, nonce: (prev?.nonce ?? 0) + 1 }));
  };
  const closeElements = () => {
    setInserting(false);
    setPane((p) => (p === "insert" ? "editor" : p));
  };
  onSlashPick(openElements);

  const files = useMemo(() => listFiles(tree), [tree]);
  // The tree is rebuilt after every compile; only reload sources when it could matter.
  useEffect(() => {
    if (!inserting || !project) return;
    let stale = false;
    const paths = files.filter((p) => SOURCE_FILE.test(p) && p !== activeFile).slice(0, MAX_SOURCE_FILES);
    void Promise.all(
      paths.map((p) =>
        apiClient.getFile(project, p).then(
          (f) => [p, f.content] as const,
          () => null,
        ),
      ),
    ).then((loaded) => {
      if (!stale) setOtherTexts(Object.fromEntries(loaded.filter((x) => x !== null)));
    });
    return () => {
      stale = true;
    };
  }, [inserting, project, files, activeFile]);

  const elementContext = useMemo(() => {
    const output = (settings?.main_file ?? "").replace(/\.\w+$/, ".pdf");
    return readProject(
      inserting ? { ...otherTexts, [activeFile]: content } : {},
      files.filter((p) => IMAGE_FILE.test(p) && p !== output),
      files.filter(isBib),
      settings?.spell_lang ?? "en",
    );
  }, [inserting, otherTexts, activeFile, content, files, settings?.main_file, settings?.spell_lang]);

  const readProjectFile = async (path: string): Promise<string | null> => {
    try {
      return (await apiClient.getFile(projectRef.current, path)).content;
    } catch {
      return null;
    }
  };
  const writeProjectFile = async (path: string, text: string): Promise<boolean> => {
    const name = projectRef.current;
    // The open file is only ever changed through the editor.
    if (!name || path === activeFileRef.current) return false;
    try {
      await apiClient.saveFile(name, path, text);
      if (projectRef.current === name) setOtherTexts((prev) => ({ ...prev, [path]: text }));
      void refreshTree(name);
      return true;
    } catch {
      return false;
    }
  };
  const uploadImage = async (file: File): Promise<string | null> => {
    const name = projectRef.current;
    const safe = file.name
      .normalize("NFD")
      .replace(/\p{M}+/gu, "")
      .replace(/[^A-Za-z0-9._-]+/g, "-")
      .replace(/^[-.]+/, "");
    try {
      const { path } = await apiClient.uploadImage(name, `figures/${safe || "image.png"}`, file);
      await refreshTree(name);
      setStatusMsg(`Added ${path}`, "ok");
      return path;
    } catch (e) {
      setStatusMsg(errorText(e, "Could not add the image."), "error");
      return null;
    }
  };
  const menu = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const closeMenu = (event: PointerEvent) => {
      if (menu.current && !menu.current.contains(event.target as Node)) menu.current.open = false;
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (menu.current?.open) menu.current.open = false;
      else setAssistant(false);
    };
    document.addEventListener("pointerdown", closeMenu);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", closeMenu);
      document.removeEventListener("keydown", escape);
    };
  }, []);

  return (
    <div className="app" data-pane={pane} data-inserting={inserting && canInsert}>
      <header className="toolbar">
        <img src="/bird.svg" className="brand" alt="LatexEditor" />
        <div className="project-picker">
          <select
            value={project}
            onChange={(e) => void switchProject(e.target.value)}
            aria-label="Project"
            disabled={projectBusy}
          >
            {projects.length === 0 && <option value="">No projects</option>}
            {projects.map((p) => (
              <option key={p.name}>{p.name}</option>
            ))}
          </select>
          <ChevronDown />
        </div>
        <button
          className="tool"
          aria-label="New project"
          title="New project"
          onClick={() => setNewProjectOpen((v) => !v)}
        >
          <Plus />
        </button>
        <details ref={menu} className="preferences">
          <summary title="Workspace settings" aria-label="Workspace settings">
            <SlidersHorizontal />
          </summary>
          <div className="preferences-body">
            <label>
              Compiler
              <select
                value={settings?.engine ?? "pdflatex"}
                disabled={!settings}
                onChange={(e) => void changeEngine(e.target.value as Engine)}
                aria-label="Engine"
                title="TeX engine"
              >
                <option value="pdflatex">pdflatex</option>
                <option value="xelatex">xelatex</option>
                <option value="lualatex">lualatex</option>
              </select>
            </label>
            <label>
              Spelling
              <select
                value={settings?.spell_lang ?? "en"}
                disabled={!settings}
                onChange={(e) =>
                  settings && void persistSettings({ ...settings, spell_lang: e.target.value as SpellLang })
                }
                aria-label="Spell language"
                title="Spell-check language"
              >
                <option value="en">English</option>
                <option value="fr">French</option>
              </select>
            </label>
            <label>
              Editor theme
              <select
                value={theme}
                onChange={(e) => changeTheme(e.target.value as EditorThemeId)}
                aria-label="Editor theme"
                title="Editor theme"
              >
                {EDITOR_THEMES.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.label}
                  </option>
                ))}
              </select>
            </label>
            <button className="tool" onClick={() => void refreshProjects()}>
              <RefreshCw />
              Refresh projects
            </button>
            <button
              className="tool danger"
              disabled={!project || projectBusy}
              onClick={() => {
                if (menu.current) menu.current.open = false;
                void deleteProject();
              }}
            >
              <Trash2 />
              Delete project
            </button>
          </div>
        </details>
        <span className="spacer" />
        <button
          className="tool assistant-trigger"
          aria-pressed={assistant}
          aria-label="AI assistant"
          onClick={() => {
            closeElements();
            setAssistant(!assistant);
          }}
        >
          <Sparkles />
          <span>Assistant</span>
        </button>
        <button
          className="tool live"
          role="switch"
          aria-checked={!!settings?.autocompile}
          aria-label="Autocompile"
          disabled={!settings}
          title="Compile automatically while typing"
          onClick={() =>
            settings && void persistSettings({ ...settings, autocompile: !settings.autocompile })
          }
        >
          <span className="switch" />
          <span>Auto</span>
        </button>
        <button
          className="compile"
          disabled={!project}
          onClick={() => (compiling ? void cancelCompile() : void compile())}
          title={compiling ? "Cancel compilation" : "Save and compile (Ctrl+S)"}
        >
          {compiling ? <Square fill="currentColor" /> : <Play fill="currentColor" />}
          {compiling ? "Cancel" : "Compile"}
        </button>
      </header>
      <nav className="pane-switch" aria-label="Workspace panes">
        {Object.entries({ files: "Files", editor: "Source", insert: "Insert", right: "PDF" }).map(([id, name]) => (
          <button
            key={id}
            aria-pressed={pane === id}
            disabled={id === "insert" && !canInsert}
            onClick={() => (id !== "insert" ? setPane(id) : inserting ? setPane(id) : openElements(""))}
          >
            {name}
          </button>
        ))}
      </nav>

      {newProjectOpen ? (
        <form
          className="new-project-bar"
          onSubmit={(e) => {
            e.preventDefault();
            void createProject();
          }}
        >
          <label htmlFor="new-project-name">New project</label>
          <input
            id="new-project-name"
            ref={newProjectInputRef}
            value={newProjectName}
            onChange={(e) => setNewProjectName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") setNewProjectOpen(false);
            }}
            placeholder="my-paper"
            disabled={projectBusy}
          />
          <button type="submit" disabled={projectBusy || !newProjectName.trim()}>
            {projectBusy ? "Creating…" : "Create"}
          </button>
          <button type="button" className="ghost" onClick={() => setNewProjectOpen(false)}>
            Cancel
          </button>
        </form>
      ) : null}

      {loadError && !project ? (
        <div className="empty-state">{loadError}</div>
      ) : (
        <div className="workspace">
          <Group
            orientation="horizontal"
            id="main"
            className="main-group"
            defaultLayout={loadLayout(LAYOUT_KEY, Object.keys(MAIN_LAYOUT_DEFAULT)) ?? MAIN_LAYOUT_DEFAULT}
            onLayoutChanged={(layout) => saveLayout(LAYOUT_KEY, layout)}
          >
            <Panel id="files" minSize="170px" className="panel">
              <FileTree
                tree={tree}
                active={activeFile}
                mainFile={settings?.main_file}
                onOpen={async (p) => {
                  if (await openFile(p)) setPane("editor");
                }}
                onCreateFile={project ? onCreateFile : undefined}
                onCreateFolder={project ? onCreateFolder : undefined}
                onDeletePath={project ? onDeletePath : undefined}
                onSetMainFile={settings ? onSetMainFile : undefined}
              />
              {!activeIsBinary && (
                <Outline
                  source={content}
                  jump={(line) => {
                    setPane("editor");
                    setJumpTo({ line, nonce: ++jumpNonceRef.current });
                  }}
                />
              )}
            </Panel>

            <Separator className="resize-handle vertical" />

            <Panel id="editor" minSize="25%" className="editor-wrap panel">
              <div className="panel-title-row editor-header">
                <span className="editor-filename" title={activeFile}>
                  <CodeXml />
                  {activeFile || "Editor"}
                </span>
                {canInsert && (
                  <div className="element-actions">
                    {found?.values && !inserting && (
                      <button className="tool" onClick={() => {
                        setAssistant(false);
                        setInserting(true);
                        setPane("insert");
                      }}>
                        <Pencil />
                        Edit {found.def.name.toLowerCase()}
                      </button>
                    )}
                    <button
                      className="tool insert-trigger"
                      aria-pressed={inserting}
                      title="Insert a table, figure, equation… (Ctrl+I, or type / on an empty line)"
                      onClick={() => (inserting ? closeElements() : openElements(""))}
                    >
                      <SquarePlus />
                      Insert
                    </button>
                  </div>
                )}
                {activeFile && !activeIsBinary ? (
                  <span className={`save-indicator ${saveClass}`}>
                    {saveClass === "saved" && <Check />}
                    {saveLabel}
                  </span>
                ) : null}
              </div>
              <div className="monaco-host">
                {activeFile && !activeIsBinary ? (
                  <MonacoEditor
                    value={content}
                    onChange={onChange}
                    spellLang={settings?.spell_lang ?? "en"}
                    path={`${project}/${activeFile}`}
                    theme={theme}
                    diagnostics={fileDiagnostics}
                    jumpTo={jumpTo}
                    onSaveShortcut={triggerSaveAndCompile}
                    insertRequest={insertRequest}
                    onHandle={setEditorHandle}
                    onInsertShortcut={() => openElements("")}
                  />
                ) : activeIsBinary ? (
                  <div className="empty-state binary-notice">
                    <strong>{activeFile}</strong> is a binary file and can’t be edited here.
                    {activeFile.toLowerCase().endsWith(".pdf") ? null : (
                      <div className="binary-hint">
                        Reference it from your .tex source (e.g. <code>\includegraphics</code>).
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="empty-state">Open a file from the tree.</div>
                )}
              </div>
            </Panel>

            <Separator className="resize-handle vertical" />

            <Panel id="right" minSize="22%" className="right-stack panel">
              <PreviewStack
                project={project}
                tick={pdfTick}
                log={log}
                compiling={compiling}
                diagnostics={diagnostics}
                onSelectDiagnostic={(d) => {
                  setPane("editor");
                  void onSelectDiagnostic(d);
                }}
              />
            </Panel>
          </Group>
          {inserting && canInsert && (
            <ElementSidebar
              key={project}
              editor={editorHandle}
              path={activeFile}
              mainFile={settings?.main_file ?? ""}
              found={found}
              tick={tick}
              context={elementContext}
              texts={otherTexts}
              request={elementRequest}
              readFile={readProjectFile}
              writeFile={writeProjectFile}
              uploadImage={uploadImage}
              notify={setStatusMsg}
              onClose={closeElements}
            />
          )}
        </div>
      )}
      <aside className="assistant-drawer" hidden={!assistant} aria-label="AI assistant">
        <div className="panel-title-row">
          <Sparkles />
          Assistant
          <button className="tool" aria-label="Close assistant" onClick={() => setAssistant(false)}>
            <X />
          </button>
        </div>
        <AiPanel
          providers={providers}
          onProvidersChanged={() => void refreshProviders()}
          getContext={() => contentRef.current}
          getDiagnostics={() => diagnosticsRef.current}
          onInsertText={(text) => {
            setPane("editor");
            onInsertText(text);
            setAssistant(false);
          }}
        />
      </aside>
      <footer>
        <span className={`status ${statusKind}`} role="status" title={status}>
          {status}
        </span>
        <span className="engine">{settings?.engine}</span>
        {activeFile && !activeIsBinary && (
          <span>
            <FileText />
            {content.split("\n").length} lines
          </span>
        )}
      </footer>
    </div>
  );
}
