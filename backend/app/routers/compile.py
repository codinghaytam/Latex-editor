from fastapi import APIRouter, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, StreamingResponse
from starlette.responses import JSONResponse

from app.models import CompileRequest, CompileResult
from app.services import compile as compile_service
from app.services.projects import load_settings, resolve_under_project

router = APIRouter(prefix="/api/projects", tags=["compile"])


@router.post("/{name}/compile", response_model=CompileResult)
async def compile_now(name: str, body: CompileRequest | None = None) -> CompileResult:
    engine = body.engine if body else None
    return await compile_service.compile_project(name, engine=engine)


@router.get("/{name}/compile/stream")
async def compile_stream(name: str, engine: str | None = None):
    eng = engine if engine in ("pdflatex", "xelatex", "lualatex") else None

    async def event_gen():
        async for chunk in compile_service.stream_compile_events(name, engine=eng):  # type: ignore[arg-type]
            yield chunk

    return StreamingResponse(event_gen(), media_type="text/event-stream")


@router.websocket("/{name}/compile/ws")
async def compile_ws(websocket: WebSocket, name: str) -> None:
    await websocket.accept()
    try:
        raw = await websocket.receive_json()
        engine = raw.get("engine")
        if engine not in ("pdflatex", "xelatex", "lualatex"):
            engine = None

        async def on_log(line: str) -> None:
            await websocket.send_json({"type": "log", "line": line})

        result = await compile_service.compile_project(name, engine=engine, on_log=on_log)
        await websocket.send_json(
            {
                "type": "pdfReady" if result.ok and result.pdf_available else "done",
                "ok": result.ok,
                "message": result.message,
                "pdf_available": result.pdf_available,
            }
        )
    except WebSocketDisconnect:
        return
    except Exception:
        try:
            await websocket.send_json(
                {
                    "type": "error",
                    "ok": False,
                    "message": "Something went wrong while compiling. Try again.",
                }
            )
        except Exception:
            pass
    finally:
        try:
            await websocket.close()
        except Exception:
            pass


@router.get("/{name}/pdf")
async def get_pdf(name: str):
    settings = load_settings(name)
    main = settings.main_file
    pdf_rel = str(__import__("pathlib").Path(main).with_suffix(".pdf"))
    try:
        pdf_path = resolve_under_project(name, pdf_rel)
    except Exception:
        return JSONResponse(
            status_code=404,
            content={"detail": "PDF not found. Compile the project first."},
        )
    if not pdf_path.is_file():
        return JSONResponse(
            status_code=404,
            content={"detail": "PDF not found. Compile the project first."},
        )
    return FileResponse(
        path=str(pdf_path),
        media_type="application/pdf",
        filename=pdf_path.name,
    )
