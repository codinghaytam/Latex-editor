import type { FileNode } from "../api/client";

interface Props {
  tree: FileNode[];
  active: string;
  onOpen: (path: string) => void;
}

function Node({
  node,
  active,
  onOpen,
  depth,
}: {
  node: FileNode;
  active: string;
  onOpen: (path: string) => void;
  depth: number;
}) {
  if (node.type === "directory") {
    return (
      <>
        <div className="file-item dir" style={{ ["--depth" as string]: depth }}>
          {node.name}/
        </div>
        {(node.children ?? []).map((child) => (
          <Node key={child.path} node={child} active={active} onOpen={onOpen} depth={depth + 1} />
        ))}
      </>
    );
  }
  return (
    <div
      className={`file-item${active === node.path ? " active" : ""}`}
      style={{ ["--depth" as string]: depth }}
      onClick={() => onOpen(node.path)}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === "Enter") onOpen(node.path);
      }}
    >
      {node.name}
    </div>
  );
}

export function FileTree({ tree, active, onOpen }: Props) {
  if (tree.length === 0) {
    return <div className="empty-state">This project has no files yet.</div>;
  }
  return (
    <div className="file-tree">
      {tree.map((n) => (
        <Node key={n.path} node={n} active={active} onOpen={onOpen} depth={0} />
      ))}
    </div>
  );
}
