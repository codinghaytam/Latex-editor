"""Cross-platform launcher for standalone / offline LatexEditor installs."""

from __future__ import annotations

import argparse
import os
from pathlib import Path
import socket
import sys
import threading
import time
import webbrowser


def _open_browser_when_ready(host: str, port: int, timeout_s: float = 15.0) -> None:
    browse_host = "127.0.0.1" if host in ("0.0.0.0", "::", "") else host
    url = f"http://{browse_host}:{port}"
    deadline = time.monotonic() + timeout_s
    while time.monotonic() < deadline:
        try:
            with socket.create_connection((browse_host, port), timeout=0.5):
                webbrowser.open(url)
                return
        except OSError:
            time.sleep(0.2)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="latexeditor",
        description="Run LatexEditor locally without Docker.",
    )
    parser.add_argument("--host", default=None, help="Bind host (default: 127.0.0.1)")
    parser.add_argument("--port", type=int, default=None, help="Bind port (default: 8000)")
    parser.add_argument(
        "--projects-dir",
        default=None,
        help="Override projects directory (default: PROJECTS_ROOT or bundle projects/)",
    )
    parser.add_argument(
        "--no-browser",
        action="store_true",
        help="Do not automatically open the web browser on startup.",
    )
    parser.add_argument(
        "--check",
        action="store_true",
        help="Verify backend, frontend build, and TeX toolchain, then exit.",
    )
    args = parser.parse_args(argv)

    if args.projects_dir:
        os.environ["PROJECTS_ROOT"] = str(Path(args.projects_dir).expanduser().resolve())
    if args.host:
        os.environ["HOST"] = args.host
    if args.port:
        os.environ["PORT"] = str(args.port)

    from app.config import get_settings
    from app.services.compile import build_compile_env, resolve_latexmk

    get_settings.cache_clear()
    settings = get_settings()

    if args.check:
        env = build_compile_env()
        latexmk = resolve_latexmk(env)
        ui_ok = settings.static_root.is_dir() and (settings.static_root / "index.html").is_file()
        prompts_ok = settings.prompts_root.is_dir()
        print(f"Projects dir : {settings.projects_root}")
        print(f"Prompts dir  : {settings.prompts_root} ({'ok' if prompts_ok else 'missing'})")
        print(f"Frontend UI  : {settings.static_root} ({'ok' if ui_ok else 'missing'})")
        print(f"TeX bin dir  : {settings.tex_bin_dir or '(system PATH)'}")
        print(f"latexmk      : {latexmk or 'NOT FOUND'}")
        return 0 if (ui_ok and prompts_ok) else 1

    settings.projects_root.mkdir(parents=True, exist_ok=True)
    host = args.host or settings.host
    port = args.port or settings.port

    if not args.no_browser:
        threading.Thread(
            target=_open_browser_when_ready,
            args=(host, port),
            daemon=True,
        ).start()

    import uvicorn

    browse_host = "127.0.0.1" if host in ("0.0.0.0", "::", "") else host
    print(f"Starting LatexEditor at http://{browse_host}:{port}")
    uvicorn.run("app.main:app", host=host, port=port)
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
