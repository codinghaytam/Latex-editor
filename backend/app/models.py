from pydantic import BaseModel, Field
from typing import Literal

Engine = Literal["pdflatex", "xelatex", "lualatex"]
SpellLang = Literal["en", "fr"]


class ProjectSettings(BaseModel):
    main_file: str = "main.tex"
    engine: Engine = "pdflatex"
    spell_lang: SpellLang = "en"
    autocompile: bool = True


class ProjectInfo(BaseModel):
    name: str
    settings: ProjectSettings


class FileNode(BaseModel):
    name: str
    path: str
    type: Literal["file", "directory"]
    children: list["FileNode"] = Field(default_factory=list)


class FileContent(BaseModel):
    path: str
    content: str


class FileWrite(BaseModel):
    content: str


class CreateProject(BaseModel):
    name: str
    main_file: str = "main.tex"


class CreateFile(BaseModel):
    path: str
    content: str = ""
    is_directory: bool = False


class CompileRequest(BaseModel):
    engine: Engine | None = None


class CompileResult(BaseModel):
    ok: bool
    message: str
    pdf_available: bool = False
    log: str = ""


class ModelOption(BaseModel):
    id: str
    name: str


class AiChatRequest(BaseModel):
    provider: Literal["chatgpt", "gemini", "openrouter"]
    prompt_id: str
    message: str
    context: str | None = None
    model_id: str | None = None


class AiChatResponse(BaseModel):
    provider: str
    prompt_id: str
    reply: str


class PromptInfo(BaseModel):
    id: str
    name: str
    description: str
    provider: str


class ProviderStatus(BaseModel):
    provider: str
    configured: bool
    message: str
    auth_mode: Literal["subscription", "api", "none"] = "none"
