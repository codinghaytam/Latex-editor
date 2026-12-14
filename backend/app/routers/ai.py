from fastapi import APIRouter

from app.models import (
    AiAuthFlowStatus,
    AiChatRequest,
    AiChatResponse,
    AiConfigInfo,
    AiConfigUpdate,
    ModelOption,
    PromptInfo,
    ProviderStatus,
)
from app.services import ai as ai_service

router = APIRouter(prefix="/api/ai", tags=["ai"])


@router.get("/providers")
def providers() -> list[ProviderStatus]:
    return [
        ai_service.provider_status("chatgpt"),
        ai_service.provider_status("gemini"),
        ai_service.provider_status("openrouter"),
    ]


@router.get("/prompts/{provider}")
def prompts(provider: str) -> list[PromptInfo]:
    return ai_service.list_prompts(provider)


@router.get("/models/{provider}")
def models(provider: str) -> list[ModelOption]:
    return ai_service.list_models(provider)


@router.post("/chat", response_model=AiChatResponse)
async def chat(body: AiChatRequest) -> AiChatResponse:
    return await ai_service.chat(body)


@router.get("/config", response_model=AiConfigInfo)
def get_config() -> AiConfigInfo:
    return ai_service.get_ai_config()


@router.put("/config", response_model=AiConfigInfo)
def put_config(body: AiConfigUpdate) -> AiConfigInfo:
    return ai_service.update_ai_config(body)


@router.post("/auth/{provider}/login", response_model=AiAuthFlowStatus)
async def auth_login(provider: str) -> AiAuthFlowStatus:
    return await ai_service.start_login(provider)


@router.get("/auth/{provider}/status", response_model=AiAuthFlowStatus)
def auth_status(provider: str) -> AiAuthFlowStatus:
    return ai_service.get_login_status(provider)


@router.post("/auth/{provider}/logout", response_model=ProviderStatus)
async def auth_logout(provider: str) -> ProviderStatus:
    return await ai_service.logout(provider)


@router.post("/auth/{provider}/cancel", response_model=AiAuthFlowStatus)
async def auth_cancel(provider: str) -> AiAuthFlowStatus:
    return await ai_service.cancel_login(provider)
