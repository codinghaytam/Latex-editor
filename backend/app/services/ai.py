from __future__ import annotations

import asyncio
import json
from pathlib import Path
import shutil
import tempfile
from typing import Literal

import httpx
from fastapi import HTTPException

from app.config import get_settings
from app.models import AiChatRequest, AiChatResponse, ModelOption, PromptInfo, ProviderStatus

AuthMode = Literal["subscription", "api", "none"]

SUBSCRIPTION_MODEL_OPTIONS: dict[str, list[ModelOption]] = {
    "chatgpt": [
        ModelOption(id="default", name="Account Default (ChatGPT Sub)"),
        ModelOption(id="gpt-5.4", name="GPT-5.4"),
        ModelOption(id="gpt-5.3-codex", name="GPT-5.3 Codex"),
        ModelOption(id="gpt-5.2-codex", name="GPT-5.2 Codex"),
        ModelOption(id="gpt-5.1-codex-mini", name="GPT-5.1 Codex Mini"),
    ],
    "gemini": [
        ModelOption(id="default", name="Account Default (Gemini Sub)"),
        ModelOption(id="gemini-2.5-pro", name="Gemini 2.5 Pro"),
        ModelOption(id="gemini-2.5-flash", name="Gemini 2.5 Flash"),
        ModelOption(id="gemini-2.0-flash", name="Gemini 2.0 Flash"),
    ],
}

API_MODEL_OPTIONS: dict[str, list[ModelOption]] = {
    "chatgpt": [
        ModelOption(id="gpt-4o-mini", name="GPT-4o mini"),
        ModelOption(id="gpt-4o", name="GPT-4o"),
        ModelOption(id="gpt-4.1-mini", name="GPT-4.1 mini"),
        ModelOption(id="gpt-4.1", name="GPT-4.1"),
    ],
    "gemini": [
        ModelOption(id="gemini-2.0-flash", name="Gemini 2.0 Flash"),
        ModelOption(id="gemini-2.5-flash", name="Gemini 2.5 Flash"),
        ModelOption(id="gemini-2.5-pro", name="Gemini 2.5 Pro"),
    ],
    "openrouter": [
        ModelOption(id="openai/gpt-4o-mini", name="GPT-4o mini · OpenAI"),
        ModelOption(id="anthropic/claude-3.5-sonnet", name="Claude 3.5 Sonnet"),
        ModelOption(id="google/gemini-2.0-flash-001", name="Gemini 2.0 Flash"),
        ModelOption(id="deepseek/deepseek-chat", name="DeepSeek Chat"),
    ],
}


def prompts_root() -> Path:
    return get_settings().prompts_root


def _resolve_cli(cmd: str) -> str | None:
    if not cmd:
        return None
    candidate = Path(cmd).expanduser()
    if candidate.is_file():
        return str(candidate)
    return shutil.which(cmd)


def _resolve_provider_mode(provider: str) -> AuthMode:
    settings = get_settings()
    pref = settings.ai_auth_mode.strip().lower()

    if provider == "chatgpt":
        has_cli = _resolve_cli(settings.codex_cli_bin) is not None
        has_key = bool(settings.openai_api_key.strip())
        if pref == "subscription":
            return "subscription" if has_cli else "none"
        if pref == "api":
            return "api" if has_key else "none"
        if has_cli:
            return "subscription"
        if has_key:
            return "api"
        return "none"

    if provider == "gemini":
        has_cli = _resolve_cli(settings.gemini_cli_bin) is not None
        has_key = bool(settings.gemini_api_key.strip())
        if pref == "subscription":
            return "subscription" if has_cli else "none"
        if pref == "api":
            return "api" if has_key else "none"
        if has_cli:
            return "subscription"
        if has_key:
            return "api"
        return "none"

    if provider == "openrouter":
        return "api" if bool(settings.openrouter_api_key.strip()) else "none"

    raise HTTPException(status_code=400, detail="Unknown AI provider.")


def list_models(provider: str) -> list[ModelOption]:
    if provider not in ("chatgpt", "gemini", "openrouter"):
        raise HTTPException(status_code=400, detail="Unknown AI provider.")
    mode = _resolve_provider_mode(provider)
    if mode == "subscription" and provider in SUBSCRIPTION_MODEL_OPTIONS:
        return SUBSCRIPTION_MODEL_OPTIONS[provider]
    if mode == "none" and provider in SUBSCRIPTION_MODEL_OPTIONS and get_settings().ai_auth_mode.strip().lower() != "api":
        return SUBSCRIPTION_MODEL_OPTIONS[provider]
    return API_MODEL_OPTIONS[provider]


def _provider_dir(provider: str) -> Path:
    if provider not in ("chatgpt", "gemini", "openrouter"):
        raise HTTPException(status_code=400, detail="Unknown AI provider.")
    return prompts_root() / provider


def list_prompts(provider: str) -> list[PromptInfo]:
    directory = _provider_dir(provider)
    if not directory.exists():
        return []
    prompts: list[PromptInfo] = []
    for meta_path in sorted(directory.glob("*/meta.json")):
        try:
            meta = json.loads(meta_path.read_text(encoding="utf-8"))
            prompts.append(
                PromptInfo(
                    id=meta_path.parent.name,
                    name=meta.get("name", meta_path.parent.name),
                    description=meta.get("description", ""),
                    provider=provider,
                )
            )
        except Exception:
            continue
    return prompts


def load_system_prompt(provider: str, prompt_id: str) -> tuple[str, dict]:
    base = _provider_dir(provider).resolve()
    directory = (base / prompt_id).resolve()
    if not directory.is_relative_to(base) or directory == base:
        raise HTTPException(status_code=400, detail="Invalid prompt template ID.")
    system_path = directory / "system.md"
    meta_path = directory / "meta.json"
    if not system_path.exists():
        raise HTTPException(status_code=404, detail="Prompt template not found.")
    meta: dict = {}
    if meta_path.exists():
        try:
            meta = json.loads(meta_path.read_text(encoding="utf-8"))
        except Exception:
            meta = {}
    return system_path.read_text(encoding="utf-8"), meta


def provider_status(provider: str) -> ProviderStatus:
    mode = _resolve_provider_mode(provider)
    if provider == "chatgpt":
        if mode == "subscription":
            return ProviderStatus(
                provider=provider,
                configured=True,
                auth_mode="subscription",
                message="Ready (ChatGPT subscription via Codex CLI).",
            )
        if mode == "api":
            return ProviderStatus(
                provider=provider,
                configured=True,
                auth_mode="api",
                message="Ready (OpenAI API key).",
            )
        return ProviderStatus(
            provider=provider,
            configured=False,
            auth_mode="none",
            message="Install Codex CLI and run `codex login` for your ChatGPT subscription (or set OPENAI_API_KEY).",
        )

    if provider == "gemini":
        if mode == "subscription":
            return ProviderStatus(
                provider=provider,
                configured=True,
                auth_mode="subscription",
                message="Ready (Gemini subscription via Gemini CLI).",
            )
        if mode == "api":
            return ProviderStatus(
                provider=provider,
                configured=True,
                auth_mode="api",
                message="Ready (Gemini API key).",
            )
        return ProviderStatus(
            provider=provider,
            configured=False,
            auth_mode="none",
            message="Install Gemini CLI and run `gemini` to sign in with your Google/Gemini subscription (or set GEMINI_API_KEY).",
        )

    if provider == "openrouter":
        if mode == "api":
            return ProviderStatus(
                provider=provider,
                configured=True,
                auth_mode="api",
                message="Ready (OpenRouter API key).",
            )
        return ProviderStatus(
            provider=provider,
            configured=False,
            auth_mode="none",
            message="Add your OpenRouter API key to use OpenRouter.",
        )

    raise HTTPException(status_code=400, detail="Unknown AI provider.")


def _compose_cli_prompt(system: str, user_content: str) -> str:
    return (
        "You are assisting a user inside LatexEditor. "
        "Do not run shell commands or modify files; respond with plain text / LaTeX only.\n\n"
        f"=== System Instructions ===\n{system.strip()}\n\n"
        f"=== User Request ===\n{user_content.strip()}\n"
    )


async def _run_cli_subprocess(
    cmd: list[str],
    prompt_text: str,
    timeout_s: int,
    login_hint: str,
) -> tuple[int, str, str]:
    try:
        proc = await asyncio.create_subprocess_exec(
            *cmd,
            stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
    except FileNotFoundError:
        raise HTTPException(status_code=502, detail=login_hint)

    try:
        stdout_b, stderr_b = await asyncio.wait_for(
            proc.communicate(prompt_text.encode("utf-8")),
            timeout=timeout_s,
        )
    except asyncio.TimeoutError:
        proc.kill()
        await proc.wait()
        raise HTTPException(
            status_code=504,
            detail=f"AI CLI timed out after {timeout_s}s. Try a shorter prompt or retry.",
        )

    return (
        proc.returncode or 0,
        stdout_b.decode("utf-8", errors="replace").strip(),
        stderr_b.decode("utf-8", errors="replace").strip(),
    )


async def _chatgpt_subscription(system: str, user: str, model_id: str | None) -> str:
    settings = get_settings()
    codex_bin = _resolve_cli(settings.codex_cli_bin)
    if not codex_bin:
        raise HTTPException(
            status_code=400,
            detail="Codex CLI not found. Install it and run `codex login`.",
        )

    prompt_text = _compose_cli_prompt(system, user)
    with tempfile.TemporaryDirectory(prefix="latexeditor-codex-") as tmpdir:
        out_file = Path(tmpdir) / "last-message.txt"
        cmd = [
            codex_bin,
            "exec",
            "--skip-git-repo-check",
            "--ephemeral",
            "--sandbox",
            "read-only",
            "--color",
            "never",
            "-o",
            str(out_file),
        ]
        if model_id and model_id != "default":
            cmd.extend(["-m", model_id])
        cmd.append("-")

        code, stdout, stderr = await _run_cli_subprocess(
            cmd,
            prompt_text,
            timeout_s=settings.ai_cli_timeout_seconds,
            login_hint="Codex CLI not found. Install it and run `codex login`.",
        )

        reply = out_file.read_text(encoding="utf-8", errors="replace").strip() if out_file.is_file() else ""
        if code == 0 and reply:
            return reply
        if code == 0 and stdout:
            return stdout

        detail = (stderr or stdout or "Codex CLI request failed.").splitlines()[-1]
        if any(k in (stderr + stdout).lower() for k in ("login", "auth", "unauthorized", "not logged in")):
            raise HTTPException(
                status_code=502,
                detail="Codex CLI is not signed in. Run `codex login` in your terminal and try again.",
            )
        raise HTTPException(status_code=502, detail=f"ChatGPT (Codex CLI) error: {detail[:240]}")


async def _gemini_subscription(system: str, user: str, model_id: str | None) -> str:
    settings = get_settings()
    gemini_bin = _resolve_cli(settings.gemini_cli_bin)
    if not gemini_bin:
        raise HTTPException(
            status_code=400,
            detail="Gemini CLI not found. Install it and run `gemini` to sign in.",
        )

    prompt_text = _compose_cli_prompt(system, user)
    cmd = [
        gemini_bin,
        "--approval-mode",
        "plan",
        "-o",
        "text",
    ]
    if model_id and model_id != "default":
        cmd.extend(["-m", model_id])
    cmd.extend(["-p", "Respond to the instructions and user request provided on stdin."])

    code, stdout, stderr = await _run_cli_subprocess(
        cmd,
        prompt_text,
        timeout_s=settings.ai_cli_timeout_seconds,
        login_hint="Gemini CLI not found. Install it and run `gemini` to sign in.",
    )

    if code == 0 and stdout:
        return stdout

    combined = f"{stderr}\n{stdout}".strip()
    detail = (stderr or stdout or "Gemini CLI request failed.").splitlines()[-1]
    if any(k in combined.lower() for k in ("login", "auth", "oauth", "not logged in", "credentials")):
        raise HTTPException(
            status_code=502,
            detail="Gemini CLI is not signed in. Run `gemini` in your terminal to complete Google login.",
        )
    raise HTTPException(status_code=502, detail=f"Gemini CLI error: {detail[:240]}")


async def chat(req: AiChatRequest) -> AiChatResponse:
    status = provider_status(req.provider)
    if not status.configured:
        raise HTTPException(status_code=400, detail=status.message)

    system, _meta = load_system_prompt(req.provider, req.prompt_id)
    available = list_models(req.provider)
    allowed_ids = {option.id for option in available}
    model_id = req.model_id or available[0].id
    if model_id not in allowed_ids:
        raise HTTPException(status_code=400, detail="Unsupported model for this provider.")

    user_content = req.message
    if req.context:
        user_content = f"{req.message}\n\n--- Document context ---\n{req.context}"

    if req.provider == "chatgpt":
        if status.auth_mode == "subscription":
            reply = await _chatgpt_subscription(system, user_content, model_id)
        else:
            reply = await _chatgpt_api(system, user_content, model_id)
    elif req.provider == "gemini":
        if status.auth_mode == "subscription":
            reply = await _gemini_subscription(system, user_content, model_id)
        else:
            reply = await _gemini_api(system, user_content, model_id)
    else:
        reply = await _openrouter_api(system, user_content, model_id)

    return AiChatResponse(provider=req.provider, prompt_id=req.prompt_id, reply=reply)


async def _chatgpt_api(system: str, user: str, model_id: str) -> str:
    key = get_settings().openai_api_key
    payload = {
        "model": model_id,
        "messages": [
            {"role": "system", "content": system},
            {"role": "user", "content": user},
        ],
    }
    async with httpx.AsyncClient(timeout=60.0) as client:
        resp = await client.post(
            "https://api.openai.com/v1/chat/completions",
            headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json"},
            json=payload,
        )
    if resp.status_code >= 400:
        raise HTTPException(
            status_code=502,
            detail="ChatGPT request failed. Check your API key and try again.",
        )
    data = resp.json()
    try:
        return data["choices"][0]["message"]["content"]
    except (KeyError, IndexError, TypeError):
        raise HTTPException(status_code=502, detail="Unexpected response from ChatGPT.")


async def _openrouter_api(system: str, user: str, model_id: str) -> str:
    settings = get_settings()
    payload = {
        "model": model_id,
        "messages": [
            {"role": "system", "content": system},
            {"role": "user", "content": user},
        ],
    }
    async with httpx.AsyncClient(timeout=60.0) as client:
        resp = await client.post(
            "https://openrouter.ai/api/v1/chat/completions",
            headers={
                "Authorization": f"Bearer {settings.openrouter_api_key}",
                "Content-Type": "application/json",
                "X-Title": "LatexEditor",
            },
            json=payload,
        )
    if resp.status_code >= 400:
        raise HTTPException(
            status_code=502,
            detail="OpenRouter request failed. Check your API key and model configuration.",
        )
    data = resp.json()
    try:
        return data["choices"][0]["message"]["content"]
    except (KeyError, IndexError, TypeError):
        raise HTTPException(status_code=502, detail="Unexpected response from OpenRouter.")


async def _gemini_api(system: str, user: str, model_id: str) -> str:
    key = get_settings().gemini_api_key
    url = (
        "https://generativelanguage.googleapis.com/v1beta/models/"
        f"{model_id}:generateContent?key={key}"
    )
    payload = {
        "system_instruction": {"parts": [{"text": system}]},
        "contents": [{"role": "user", "parts": [{"text": user}]}],
    }
    async with httpx.AsyncClient(timeout=60.0) as client:
        resp = await client.post(url, json=payload)
    if resp.status_code >= 400:
        raise HTTPException(
            status_code=502,
            detail="Gemini request failed. Check your API key and try again.",
        )
    data = resp.json()
    try:
        return data["candidates"][0]["content"]["parts"][0]["text"]
    except (KeyError, IndexError, TypeError):
        raise HTTPException(status_code=502, detail="Unexpected response from Gemini.")
