import asyncio
import contextlib
from pathlib import Path

from fastapi import APIRouter, HTTPException, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, StreamingResponse
from starlette.responses import JSONResponse

from app.models import CompileRequest, CompileResult
from app.services import compile as compile_service
from app.services.projects import load_settings

router = APIRouter(prefix="/api/projects", tags=["compile"])

VALID_ENGINES = ("pdflatex", "xelatex", "lualatex")
GENERIC_ERROR = "Something went wrong while compiling. Try again."
NO_CACHE_HEADERS = {"Cache-Control": "no-store, no-cache, must-revalidate", "Pragma": "no-cache"}


@router.post("/{name}/compile", response_model=CompileResult)
async def compile_now(name: str, body: CompileRequest | None = None) -> CompileResult:
    engine = body.engine if body else None
    return await compile_service.compile_project(
        name, engine=engine, force=body.force if body else True
    )


@router.post("/{name}/compile/cancel")
async def compile_cancel(name: str) -> dict[str, str]:
    cancelled = await compile_service.cancel_compile(name)
    return {"status": "cancelled" if cancelled else "idle"}


@router.get("/{name}/compile/stream")
async def compile_stream(name: str, engine: str | None = None, force: bool = True):
    eng = engine if engine in VALID_ENGINES else None

    async def event_gen():
        async for chunk in compile_service.stream_compile_events(name, engine=eng, force=force):  # type: ignore[arg-type]
            yield chunk

    return StreamingResponse(event_gen(), media_type="text/event-stream")


async def _watch_client(websocket: WebSocket) -> str:
    """Wait until the client disconnects ("disconnect") or asks to cancel ("cancel")."""
    while True:
        try:
            msg = await websocket.receive_json()
        except WebSocketDisconnect:
            return "disconnect"
        except (ValueError, KeyError, TypeError):
            continue  # ignore malformed frames
        except Exception:
            return "disconnect"
        if isinstance(msg, dict) and msg.get("type") == "cancel":
            return "cancel"


@router.websocket("/{name}/compile/ws")
async def compile_ws(websocket: WebSocket, name: str) -> None:
    await websocket.accept()
    try:
        raw = await websocket.receive_json()
    except WebSocketDisconnect:
        return
    except Exception:
        raw = {}
    if not isinstance(raw, dict):
        raw = {}
    engine = raw.get("engine")
    if engine not in VALID_ENGINES:
        engine = None
    force = raw.get("force", True)
    force = True if force is None else bool(force)

    async def on_log(line: str) -> None:
        await websocket.send_json({"type": "log", "line": line})

    compile_task = asyncio.create_task(
        compile_service.compile_project(name, engine=engine, on_log=on_log, force=force)
    )
    watch_task = asyncio.create_task(_watch_client(websocket))
    payload: dict[str, object] | None = None
    try:
        done, _ = await asyncio.wait({compile_task, watch_task}, return_when=asyncio.FIRST_COMPLETED)
        if compile_task not in done:
            if watch_task.result() == "disconnect":
                # Client is gone: stop latexmk right away and clean up.
                compile_task.cancel()
                with contextlib.suppress(asyncio.CancelledError, Exception):
                    await compile_task
                return
            await compile_service.cancel_compile(name)
        try:
            result = await compile_task
            payload = compile_service.result_event(result)
        except HTTPException as exc:
            payload = compile_service.error_event(str(exc.detail))
        except asyncio.CancelledError:
            raise
        except Exception:
            payload = compile_service.error_event(GENERIC_ERROR)
        with contextlib.suppress(Exception):
            await websocket.send_json(payload)
    finally:
        if not compile_task.done():
            compile_task.cancel()
            with contextlib.suppress(asyncio.CancelledError, Exception):
                await compile_task
        if not watch_task.done():
            watch_task.cancel()
            with contextlib.suppress(asyncio.CancelledError, Exception):
                await watch_task
        with contextlib.suppress(Exception):
            await websocket.close()


@router.get("/{name}/pdf")
async def get_pdf(name: str):
    settings = load_settings(name)
    pdf_path = compile_service.resolve_pdf_path(name)
    if pdf_path is None or not pdf_path.is_file():
        return JSONResponse(
            status_code=404,
            content={"detail": "PDF not found. Compile the project first."},
            headers=NO_CACHE_HEADERS,
        )
    return FileResponse(
        path=str(pdf_path),
        media_type="application/pdf",
        filename=f"{Path(settings.main_file).stem}.pdf",
        content_disposition_type="inline",
        headers=NO_CACHE_HEADERS,
    )
