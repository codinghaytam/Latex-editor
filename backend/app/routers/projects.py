from fastapi import APIRouter, HTTPException, Request

from app.models import (
    CreateFile,
    CreateProject,
    FileContent,
    FileWrite,
    ImageStored,
    ProjectInfo,
    ProjectSettings,
)
from app.services import projects as project_service

router = APIRouter(prefix="/api/projects", tags=["projects"])


@router.get("")
def list_projects() -> list[ProjectInfo]:
    names = project_service.list_projects()
    return [
        ProjectInfo(name=n, settings=project_service.load_settings(n)) for n in names
    ]


@router.post("")
def create_project(body: CreateProject) -> ProjectInfo:
    project_service.create_project(body.name, body.main_file)
    return ProjectInfo(name=body.name, settings=project_service.load_settings(body.name))


@router.delete("/{name}")
def delete_project(name: str) -> dict[str, str]:
    project_service.delete_project(name)
    return {"status": "deleted"}


@router.get("/{name}")
def get_project(name: str) -> ProjectInfo:
    return ProjectInfo(name=name, settings=project_service.load_settings(name))


@router.get("/{name}/settings")
def get_settings(name: str) -> ProjectSettings:
    return project_service.load_settings(name)


@router.put("/{name}/settings")
def put_settings(name: str, body: ProjectSettings) -> ProjectSettings:
    return project_service.save_settings(name, body)


@router.get("/{name}/tree")
def get_tree(name: str):
    return project_service.build_tree(name)


@router.get("/{name}/files/{file_path:path}")
def get_file(name: str, file_path: str) -> FileContent:
    content = project_service.read_file(name, file_path)
    return FileContent(path=file_path, content=content)


@router.put("/{name}/files/{file_path:path}")
def put_file(name: str, file_path: str, body: FileWrite) -> dict[str, str]:
    project_service.write_file(name, file_path, body.content)
    return {"status": "saved"}


@router.post("/{name}/files")
def create_file(name: str, body: CreateFile) -> dict[str, str]:
    project_service.create_path(name, body.path, body.content, body.is_directory)
    return {"status": "created"}


@router.put("/{name}/images/{file_path:path}")
async def put_image(name: str, file_path: str, request: Request) -> ImageStored:
    """Store the raw request body as an image; an existing name gets a number added."""
    data = bytearray()
    async for chunk in request.stream():
        data.extend(chunk)
        if len(data) > project_service.MAX_IMAGE_BYTES:
            raise HTTPException(status_code=413, detail="That image is larger than 50 MB.")
    return ImageStored(path=project_service.store_image(name, file_path, bytes(data)))


@router.delete("/{name}/files/{file_path:path}")
def delete_file(name: str, file_path: str) -> dict[str, str]:
    project_service.delete_path(name, file_path)
    return {"status": "deleted"}
