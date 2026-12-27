from __future__ import annotations

import asyncio
import contextlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import time
from typing import AsyncIterator, Awaitable, Callable
import weakref

from fastapi import HTTPException

from app.config import NO_CONSOLE, get_settings
from app.models import CompileDiagnostic, CompileResult, Engine
from app.services.projects import load_settings, project_dir, resolve_under_project

LogCallback = Callable[[str], Awaitable[None]]

ENGINES: dict[Engine, str] = {
    "pdflatex": "pdflatex",
    "xelatex": "xelatex",
    "lualatex": "lualatex",
}

ENGINE_FLAGS: dict[Engine, str] = {
    "pdflatex": "-pdf",
    "xelatex": "-xelatex",
    "lualatex": "-lualatex",
}

BUILD_DIR_NAME = ".latexeditor-build"
LATEST_PDF_NAME = "latest.pdf"
KILL_GRACE_SECONDS = 2.0

LATEXMK_MISSING_MSG = (
    "LaTeX tools (latexmk) are not available in this environment. "
    "Install the offline LatexEditor bundle (with TeX Live) or add TeX Live to PATH."
)


# ---------------------------------------------------------------------------
# Environment / toolchain
# ---------------------------------------------------------------------------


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
        # The AppImage brings its own Perl, which latexmk is written in.
        perl_bin = tex_root.parent / "runtime" / "perl" / "bin"
        if perl_bin.is_dir():
            extra_paths.append(str(perl_bin))
        existing_path = env.get("PATH", "")
        env["PATH"] = os.pathsep.join(extra_paths + ([existing_path] if existing_path else []))
        env.setdefault("TEXLIVE_INSTALL_PREFIX", str(tex_root))
    # Keep TeX from hard-wrapping log lines at 79 chars so diagnostics stay intact.
    env.setdefault("max_print_line", "1000")
    return env


def resolve_latexmk(env: dict[str, str] | None = None) -> str | None:
    search_path = (env or build_compile_env()).get("PATH")
    return shutil.which("latexmk", path=search_path)


# ---------------------------------------------------------------------------
# Build output paths
# ---------------------------------------------------------------------------


def build_root(name: str) -> Path:
    return project_dir(name) / BUILD_DIR_NAME


def resolve_pdf_path(name: str) -> Path | None:
    """Return the newest good PDF for a project, or None if nothing was built yet."""
    base = project_dir(name)
    if not base.exists():
        return None
    settings = load_settings(name)
    stem = Path(settings.main_file).stem
    candidates: list[Path] = [
        base / BUILD_DIR_NAME / LATEST_PDF_NAME,
        base / BUILD_DIR_NAME / settings.engine / f"{stem}.pdf",
    ]
    try:
        candidates.append(
            resolve_under_project(name, str(Path(settings.main_file).with_suffix(".pdf")))
        )
    except HTTPException:
        pass
    for candidate in candidates:
        if candidate.is_file():
            return candidate
    return None


def _ensure_build_root(base: Path) -> Path:
    root = base / BUILD_DIR_NAME
    root.mkdir(parents=True, exist_ok=True)
    ignore = root / ".gitignore"
    if not ignore.exists():
        with contextlib.suppress(OSError):
            ignore.write_text("*\n", encoding="utf-8")
    return root


def _publish_pdf(built_pdf: Path, latest_pdf: Path) -> None:
    """Atomically replace latest.pdf with a copy of the freshly built PDF."""
    fd, tmp_name = tempfile.mkstemp(prefix=".latest-", suffix=".pdf.tmp", dir=str(latest_pdf.parent))
    os.close(fd)
    tmp = Path(tmp_name)
    try:
        shutil.copyfile(built_pdf, tmp)
        last_error: OSError | None = None
        for _ in range(10):
            try:
                os.replace(tmp, latest_pdf)
                return
            except PermissionError as exc:  # Windows: target briefly open by a reader.
                last_error = exc
                time.sleep(0.05)
        if last_error:
            raise last_error
    finally:
        if tmp.exists():
            with contextlib.suppress(OSError):
                tmp.unlink()


# ---------------------------------------------------------------------------
# Diagnostics
# ---------------------------------------------------------------------------

_FILE_LINE_ERROR_RE = re.compile(r"^(?P<file>[^\s:][^:]*?\.[A-Za-z0-9]+):(?P<line>\d+):\s*(?P<msg>.+)$")
_TEX_ERROR_RE = re.compile(r"^! (?P<msg>.+)$")
_CONTEXT_LINE_RE = re.compile(r"^l\.(?P<line>\d+)\s?(?P<ctx>.*)$")
_WARNING_RE = re.compile(
    r"^(?:LaTeX|pdfTeX|Package (?P<pkg>\S+)|Class (?P<cls>\S+))(?P<font> Font)? Warning: (?P<msg>.*)$"
)
_INPUT_LINE_RE = re.compile(r"\s*on input line (?P<line>\d+)\.?")
_BOX_RE = re.compile(
    r"^(?P<msg>(?:Overfull|Underfull) \\[hv]box .*?)\s*(?:in paragraph |in alignment |detected )?at lines? "
    r"(?P<line>\d+)(?:--(?P<end>\d+))?"
)
_NOISE_ERRORS = {"Emergency stop.", "==> Fatal error occurred, no output PDF file produced!"}


def _normalize_file(file: str, main_rel: str) -> str:
    file = file.strip().replace("\\", "/")
    while file.startswith("./"):
        file = file[2:]
    return file or main_rel


def _looks_like_file(file: str) -> bool:
    if "://" in file or file.lower().startswith(("http", "latexmk", "rule", "run number")):
        return False
    return True


def parse_compile_diagnostics(log_lines: list[str], main_rel: str) -> list[CompileDiagnostic]:
    """Extract structured errors and warnings from TeX / latexmk output."""
    main_rel = _normalize_file(main_rel, main_rel)
    found: list[CompileDiagnostic] = []
    lines = [ln.rstrip("\r\n") for ln in log_lines]
    n = len(lines)

    def context_after(start: int) -> tuple[int | None, str]:
        for j in range(start, min(start + 12, n)):
            m = _CONTEXT_LINE_RE.match(lines[j])
            if m:
                return int(m.group("line")), m.group("ctx").strip()
            if j > start and (_TEX_ERROR_RE.match(lines[j]) or _FILE_LINE_ERROR_RE.match(lines[j])):
                break
        return None, ""

    def with_ctx(msg: str, ctx: str) -> str:
        msg = msg.strip()
        if ctx and ctx not in msg:
            return f"{msg} (near: {ctx})"
        return msg

    i = 0
    while i < n:
        line = lines[i]

        m = _FILE_LINE_ERROR_RE.match(line)
        if m and _looks_like_file(m.group("file")):
            _, ctx = context_after(i + 1)
            found.append(
                CompileDiagnostic(
                    file=_normalize_file(m.group("file"), main_rel),
                    line=int(m.group("line")),
                    severity="error",
                    message=with_ctx(m.group("msg"), ctx),
                )
            )
            i += 1
            continue

        m = _TEX_ERROR_RE.match(line)
        if m:
            lineno, ctx = context_after(i + 1)
            if lineno is not None:
                found.append(
                    CompileDiagnostic(
                        file=main_rel,
                        line=lineno,
                        severity="error",
                        message=with_ctx(m.group("msg"), ctx),
                    )
                )
            i += 1
            continue

        m = _WARNING_RE.match(line)
        if m:
            parts = [m.group("msg").strip()]
            label = m.group("pkg") or m.group("cls")
            prefix = label or ("Font" if m.group("font") else None)
            j = i + 1
            while j < n and j <= i + 6 and lines[j].strip():
                nxt = lines[j]
                if prefix and nxt.startswith(f"({prefix})"):
                    parts.append(nxt[len(prefix) + 2 :].strip())
                elif not prefix and nxt.startswith(" ") and not _WARNING_RE.match(nxt.strip()):
                    parts.append(nxt.strip())
                else:
                    break
                j += 1
            text = " ".join(p for p in parts if p)
            lm = _INPUT_LINE_RE.search(text)
            if lm:
                message = _INPUT_LINE_RE.sub("", text).strip()
                if label:
                    message = f"{label}: {message}"
                found.append(
                    CompileDiagnostic(
                        file=main_rel,
                        line=int(lm.group("line")),
                        severity="warning",
                        message=message,
                    )
                )
            i = j
            continue

        m = _BOX_RE.match(line)
        if m:
            found.append(
                CompileDiagnostic(
                    file=main_rel,
                    line=int(m.group("line")),
                    severity="warning",
                    message=m.group("msg").strip(),
                )
            )
        i += 1

    # Drop generic "Emergency stop" noise when a more specific error exists.
    if any(d.severity == "error" and d.message.split(" (near:")[0] not in _NOISE_ERRORS for d in found):
        found = [d for d in found if d.message.split(" (near:")[0] not in _NOISE_ERRORS]

    seen: set[tuple[str, int, str, str]] = set()
    unique: list[CompileDiagnostic] = []
    for d in found:
        key = (d.file, d.line, d.severity, d.message)
        if key in seen:
            continue
        seen.add(key)
        unique.append(d)
    return unique


# ---------------------------------------------------------------------------
# Concurrency: per-project lock, supersede, cancel
# ---------------------------------------------------------------------------


class _CompileState:
    def __init__(self) -> None:
        self.cancel_event = asyncio.Event()
        self.proc: asyncio.subprocess.Process | None = None
        self.reason: str | None = None  # "cancelled" | "superseded"


class _ProjectRuntime:
    def __init__(self) -> None:
        self.lock = asyncio.Lock()
        self.states: list[_CompileState] = []


# asyncio primitives are bound to one event loop; keep a registry per loop.
_runtimes: "weakref.WeakKeyDictionary[asyncio.AbstractEventLoop, dict[str, _ProjectRuntime]]" = (
    weakref.WeakKeyDictionary()
)


def _runtime(name: str) -> _ProjectRuntime:
    loop = asyncio.get_running_loop()
    per_loop = _runtimes.setdefault(loop, {})
    rt = per_loop.get(name)
    if rt is None:
        rt = per_loop[name] = _ProjectRuntime()
    return rt


def _signal_process_tree(proc: asyncio.subprocess.Process, hard: bool) -> None:
    if proc.returncode is not None:
        return
    try:
        if sys.platform == "win32":
            if hard:
                subprocess.run(
                    ["taskkill", "/T", "/F", "/PID", str(proc.pid)],
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                    creationflags=NO_CONSOLE,
                    check=False,
                )
            else:
                proc.terminate()
        else:
            os.killpg(proc.pid, signal.SIGKILL if hard else signal.SIGTERM)
    except (ProcessLookupError, PermissionError, OSError):
        with contextlib.suppress(ProcessLookupError, OSError):
            proc.kill() if hard else proc.terminate()


async def _kill_process_tree(proc: asyncio.subprocess.Process) -> None:
    """Terminate the whole latexmk process group, escalating to SIGKILL after a grace period."""
    if proc.returncode is None:
        _signal_process_tree(proc, hard=False)
        try:
            await asyncio.wait_for(proc.wait(), KILL_GRACE_SECONDS)
        except asyncio.TimeoutError:
            pass
    # Children (pdflatex, biber, ...) may outlive latexmk itself; always sweep the group.
    if sys.platform != "win32":
        with contextlib.suppress(ProcessLookupError, PermissionError, OSError):
            os.killpg(proc.pid, signal.SIGKILL)
    elif proc.returncode is None:
        _signal_process_tree(proc, hard=True)
    if proc.returncode is None:
        with contextlib.suppress(ProcessLookupError, OSError):
            proc.kill()
        with contextlib.suppress(asyncio.TimeoutError):
            await asyncio.wait_for(proc.wait(), KILL_GRACE_SECONDS)


def _request_cancel(state: _CompileState, reason: str) -> None:
    if state.reason is None:
        state.reason = reason
    state.cancel_event.set()
    if state.proc is not None:
        _signal_process_tree(state.proc, hard=False)


async def cancel_compile(name: str) -> bool:
    """Cancel every running or queued compile for a project. Returns True if any existed."""
    project_dir(name)  # validates the name
    loop = asyncio.get_running_loop()
    rt = _runtimes.get(loop, {}).get(name)
    if rt is None or not rt.states:
        return False
    for state in list(rt.states):
        _request_cancel(state, "cancelled")
    return True


def is_compiling(name: str) -> bool:
    loop = asyncio.get_running_loop()
    rt = _runtimes.get(loop, {}).get(name)
    return bool(rt and rt.states)


# ---------------------------------------------------------------------------
# Compile
# ---------------------------------------------------------------------------


async def compile_project(
    name: str,
    engine: Engine | None = None,
    on_log: LogCallback | None = None,
    force: bool = True,
) -> CompileResult:
    base = project_dir(name)
    if not base.exists():
        raise HTTPException(status_code=404, detail="Project not found.")

    settings = load_settings(name)
    use_engine: Engine = engine or settings.engine
    if use_engine not in ENGINES:
        raise HTTPException(status_code=400, detail="Unsupported compiler.")

    rt = _runtime(name)
    state = _CompileState()
    # A newer compile supersedes anything still running or queued for this project.
    for other in list(rt.states):
        _request_cancel(other, "superseded")
    rt.states.append(state)
    try:
        async with rt.lock:
            if state.cancel_event.is_set():
                return _cancelled_result(name, state, [])
            return await _run_compile(name, base, settings.main_file, use_engine, on_log, force, state)
    finally:
        with contextlib.suppress(ValueError):
            rt.states.remove(state)


def _safe_pdf_available(name: str) -> bool:
    try:
        return resolve_pdf_path(name) is not None
    except HTTPException:
        return False


def _cancelled_result(name: str, state: _CompileState, log: list[str]) -> CompileResult:
    msg = (
        "Compile superseded by a newer compile."
        if state.reason == "superseded"
        else "Compile cancelled."
    )
    return CompileResult(
        ok=False,
        message=msg,
        pdf_available=_safe_pdf_available(name),
        pdf_updated=False,
        cancelled=True,
        log="\n".join(log + [msg]),
    )


async def _run_compile(
    name: str,
    base: Path,
    main_rel: str,
    use_engine: Engine,
    on_log: LogCallback | None,
    force: bool,
    state: _CompileState,
) -> CompileResult:
    app_settings = get_settings()
    max_lines = max(1, int(app_settings.compile_max_log_lines))
    timeout = max(1, int(app_settings.compile_timeout_seconds))

    log_lines: list[str] = []
    truncated = False
    callback = on_log

    async def emit(line: str, always: bool = False) -> None:
        nonlocal truncated, callback
        if not always:
            if truncated:
                return
            if len(log_lines) >= max_lines:
                truncated = True
                line = f"[log truncated after {max_lines} lines]"
        log_lines.append(line)
        if callback is not None:
            try:
                await callback(line)
            except asyncio.CancelledError:
                raise
            except Exception:
                callback = None  # client went away; keep compiling quietly

    main_rel_posix = PurePosixPath(main_rel.replace("\\", "/")).as_posix().lstrip("/")
    try:
        main_path = resolve_under_project(name, main_rel_posix)
    except HTTPException:
        main_path = None
    if main_path is None or not main_path.is_file():
        msg = f"Main file “{main_rel}” is missing. Set a main file in project settings."
        await emit(msg, always=True)
        return CompileResult(
            ok=False,
            message=msg,
            pdf_available=_safe_pdf_available(name),
            log="\n".join(log_lines),
        )

    compile_env = build_compile_env()
    latexmk_bin = resolve_latexmk(compile_env)
    if not latexmk_bin:
        await emit(LATEXMK_MISSING_MSG, always=True)
        return CompileResult(
            ok=False,
            message=LATEXMK_MISSING_MSG,
            pdf_available=_safe_pdf_available(name),
            log="\n".join(log_lines),
        )

    build_root_dir = _ensure_build_root(base)
    build_dir = build_root_dir / use_engine
    build_dir.mkdir(parents=True, exist_ok=True)
    rel_build_dir = PurePosixPath(BUILD_DIR_NAME, use_engine).as_posix()
    stem = Path(main_rel_posix).stem
    built_pdf = build_dir / f"{stem}.pdf"
    latest_pdf = build_root_dir / LATEST_PDF_NAME
    flag = ENGINE_FLAGS[use_engine]

    cmd = [
        latexmk_bin,
        "-norc",
        flag,
        "-no-shell-escape",
        "-interaction=nonstopmode",
        "-file-line-error",
        f"-outdir={rel_build_dir}",
        *(["-g"] if force else []),
        main_rel_posix,
    ]
    await emit("$ latexmk " + " ".join(cmd[1:]))
    await emit(f"Working directory: {base}")

    popen_kwargs: dict[str, object] = {}
    if sys.platform == "win32":
        popen_kwargs["creationflags"] = subprocess.CREATE_NEW_PROCESS_GROUP | NO_CONSOLE  # type: ignore[attr-defined]
    else:
        popen_kwargs["start_new_session"] = True

    if state.cancel_event.is_set():
        return _cancelled_result(name, state, log_lines)

    with contextlib.suppress(OSError):
        (build_dir / f"{stem}.log").unlink()

    try:
        proc = await asyncio.create_subprocess_exec(
            *cmd,
            cwd=str(base),
            env=compile_env,
            stdin=asyncio.subprocess.DEVNULL,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.STDOUT,
            **popen_kwargs,  # type: ignore[arg-type]
        )
    except (FileNotFoundError, PermissionError):
        await emit(LATEXMK_MISSING_MSG, always=True)
        return CompileResult(
            ok=False,
            message=LATEXMK_MISSING_MSG,
            pdf_available=_safe_pdf_available(name),
            log="\n".join(log_lines),
        )
    state.proc = proc

    async def pump() -> None:
        assert proc.stdout is not None
        while True:
            line_b = await proc.stdout.readline()
            if not line_b:
                break
            await emit(line_b.decode("utf-8", errors="replace").rstrip("\r\n"))

    pump_task = asyncio.create_task(pump())
    cancel_task = asyncio.create_task(state.cancel_event.wait())
    outcome = "done"
    code: int | None = None
    try:
        done, _ = await asyncio.wait(
            {pump_task, cancel_task}, timeout=timeout, return_when=asyncio.FIRST_COMPLETED
        )
        if state.cancel_event.is_set() or cancel_task in done:
            outcome = "cancelled"
        elif pump_task in done:
            pump_task.result()
            code = await proc.wait()
        else:
            outcome = "timeout"
    finally:
        cancel_task.cancel()
        if proc.returncode is None or outcome != "done":
            await _kill_process_tree(proc)
        if not pump_task.done():
            try:
                await asyncio.wait_for(pump_task, KILL_GRACE_SECONDS)
            except (asyncio.TimeoutError, Exception):
                pump_task.cancel()
                with contextlib.suppress(asyncio.CancelledError, Exception):
                    await pump_task
        state.proc = None

    if outcome == "cancelled":
        result = _cancelled_result(name, state, log_lines)
        if callback is not None:
            with contextlib.suppress(Exception):
                await callback(result.message)
        return result

    diagnostics = _collect_diagnostics(build_dir / f"{stem}.log", log_lines, main_rel_posix)

    if outcome == "timeout":
        msg = f"Compile timed out after {timeout} seconds and was stopped."
        await emit(msg, always=True)
        return CompileResult(
            ok=False,
            message=msg,
            pdf_available=_safe_pdf_available(name),
            pdf_updated=False,
            log="\n".join(log_lines),
            diagnostics=diagnostics,
        )

    if code == 0 and built_pdf.is_file():
        _publish_pdf(built_pdf, latest_pdf)
        msg = "Compile finished successfully."
        await emit(msg, always=True)
        return CompileResult(
            ok=True,
            message=msg,
            pdf_available=True,
            pdf_updated=True,
            log="\n".join(log_lines),
            diagnostics=diagnostics,
        )

    if code == 0:
        msg = "Compile finished, but no PDF was produced. Check the log for details."
    else:
        msg = "Compile failed. See the log for errors."
    await emit(msg, always=True)
    return CompileResult(
        ok=False,
        message=msg,
        pdf_available=_safe_pdf_available(name),
        pdf_updated=False,
        log="\n".join(log_lines),
        diagnostics=diagnostics,
    )


def _collect_diagnostics(tex_log: Path, output_lines: list[str], main_rel: str) -> list[CompileDiagnostic]:
    diags: list[CompileDiagnostic] = []
    if tex_log.is_file():
        with contextlib.suppress(OSError):
            log_lines = tex_log.read_text(encoding="utf-8", errors="replace").splitlines()
            diags.extend(parse_compile_diagnostics(log_lines, main_rel))
    if not any(d.severity == "error" for d in diags):
        # The output covers every pass. Once there is a final log, warnings that only
        # appear in earlier passes (such as undefined citations) have been resolved.
        from_output = parse_compile_diagnostics(output_lines, main_rel)
        diags.extend(d for d in from_output if d.severity == "error" or not tex_log.is_file())
    seen: set[tuple[str, int, str, str]] = set()
    unique: list[CompileDiagnostic] = []
    for d in diags:
        key = (d.file, d.line, d.severity, d.message)
        if key not in seen:
            seen.add(key)
            unique.append(d)
    return unique


def result_event(result: CompileResult) -> dict[str, object]:
    """Final event payload shared by the WebSocket and SSE endpoints."""
    if result.cancelled:
        kind = "cancelled"
    elif result.ok and result.pdf_available:
        kind = "pdfReady"
    else:
        kind = "done"
    return {
        "type": kind,
        "ok": result.ok,
        "message": result.message,
        "pdf_available": result.pdf_available,
        "pdf_updated": result.pdf_updated,
        "cancelled": result.cancelled,
        "diagnostics": [d.model_dump() for d in result.diagnostics],
    }


def error_event(message: str) -> dict[str, object]:
    return {
        "type": "error",
        "ok": False,
        "message": message,
        "pdf_available": False,
        "pdf_updated": False,
        "cancelled": False,
        "diagnostics": [],
    }


async def stream_compile_events(
    name: str, engine: Engine | None = None, force: bool = True
) -> AsyncIterator[str]:
    """Yield SSE-formatted events: log lines and final result."""
    queue: asyncio.Queue[str | None] = asyncio.Queue()

    async def on_log(line: str) -> None:
        await queue.put(json.dumps({"type": "log", "line": line}))

    async def runner() -> None:
        try:
            result = await compile_project(name, engine=engine, on_log=on_log, force=force)
            await queue.put(json.dumps(result_event(result)))
        except HTTPException as exc:
            await queue.put(json.dumps(error_event(str(exc.detail))))
        except asyncio.CancelledError:
            raise
        except Exception:
            await queue.put(json.dumps(error_event("Something went wrong while compiling. Try again.")))
        finally:
            queue.put_nowait(None)

    task = asyncio.create_task(runner())
    try:
        while True:
            item = await queue.get()
            if item is None:
                break
            yield f"data: {item}\n\n"
    finally:
        if not task.done():
            task.cancel()
        with contextlib.suppress(asyncio.CancelledError, Exception):
            await task
