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


class ImageStored(BaseModel):
    path: str


class CreateProject(BaseModel):
    name: str
    main_file: str = "main.tex"


class CreateFile(BaseModel):
    path: str
    content: str = ""
    is_directory: bool = False


class CompileRequest(BaseModel):
    engine: Engine | None = None
    force: bool = True


class CompileDiagnostic(BaseModel):
    file: str
    line: int
    column: int | None = None
    severity: Literal["error", "warning"]
    message: str


class CompileResult(BaseModel):
    ok: bool
    message: str
    pdf_available: bool = False
    pdf_updated: bool = False
    cancelled: bool = False
    log: str = ""
    diagnostics: list[CompileDiagnostic] = Field(default_factory=list)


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
    cli_available: bool = False
    signed_in: bool = False
    has_api_key: bool = False


class AiAuthFlowStatus(BaseModel):
    provider: str
    state: Literal["idle", "pending", "authenticated", "error"] = "idle"
    url: str | None = None
    code: str | None = None
    message: str = ""
    provider_status: ProviderStatus


class AiConfigInfo(BaseModel):
    ai_auth_mode: Literal["auto", "subscription", "api"] = "auto"
    has_openai_api_key: bool = False
    has_gemini_api_key: bool = False
    has_openrouter_api_key: bool = False


class AiConfigUpdate(BaseModel):
    ai_auth_mode: Literal["auto", "subscription", "api"] | None = None
    openai_api_key: str | None = None
    gemini_api_key: str | None = None
    openrouter_api_key: str | None = None
