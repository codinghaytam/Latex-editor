from __future__ import annotations

import json
import re
import shutil
from pathlib import Path

from fastapi import HTTPException

from app.config import get_settings
from app.models import FileNode, ProjectSettings

SAFE_NAME = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$")
SETTINGS_FILE = ".latexeditor.json"
AUX_SUFFIXES = (
    ".aux",
    ".fdb_latexmk",
    ".fls",
    ".log",
    ".out",
    ".toc",
    ".bbl",
    ".blg",
    ".synctex.gz",
    ".nav",
    ".snm",
    ".vrb",
    ".xdv",
    ".dvi",
    ".lof",
    ".lot",
    ".idx",
    ".ilg",
    ".ind",
)

# Formats every supported engine can include.
IMAGE_SUFFIXES = (".png", ".jpg", ".jpeg", ".pdf", ".eps")
MAX_IMAGE_BYTES = 50 * 1024 * 1024


def projects_root() -> Path:
    root = get_settings().projects_root
    root.mkdir(parents=True, exist_ok=True)
    return root.resolve()


def validate_project_name(name: str) -> str:
    if not SAFE_NAME.match(name):
        raise HTTPException(
            status_code=400,
            detail="Project names can only use letters, numbers, dots, dashes, and underscores.",
        )
    return name


def project_dir(name: str) -> Path:
    validate_project_name(name)
    root = projects_root()
    path = (root / name).resolve()
    if path == root or not path.is_relative_to(root):
        raise HTTPException(status_code=400, detail="Invalid project path.")
    return path


def resolve_under_project(name: str, rel_path: str) -> Path:
    base = project_dir(name)
    if not base.exists():
        raise HTTPException(status_code=404, detail="Project not found.")
    cleaned = rel_path.replace("\\", "/").lstrip("/")
    if ".." in Path(cleaned).parts:
        raise HTTPException(status_code=400, detail="Invalid file path.")
    target = (base / cleaned).resolve()
    if not target.is_relative_to(base):
        raise HTTPException(status_code=400, detail="Invalid file path.")
    return target


def default_settings() -> ProjectSettings:
    return ProjectSettings()


def load_settings(name: str) -> ProjectSettings:
    base = project_dir(name)
    if not base.exists():
        raise HTTPException(status_code=404, detail="Project not found.")
    settings_path = base / SETTINGS_FILE
    if not settings_path.exists():
        settings = default_settings()
        save_settings(name, settings)
        return settings
    try:
        data = json.loads(settings_path.read_text(encoding="utf-8"))
        return ProjectSettings.model_validate(data)
    except Exception:
        return default_settings()


def save_settings(name: str, settings: ProjectSettings) -> ProjectSettings:
    base = project_dir(name)
    if not base.exists():
        raise HTTPException(status_code=404, detail="Project not found.")
    cleaned_main = validate_main_file(settings.main_file)
    validated = settings.model_copy(update={"main_file": cleaned_main})
    path = base / SETTINGS_FILE
    path.write_text(validated.model_dump_json(indent=2), encoding="utf-8")
    return validated


def list_projects() -> list[str]:
    root = projects_root()
    return sorted(
        p.name
        for p in root.iterdir()
        if p.is_dir() and not p.name.startswith(".") and SAFE_NAME.match(p.name)
    )


def validate_main_file(main_file: str) -> str:
    cleaned = (main_file or "").strip().replace("\\", "/").lstrip("/")
    while cleaned.startswith("./"):
        cleaned = cleaned[2:]
    parts = Path(cleaned).parts if cleaned else ()
    if (
        not cleaned
        or cleaned.endswith("/")
        or any(part in ("..", ".") for part in parts)
        or any(part.startswith(".") for part in parts)
        or Path(cleaned).suffix.lower() not in (".tex", ".ltx")
    ):
        raise HTTPException(
            status_code=400,
            detail="The main file must be a .tex file inside the project (for example main.tex).",
        )
    return cleaned


def create_project(name: str, main_file: str = "main.tex") -> Path:
    validate_project_name(name)
    main_file = validate_main_file(main_file)
    base = project_dir(name)
    if base.exists():
        raise HTTPException(status_code=409, detail="A project with that name already exists.")
    main = (base / main_file).resolve()
    if not main.is_relative_to(base) or main == base:
        raise HTTPException(status_code=400, detail="Invalid main file path.")
    base.mkdir(parents=True)
    try:
        main.parent.mkdir(parents=True, exist_ok=True)
        main.write_text(
            r"""\documentclass{article}
\begin{document}
Hello from LatexEditor.
\end{document}
""",
            encoding="utf-8",
        )
        save_settings(name, ProjectSettings(main_file=main_file))
    except Exception:
        shutil.rmtree(base, ignore_errors=True)
        raise
    return base


def delete_project(name: str) -> None:
    base = project_dir(name)
    if not base.exists():
        raise HTTPException(status_code=404, detail="Project not found.")
    shutil.rmtree(base)


def build_tree(name: str) -> list[FileNode]:
    base = project_dir(name)
    if not base.exists():
        raise HTTPException(status_code=404, detail="Project not found.")

    def walk(directory: Path) -> list[FileNode]:
        nodes: list[FileNode] = []
        for entry in sorted(directory.iterdir(), key=lambda p: (not p.is_dir(), p.name.lower())):
            if entry.name.startswith(".") or entry.name == SETTINGS_FILE:
                continue
            if entry.is_file() and entry.name.lower().endswith(AUX_SUFFIXES):
                continue
            rel = str(entry.relative_to(base)).replace("\\", "/")
            if entry.is_dir():
                nodes.append(
                    FileNode(name=entry.name, path=rel, type="directory", children=walk(entry))
                )
            else:
                nodes.append(FileNode(name=entry.name, path=rel, type="file"))
        return nodes

    return walk(base)


def read_file(name: str, rel_path: str) -> str:
    path = resolve_under_project(name, rel_path)
    if not path.exists() or not path.is_file():
        raise HTTPException(status_code=404, detail="File not found.")
    try:
        return path.read_text(encoding="utf-8")
    except UnicodeDecodeError:
        raise HTTPException(status_code=400, detail="That file is not plain text and cannot be opened in the editor.")


def write_file(name: str, rel_path: str, content: str) -> None:
    path = resolve_under_project(name, rel_path)
    if path == project_dir(name) or path.is_dir():
        raise HTTPException(status_code=400, detail="That path is a folder, not a file.")
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(content, encoding="utf-8")


def store_image(name: str, rel_path: str, data: bytes) -> str:
    """Save an uploaded image without ever replacing a file. Returns the path used."""
    path = resolve_under_project(name, rel_path)
    base = project_dir(name)
    if not base.exists():
        raise HTTPException(status_code=404, detail="Project not found.")
    if path.suffix.lower() not in IMAGE_SUFFIXES:
        raise HTTPException(status_code=400, detail="Use a PNG, JPG, PDF or EPS image.")
    if not data:
        raise HTTPException(status_code=400, detail="That image is empty.")
    path.parent.mkdir(parents=True, exist_ok=True)
    stem, number = path.stem, 1
    while True:
        try:
            with path.open("xb") as handle:
                handle.write(data)
            return path.relative_to(base).as_posix()
        except FileExistsError:
            number += 1
            path = path.with_name(f"{stem}-{number}{path.suffix}")


def create_path(name: str, rel_path: str, content: str = "", is_directory: bool = False) -> None:
    path = resolve_under_project(name, rel_path)
    if path.exists():
        raise HTTPException(status_code=409, detail="That path already exists.")
    if is_directory:
        path.mkdir(parents=True, exist_ok=False)
    else:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(content, encoding="utf-8")


def delete_path(name: str, rel_path: str) -> None:
    path = resolve_under_project(name, rel_path)
    if path == project_dir(name):
        raise HTTPException(status_code=400, detail="Cannot delete the project root.")
    if not path.exists():
        raise HTTPException(status_code=404, detail="File not found.")
    if path.is_dir():
        shutil.rmtree(path)
    else:
        path.unlink()
