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


def _desktop_status() -> str:
    try:
        import app.desktop  # noqa: F401
    except ImportError as exc:
        return f"not available ({exc})"
    return "ok"


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="latexeditor",
        description="Open LatexEditor in its own desktop window.",
    )
    parser.add_argument(
        "--host",
        default=None,
        help="Address to listen on with --browser or --no-browser (default: 127.0.0.1)",
    )
    parser.add_argument("--port", type=int, default=None, help="Port to use")
    parser.add_argument(
        "--projects-dir",
        default=None,
        help="Override projects directory (default: PROJECTS_ROOT or bundle projects/)",
    )
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument(
        "--browser",
        action="store_true",
        help="Use the web browser instead of the desktop window.",
    )
    mode.add_argument(
        "--no-browser",
        action="store_true",
        help="Only run the server, without a window or browser.",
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

    from app import packaged

    packaged.setup()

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
        print(f"Desktop window: {_desktop_status()}")
        return 0 if (ui_ok and prompts_ok) else 1

    settings.projects_root.mkdir(parents=True, exist_ok=True)

    if not args.browser and not args.no_browser:
        try:
            from app import desktop
        except ImportError as exc:
            print(
                f"The desktop window is not available ({exc}).\n"
                "Install it with: pip install -r backend/requirements-desktop.txt\n"
                "Or use the web browser: latexeditor --browser",
                file=sys.stderr,
            )
            return 1
        return desktop.run(settings, args.port)

    host = args.host or settings.host
    port = args.port or settings.port

    if args.browser:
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


def _run() -> int:
    try:
        return main(sys.argv[1:])
    except Exception as exc:
        if sys.platform != "win32" or sys.stderr is not None:
            raise
        # Started without a console, so a message box is the only way to tell the user.
        import ctypes

        text = f"LatexEditor could not start.\n\n{exc}"
        ctypes.windll.user32.MessageBoxW(None, text, "LatexEditor", 0x10)  # type: ignore[attr-defined]
        return 1


if __name__ == "__main__":
    raise SystemExit(_run())
