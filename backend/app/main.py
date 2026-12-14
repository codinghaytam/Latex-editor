from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from app.config import get_settings
from app.routers import ai, compile, projects
from app.services.compile import resolve_latexmk

app = FastAPI(title="LatexEditor", version="0.1.0")

app.add_middleware(
    CORSMiddleware,
    allow_origin_regex=r"^https?://(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$",
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(projects.router)
app.include_router(compile.router)
app.include_router(ai.router)


@app.get("/api/health")
def health() -> dict[str, object]:
    latexmk = resolve_latexmk()
    return {
        "status": "ok",
        "tex_available": latexmk is not None,
        "autocompile_debounce_ms": get_settings().autocompile_debounce_ms,
    }


@app.exception_handler(Exception)
async def unhandled(_request: Request, exc: Exception):
    # Prefer FastAPI HTTPException handling; this is a last resort.
    from fastapi import HTTPException

    if isinstance(exc, HTTPException):
        return JSONResponse(status_code=exc.status_code, content={"detail": exc.detail})
    return JSONResponse(
        status_code=500,
        content={"detail": "Something went wrong. Please try again."},
    )


settings = get_settings()
static_root = settings.static_root
if static_root.is_dir() and (static_root / "index.html").exists():
    assets = static_root / "assets"
    if assets.is_dir():
        app.mount("/assets", StaticFiles(directory=str(assets)), name="assets")

    @app.get("/{full_path:path}")
    async def spa(full_path: str):
        # Do not shadow API
        if full_path.startswith("api/"):
            return JSONResponse(status_code=404, content={"detail": "Not found"})
        root = static_root.resolve()
        candidate = (static_root / full_path).resolve()
        if full_path and candidate.is_relative_to(root) and candidate.is_file():
            return FileResponse(candidate)
        return FileResponse(static_root / "index.html")
