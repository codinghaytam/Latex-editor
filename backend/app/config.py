from functools import lru_cache
import os
from pathlib import Path
import platform
import subprocess
import sys

from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict


# The desktop window has no console, so Windows would open one for every tool it runs. 0 elsewhere.
NO_CONSOLE: int = getattr(subprocess, "CREATE_NO_WINDOW", 0)


def _default_app_root() -> Path:
    env_root = os.environ.get("LATEXEDITOR_HOME") or os.environ.get("APP_ROOT")
    if env_root:
        return Path(env_root).expanduser().resolve()
    # backend/app/config.py -> repo or bundle root
    return Path(__file__).resolve().parents[2]


def _default_projects_root() -> Path:
    # Preserve container default when running inside the Docker image.
    docker_projects = Path("/data/projects")
    if docker_projects.is_dir() and Path("/app/backend").is_dir():
        return docker_projects
    return _default_app_root() / "projects"


def _default_prompts_root() -> Path:
    return _default_app_root() / "prompts"


def _default_static_root() -> Path:
    return _default_app_root() / "frontend" / "dist"


def _detect_bundled_tex_bin() -> Path | None:
    root = _default_app_root()
    search_roots = [
        root / "tex" / "bin",
        root / "runtime" / "tex" / "bin",
        root / "dist-offline" / "latexeditor-offline" / "runtime" / "tex" / "bin",
    ]
    for bin_root in search_roots:
        if bin_root.is_dir():
            found = _pick_platform_bin(bin_root)
            if found is not None:
                return found
    return None


def _pick_platform_bin(bin_root: Path) -> Path | None:
    system = sys.platform
    machine = platform.machine().lower()
    candidates: list[str] = []
    if system == "win32":
        candidates = ["windows", "win32"]
    elif system == "darwin":
        candidates = ["universal-darwin", "x86_64-darwin", "arm64-darwin"]
    else:
        if machine in ("aarch64", "arm64"):
            candidates = ["aarch64-linux", "x86_64-linux"]
        else:
            candidates = ["x86_64-linux", "aarch64-linux"]

    for name in candidates:
        candidate = bin_root / name
        if candidate.is_dir():
            return candidate

    for entry in sorted(bin_root.iterdir()):
        if entry.is_dir():
            return entry
    return None


def main_env_file() -> Path:
    """The settings file that the app itself writes to."""
    custom = os.environ.get("LATEXEDITOR_ENV_FILE")
    return Path(custom) if custom else _default_app_root() / ".env"


def _default_env_files() -> tuple[str, ...]:
    return (str(main_env_file()), ".env")


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=_default_env_files(), extra="ignore")

    projects_root: Path = Field(default_factory=_default_projects_root)
    prompts_root: Path = Field(default_factory=_default_prompts_root)
    static_root: Path = Field(default_factory=_default_static_root)
    tex_bin_dir: Path | None = Field(default_factory=_detect_bundled_tex_bin)
    openai_api_key: str = ""
    gemini_api_key: str = ""
    openrouter_api_key: str = ""
    ai_auth_mode: str = "auto"  # auto (prefer subscription CLI, fallback to API) | subscription | api
    codex_cli_bin: str = "codex"
    gemini_cli_bin: str = "gemini"
    ai_cli_timeout_seconds: int = 120
    autocompile_debounce_ms: int = 600
    compile_timeout_seconds: int = 90
    compile_max_log_lines: int = 4000
    host: str = "127.0.0.1"
    port: int = 8000


@lru_cache
def get_settings() -> Settings:
    return Settings()
