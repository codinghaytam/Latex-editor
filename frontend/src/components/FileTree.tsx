import { File, FilePlus2, FileText, FolderPlus, Folder, FolderOpen, Trash2, Plus, ChevronRight, ChevronDown } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { FileNode } from "../api/client";

interface Props {
  tree: FileNode[];
  active: string;
  mainFile?: string;
  onOpen: (path: string) => void;
  onCreateFile?: (path: string) => void | Promise<void>;
  onCreateFolder?: (path: string) => void | Promise<void>;
  onDeletePath?: (path: string, isDirectory: boolean) => void | Promise<void>;
  onSetMainFile?: (path: string) => void | Promise<void>;
}

type CreateMode = { kind: "file" | "folder"; parent: string } | null;

interface NodeProps {
  node: FileNode;
  depth: number;
  active: string;
  mainFile?: string;
  collapsed: Set<string>;
  toggle: (path: string) => void;
  onOpen: (path: string) => void;
  onNewIn?: (parent: string) => void;
  onDeletePath?: (path: string, isDirectory: boolean) => void | Promise<void>;
  onSetMainFile?: (path: string) => void | Promise<void>;
}

function confirmDelete(node: FileNode): boolean {
  const what = node.type === "directory" ? `folder "${node.path}" and everything in it` : `"${node.path}"`;
  return window.confirm(`Delete ${what}? This cannot be undone.`);
}

function Node(props: NodeProps) {
  const { node, depth, active, mainFile, collapsed, toggle, onOpen, onNewIn, onDeletePath, onSetMainFile } =
    props;
  const style = { ["--depth" as string]: depth };

  if (node.type === "directory") {
    const isCollapsed = collapsed.has(node.path);
    return (
      <>
        <div
          className="file-item dir"
          style={style}
          role="button"
          tabIndex={0}
          aria-expanded={!isCollapsed}
          onClick={() => toggle(node.path)}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              toggle(node.path);
            }
          }}
        >
          <span className="file-caret">{isCollapsed ? <ChevronRight /> : <ChevronDown />}</span>{isCollapsed ? <Folder /> : <FolderOpen />}
          <span className="file-name">{node.name}</span>
          <span className="file-actions">
            {onNewIn ? (
              <button
                type="button"
                className="file-action"
                title={`New file in ${node.path}`}
                onClick={(e) => {
                  e.stopPropagation();
                  onNewIn(node.path);
                }}
              >
                <Plus />
              </button>
            ) : null}
            {onDeletePath ? (
              <button
                type="button"
                className="file-action danger"
                title={`Delete ${node.path}`}
                onClick={(e) => {
                  e.stopPropagation();
                  if (confirmDelete(node)) void onDeletePath(node.path, true);
                }}
              >
                <Trash2 />
              </button>
            ) : null}
          </span>
        </div>
        {!isCollapsed
          ? (node.children ?? []).map((child) => (
              <Node key={child.path} {...props} node={child} depth={depth + 1} />
            ))
          : null}
      </>
    );
  }

  const isMain = mainFile === node.path;
  const isTex = node.name.toLowerCase().endsWith(".tex");
  return (
    <div
      className={`file-item${active === node.path ? " active" : ""}${isMain ? " main" : ""}`}
      style={style}
      onClick={() => onOpen(node.path)}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === "Enter") onOpen(node.path);
      }}
      title={node.path}
    >
      {isTex ? <FileText /> : <File />}
      <span className="file-name">{node.name}</span>
      {isMain ? <span className="file-badge main">Main</span> : null}
      <span className="file-actions">
        {isTex && !isMain && onSetMainFile ? (
          <button
            type="button"
            className="file-action"
            title="Set as main file"
            onClick={(e) => {
              e.stopPropagation();
              void onSetMainFile(node.path);
            }}
          >
            main
          </button>
        ) : null}
        {onDeletePath ? (
          <button
            type="button"
            className="file-action danger"
            title={`Delete ${node.path}`}
            onClick={(e) => {
              e.stopPropagation();
              if (confirmDelete(node)) void onDeletePath(node.path, false);
            }}
          >
            <Trash2 />
          </button>
        ) : null}
      </span>
    </div>
  );
}

export function FileTree({
  tree,
  active,
  mainFile,
  onOpen,
  onCreateFile,
  onCreateFolder,
  onDeletePath,
  onSetMainFile,
}: Props) {
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const [createMode, setCreateMode] = useState<CreateMode>(null);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (createMode) inputRef.current?.focus();
  }, [createMode]);

  const toggle = (path: string) =>
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });

  const startCreate = (kind: "file" | "folder", parent = "") => {
    setCreateMode({ kind, parent });
    setDraft(parent ? `${parent}/` : "");
    if (parent) {
      setCollapsed((prev) => {
        const next = new Set(prev);
        next.delete(parent);
        return next;
      });
    }
  };

  const submitCreate = async () => {
    if (!createMode) return;
    const path = draft.trim().replace(/^\/+|\/+$/g, "");
    if (!path || busy) {
      if (!path) setCreateMode(null);
      return;
    }
    setBusy(true);
    try {
      if (createMode.kind === "file") await onCreateFile?.(path);
      else await onCreateFolder?.(path);
      setCreateMode(null);
      setDraft("");
    } finally {
      setBusy(false);
    }
  };

  const canCreate = Boolean(onCreateFile || onCreateFolder);

  return (
    <div className="file-tree-wrap">
      <div className="panel-title-row">
        <span className="panel-title-text">Project files</span>
        {canCreate ? (
          <span className="file-tree-header-actions">
            {onCreateFile ? (
              <button
                type="button"
                className="ghost tiny"
                title="New file"
                onClick={() => startCreate("file")}
              >
                <FilePlus2 />
              </button>
            ) : null}
            {onCreateFolder ? (
              <button
                type="button"
                className="ghost tiny"
                title="New folder"
                onClick={() => startCreate("folder")}
              >
                <FolderPlus />
              </button>
            ) : null}
          </span>
        ) : null}
      </div>

      {createMode ? (
        <form
          className="file-create"
          onSubmit={(e) => {
            e.preventDefault();
            void submitCreate();
          }}
        >
          <input
            ref={inputRef}
            value={draft}
            disabled={busy}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") setCreateMode(null);
            }}
            placeholder={createMode.kind === "file" ? "chapters/intro.tex" : "figures"}
            aria-label={createMode.kind === "file" ? "New file path" : "New folder path"}
          />
          <button type="submit" className="tiny" disabled={busy || !draft.trim()}>
            Add
          </button>
          <button type="button" className="ghost tiny" onClick={() => setCreateMode(null)}>
            ✕
          </button>
        </form>
      ) : null}

      {tree.length === 0 ? (
        <div className="empty-state">This project has no files yet.</div>
      ) : (
        <div className="file-tree">
          {tree.map((n) => (
            <Node
              key={n.path}
              node={n}
              depth={0}
              active={active}
              mainFile={mainFile}
              collapsed={collapsed}
              toggle={toggle}
              onOpen={onOpen}
              onNewIn={onCreateFile ? (parent) => startCreate("file", parent) : undefined}
              onDeletePath={onDeletePath}
              onSetMainFile={onSetMainFile}
            />
          ))}
        </div>
      )}
    </div>
  );
}
