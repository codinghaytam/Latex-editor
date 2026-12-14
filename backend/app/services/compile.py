from __future__ import annotations

import asyncio
import json
import os
from pathlib import Path
import shutil
import sys
from typing import AsyncIterator, Callable, Awaitable

from fastapi import HTTPException

from app.config import get_settings
from app.models import CompileResult, Engine
from app.services.projects import load_settings, project_dir, resolve_under_project

LogCallback = Callable[[str], Awaitable[None]]

ENGINES: dict[Engine, str] = {
    "pdflatex": "pdflatex",
    "xelatex": "xelatex",
    "lualatex": "lualatex",
}


def build_compile_env() -> dict[str, str]:
    """Return an environment with any bundled TeX Live toolchain prepended to PATH."""
    env = os.environ.copy()
    tex_bin = get_settings().tex_bin_dir
    if tex_bin and tex_bin.is_dir():
        extra_paths: list[str] = [str(tex_bin)]
        # Portable TeX Live on Windows bundles Strawberry Perl under tlpkg/tlperl/bin.
        tex_root = tex_bin.parent.parent
        tlperl_bin = tex_root / "tlpkg" / "tlperl" / "bin"
        if sys.platform == "win32" and tlperl_bin.is_dir():
            extra_paths.append(str(tlperl_bin))
        existing_path = env.get("PATH", "")
        env["PATH"] = os.pathsep.join(extra_paths + ([existing_path] if existing_path else []))
        env.setdefault("TEXLIVE_INSTALL_PREFIX", str(tex_root))
    return env


def resolve_latexmk(env: dict[str, str] | None = None) -> str | None:
    search_path = (env or build_compile_env()).get("PATH")
    return shutil.which("latexmk", path=search_path)


async def compile_project(
    name: str,
    engine: Engine | None = None,
    on_log: LogCallback | None = None,
) -> CompileResult:
    base = project_dir(name)
    if not base.exists():
        raise HTTPException(status_code=404, detail="Project not found.")

    settings = load_settings(name)
    use_engine: Engine = engine or settings.engine
    if use_engine not in ENGINES:
        raise HTTPException(status_code=400, detail="Unsupported compiler.")

    main_rel = settings.main_file
    main_path = resolve_under_project(name, main_rel)
    if not main_path.exists() or not main_path.is_file():
        msg = f"Main file “{main_rel}” is missing. Set a main file in project settings."
        if on_log:
            await on_log(msg)
        return CompileResult(ok=False, message=msg, pdf_available=False, log=msg)

    # latexmk -pdf / -xelatex / -lualatex
    flag = {
        "pdflatex": "-pdf",
        "xelatex": "-xelatex",
        "lualatex": "-lualatex",
    }[use_engine]

    log_chunks: list[str] = []

    async def emit(line: str) -> None:
        log_chunks.append(line)
        if on_log:
            await on_log(line)

    compile_env = build_compile_env()
    latexmk_bin = resolve_latexmk(compile_env)
    if not latexmk_bin:
        msg = (
            "LaTeX tools (latexmk) are not available in this environment. "
            "Install the offline LatexEditor bundle (with TeX Live) or add TeX Live to PATH."
        )
        await emit(msg)
        return CompileResult(ok=False, message=msg, pdf_available=False, log="\n".join(log_chunks))

    cmd = [
        latexmk_bin,
        flag,
        "-interaction=nonstopmode",
        "-file-line-error",
        main_rel,
    ]

    await emit(f"$ latexmk {flag} -interaction=nonstopmode -file-line-error {main_rel}")
    await emit(f"Working directory: {base}")

    try:
        proc = await asyncio.create_subprocess_exec(
            *cmd,
            cwd=str(base),
            env=compile_env,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.STDOUT,
        )
    except FileNotFoundError:
        msg = (
            "LaTeX tools (latexmk) are not available in this environment. "
            "Install the offline LatexEditor bundle (with TeX Live) or add TeX Live to PATH."
        )
        await emit(msg)
        return CompileResult(ok=False, message=msg, pdf_available=False, log="\n".join(log_chunks))

    assert proc.stdout is not None
    while True:
        line_b = await proc.stdout.readline()
        if not line_b:
            break
        line = line_b.decode("utf-8", errors="replace").rstrip("\n")
        await emit(line)

    code = await proc.wait()
    pdf_name = Path(main_rel).with_suffix(".pdf").name
    pdf_path = base / Path(main_rel).with_suffix(".pdf")
    # If main is in subdir, pdf is next to it
    pdf_available = pdf_path.is_file()

    if code == 0 and pdf_available:
        msg = "Compile finished successfully."
        await emit(msg)
        return CompileResult(ok=True, message=msg, pdf_available=True, log="\n".join(log_chunks))

    if code == 0 and not pdf_available:
        msg = "Compile finished, but no PDF was produced. Check the log for details."
        await emit(msg)
        return CompileResult(ok=False, message=msg, pdf_available=False, log="\n".join(log_chunks))

    msg = "Compile failed. See the log for errors."
    await emit(msg)
    return CompileResult(
        ok=False,
        message=msg,
        pdf_available=pdf_available,
        log="\n".join(log_chunks),
    )


async def stream_compile_events(name: str, engine: Engine | None = None) -> AsyncIterator[str]:
    """Yield SSE-formatted events: log lines and final result."""
    queue: asyncio.Queue[str | None] = asyncio.Queue()

    async def on_log(line: str) -> None:
        await queue.put(json.dumps({"type": "log", "line": line}))

    async def runner() -> None:
        try:
            result = await compile_project(name, engine=engine, on_log=on_log)
            await queue.put(
                json.dumps(
                    {
                        "type": "pdfReady" if result.ok and result.pdf_available else "done",
                        "ok": result.ok,
                        "message": result.message,
                        "pdf_available": result.pdf_available,
                    }
                )
            )
        except HTTPException as exc:
            await queue.put(
                json.dumps({"type": "error", "message": str(exc.detail), "ok": False})
            )
        except Exception:
            await queue.put(
                json.dumps(
                    {
                        "type": "error",
                        "message": "Something went wrong while compiling. Try again.",
                        "ok": False,
                    }
                )
            )
        finally:
            await queue.put(None)

    task = asyncio.create_task(runner())
    try:
        while True:
            item = await queue.get()
            if item is None:
                break
            yield f"data: {item}\n\n"
    finally:
        await task
