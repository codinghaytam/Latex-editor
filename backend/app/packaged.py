"""Per-user folders and system checks for the AppImage and the Windows app.

Those have a `packaged` file in their root. The app folder may be read-only there, so everything the
app writes goes to the user's own folders. Call `setup()` before importing `app.config`.
"""

from __future__ import annotations

import os
from pathlib import Path
import shutil
import sys

ROOT = Path(__file__).resolve().parents[2]


def _user_dirs() -> tuple[Path, Path]:
    """Folders for settings and for files that can be made again."""
    home = Path.home()
    if sys.platform == "win32":
        return (
            Path(os.environ.get("APPDATA") or home / "AppData" / "Roaming") / "LatexEditor",
            Path(os.environ.get("LOCALAPPDATA") or home / "AppData" / "Local") / "LatexEditor" / "cache",
        )
    return (
        Path(os.environ.get("XDG_CONFIG_HOME") or home / ".config") / "latexeditor",
        Path(os.environ.get("XDG_CACHE_HOME") or home / ".cache") / "latexeditor",
    )


def _browser_sandbox_blocked() -> bool:
    """Whether Linux refuses the user namespaces that Qt's web view isolates itself with."""

    def value(path: str) -> str:
        try:
            return Path(path).read_text().strip()
        except OSError:
            return ""

    return (
        value("/proc/sys/kernel/apparmor_restrict_unprivileged_userns") == "1"
        or value("/proc/sys/kernel/unprivileged_userns_clone") == "0"
        or value("/proc/sys/user/max_user_namespaces") == "0"
    )


def setup() -> None:
    if not (ROOT / "packaged").is_file():
        return
    config, cache = _user_dirs()
    os.environ.setdefault("LATEXEDITOR_ENV_FILE", str(config / ".env"))
    os.environ.setdefault("TEXMFVAR", str(cache / "texmf-var"))
    os.environ.setdefault("TEXMFCONFIG", str(cache / "texmf-config"))

    if "PROJECTS_ROOT" not in os.environ:
        projects = Path.home() / "LatexEditorProjects"
        os.environ["PROJECTS_ROOT"] = str(projects)
        if not projects.exists():
            shutil.copytree(ROOT / "projects-template", projects)

    # Ubuntu 24.04 and others only allow this for programs installed by the system, and the window would
    # not open. It only ever shows LatexEditor's own pages, so running without the sandbox is acceptable.
    if sys.platform == "linux" and _browser_sandbox_blocked():
        os.environ.setdefault("QTWEBENGINE_DISABLE_SANDBOX", "1")
