from fastapi import APIRouter

from app.models import AiChatRequest, AiChatResponse, ModelOption, PromptInfo, ProviderStatus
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
