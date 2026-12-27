from __future__ import annotations

import asyncio
from dataclasses import dataclass, field
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
from typing import Literal

import httpx
from fastapi import HTTPException

from app.config import NO_CONSOLE, get_settings, main_env_file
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

AuthMode = Literal["subscription", "api", "none"]

ANSI_ESCAPE_RE = re.compile(r"\x1B\[[0-?]*[ -/]*[@-~]")
URL_RE = re.compile(r"https://[^\s\"'<>]+")
DEVICE_CODE_RE = re.compile(r"\b[A-Z0-9]{4,5}-[A-Z0-9]{4,5}\b")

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


@dataclass
class _LoginSession:
    provider: str
    state: Literal["idle", "pending", "authenticated", "error"] = "idle"
    url: str | None = None
    code: str | None = None
    message: str = ""
    proc: asyncio.subprocess.Process | None = None
    task: asyncio.Task[None] | None = None
    lines: list[str] = field(default_factory=list)


_LOGIN_SESSIONS: dict[str, _LoginSession] = {}


def prompts_root() -> Path:
    return get_settings().prompts_root


def _resolve_cli(cmd: str) -> tuple[str | None, dict[str, str]]:
    """Find a runnable CLI binary and return (path, env_overrides).

    Handles direct paths, PATH binaries, and version-manager installs (mise/nvm)
    where a shim on PATH may point at a different active Node version.
    """
    env = os.environ.copy()
    if not cmd:
        return None, env

    candidate = Path(cmd).expanduser()
    if candidate.is_file():
        parent = str(candidate.parent)
        env["PATH"] = os.pathsep.join([parent, env.get("PATH", "")])
        return str(candidate), env

    found = shutil.which(cmd)
    # If PATH points to a mise shim, prefer the concrete install binary so it
    # works regardless of which Node version is globally active.
    is_mise_shim = bool(found and ("/mise/shims/" in found or "\\mise\\shims\\" in found))
    if not found or is_mise_shim:
        home = Path.home()
        search_globs = [
            home / ".local" / "share" / "mise" / "installs" / "node",
            home / ".nvm" / "versions" / "node",
        ]
        for base in search_globs:
            if not base.is_dir():
                continue
            for ver_dir in sorted(base.iterdir(), reverse=True):
                bin_path = ver_dir / "bin" / cmd
                if bin_path.is_file() and os.access(bin_path, os.X_OK):
                    env["PATH"] = os.pathsep.join([str(bin_path.parent), env.get("PATH", "")])
                    return str(bin_path), env
        for extra_dir in (home / ".npm-global" / "bin", home / ".local" / "bin"):
            bin_path = extra_dir / cmd
            if bin_path.is_file() and os.access(bin_path, os.X_OK):
                env["PATH"] = os.pathsep.join([str(extra_dir), env.get("PATH", "")])
                return str(bin_path), env

    return found, env


def _codex_signed_in() -> bool:
    codex_bin, env = _resolve_cli(get_settings().codex_cli_bin)
    if not codex_bin:
        return False
    try:
        res = subprocess.run(
            [codex_bin, "login", "status"],
            env=env,
            capture_output=True,
            text=True,
            timeout=5,
            creationflags=NO_CONSOLE,
        )
        combined = f"{res.stdout}\n{res.stderr}".lower()
        return res.returncode == 0 and "not logged in" not in combined
    except Exception:
        return False


def _gemini_creds_path() -> Path:
    return Path.home() / ".gemini" / "oauth_creds.json"


def _gemini_signed_in() -> bool:
    creds = _gemini_creds_path()
    try:
        return creds.is_file() and creds.stat().st_size > 2
    except OSError:
        return False


def _is_subscription_signed_in(provider: str) -> bool:
    if provider == "chatgpt":
        return _codex_signed_in()
    if provider == "gemini":
        return _gemini_signed_in()
    return False


def _provider_flags(provider: str) -> tuple[bool, bool, bool]:
    """Return (cli_available, signed_in, has_api_key)."""
    settings = get_settings()
    if provider == "chatgpt":
        cli_ok = _resolve_cli(settings.codex_cli_bin)[0] is not None
        signed_in = _codex_signed_in() if cli_ok else False
        has_key = bool(settings.openai_api_key.strip())
        return cli_ok, signed_in, has_key
    if provider == "gemini":
        cli_ok = _resolve_cli(settings.gemini_cli_bin)[0] is not None
        signed_in = _gemini_signed_in() if cli_ok else False
        has_key = bool(settings.gemini_api_key.strip())
        return cli_ok, signed_in, has_key
    if provider == "openrouter":
        return False, False, bool(settings.openrouter_api_key.strip())
    raise HTTPException(status_code=400, detail="Unknown AI provider.")


def _resolve_provider_mode(provider: str) -> AuthMode:
    settings = get_settings()
    pref = settings.ai_auth_mode.strip().lower()
    cli_ok, signed_in, has_key = _provider_flags(provider)

    if provider in ("chatgpt", "gemini"):
        if pref == "subscription":
            return "subscription" if (cli_ok and signed_in) else "none"
        if pref == "api":
            return "api" if has_key else "none"
        if cli_ok and signed_in:
            return "subscription"
        if has_key:
            return "api"
        return "none"

    if provider == "openrouter":
        return "api" if has_key else "none"

    raise HTTPException(status_code=400, detail="Unknown AI provider.")


def list_models(provider: str) -> list[ModelOption]:
    if provider not in ("chatgpt", "gemini", "openrouter"):
        raise HTTPException(status_code=400, detail="Unknown AI provider.")
    mode = _resolve_provider_mode(provider)
    if mode == "subscription" and provider in SUBSCRIPTION_MODEL_OPTIONS:
        return SUBSCRIPTION_MODEL_OPTIONS[provider]
    if (
        mode == "none"
        and provider in SUBSCRIPTION_MODEL_OPTIONS
        and get_settings().ai_auth_mode.strip().lower() != "api"
    ):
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
    cli_ok, signed_in, has_key = _provider_flags(provider)
    mode = _resolve_provider_mode(provider)

    if provider == "chatgpt":
        if mode == "subscription":
            return ProviderStatus(
                provider=provider,
                configured=True,
                auth_mode="subscription",
                cli_available=cli_ok,
                signed_in=signed_in,
                has_api_key=has_key,
                message="Signed in with ChatGPT subscription.",
            )
        if mode == "api":
            return ProviderStatus(
                provider=provider,
                configured=True,
                auth_mode="api",
                cli_available=cli_ok,
                signed_in=signed_in,
                has_api_key=has_key,
                message="Ready (OpenAI API key).",
            )
        msg = (
            "Click Sign in to connect your ChatGPT subscription (or add an OpenAI API key in Settings)."
            if cli_ok
            else "Add an OpenAI API key in Settings, or install Codex CLI for ChatGPT subscription sign-in."
        )
        return ProviderStatus(
            provider=provider,
            configured=False,
            auth_mode="none",
            cli_available=cli_ok,
            signed_in=signed_in,
            has_api_key=has_key,
            message=msg,
        )

    if provider == "gemini":
        if mode == "subscription":
            return ProviderStatus(
                provider=provider,
                configured=True,
                auth_mode="subscription",
                cli_available=cli_ok,
                signed_in=signed_in,
                has_api_key=has_key,
                message="Signed in with Gemini subscription.",
            )
        if mode == "api":
            return ProviderStatus(
                provider=provider,
                configured=True,
                auth_mode="api",
                cli_available=cli_ok,
                signed_in=signed_in,
                has_api_key=has_key,
                message="Ready (Gemini API key).",
            )
        msg = (
            "Click Sign in to connect your Google/Gemini subscription (or add a Gemini API key in Settings)."
            if cli_ok
            else "Add a Gemini API key in Settings, or install Gemini CLI for Google subscription sign-in."
        )
        return ProviderStatus(
            provider=provider,
            configured=False,
            auth_mode="none",
            cli_available=cli_ok,
            signed_in=signed_in,
            has_api_key=has_key,
            message=msg,
        )

    if provider == "openrouter":
        if mode == "api":
            return ProviderStatus(
                provider=provider,
                configured=True,
                auth_mode="api",
                cli_available=False,
                signed_in=False,
                has_api_key=True,
                message="Ready (OpenRouter API key).",
            )
        return ProviderStatus(
            provider=provider,
            configured=False,
            auth_mode="none",
            cli_available=False,
            signed_in=False,
            has_api_key=False,
            message="Add an OpenRouter API key in Settings to use OpenRouter.",
        )

    raise HTTPException(status_code=400, detail="Unknown AI provider.")


def _clean_line(raw: str) -> str:
    return ANSI_ESCAPE_RE.sub("", raw).strip()


async def _terminate_session(provider: str) -> None:
    session = _LOGIN_SESSIONS.pop(provider, None)
    if not session:
        return
    if session.proc and session.proc.returncode is None:
        try:
            session.proc.terminate()
            await asyncio.wait_for(session.proc.wait(), timeout=2.0)
        except Exception:
            try:
                session.proc.kill()
            except Exception:
                pass
    if session.task and not session.task.done():
        session.task.cancel()


async def start_login(provider: str) -> AiAuthFlowStatus:
    if provider not in ("chatgpt", "gemini"):
        raise HTTPException(status_code=400, detail="Subscription sign-in is only supported for ChatGPT and Gemini.")

    if _is_subscription_signed_in(provider):
        return AiAuthFlowStatus(
            provider=provider,
            state="authenticated",
            message=f"Already signed in to {provider.capitalize()}.",
            provider_status=provider_status(provider),
        )

    await _terminate_session(provider)

    settings = get_settings()
    cli_name = settings.codex_cli_bin if provider == "chatgpt" else settings.gemini_cli_bin
    cli_bin, env = _resolve_cli(cli_name)
    if not cli_bin:
        raise HTTPException(
            status_code=400,
            detail=f"Subscription sign-in backend ({cli_name}) is not installed on this machine. Use Settings to enter an API key instead.",
        )

    if provider == "chatgpt":
        cmd = [cli_bin, "login", "--device-auth"]
    else:
        cmd = [cli_bin]
        env["NO_BROWSER"] = "true"

    proc = await asyncio.create_subprocess_exec(
        *cmd,
        env=env,
        stdin=asyncio.subprocess.DEVNULL,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.STDOUT,
        creationflags=NO_CONSOLE,
    )

    session = _LoginSession(
        provider=provider,
        state="pending",
        message="Starting sign-in flow…",
        proc=proc,
    )
    _LOGIN_SESSIONS[provider] = session
    ready_event = asyncio.Event()

    async def _watch() -> None:
        assert proc.stdout is not None
        try:
            while True:
                raw = await proc.stdout.readline()
                if not raw:
                    break
                line = _clean_line(raw.decode("utf-8", errors="replace"))
                if not line:
                    continue
                session.lines.append(line)
                if not session.url:
                    url_m = URL_RE.search(line)
                    if url_m:
                        session.url = url_m.group(0).rstrip(".,);")
                if not session.code:
                    code_m = DEVICE_CODE_RE.search(line)
                    if code_m:
                        session.code = code_m.group(0)
                if session.url and (provider == "gemini" or session.code):
                    session.message = (
                        "Open the sign-in link and enter the code below."
                        if session.code
                        else "Open the sign-in link in your browser to finish signing in."
                    )
                    ready_event.set()
            rc = await proc.wait()
            if _is_subscription_signed_in(provider) or rc == 0:
                session.state = "authenticated"
                session.message = "Signed in successfully."
            else:
                session.state = "error"
                session.message = (
                    session.lines[-1] if session.lines else "Sign-in did not complete. Try again."
                )
        except asyncio.CancelledError:
            session.state = "idle"
            session.message = "Sign-in cancelled."
        except Exception as exc:
            session.state = "error"
            session.message = f"Sign-in failed: {exc}"
        finally:
            ready_event.set()

    session.task = asyncio.create_task(_watch())

    # Wait briefly so URL & device code are populated in the initial response.
    try:
        await asyncio.wait_for(ready_event.wait(), timeout=5.0)
    except asyncio.TimeoutError:
        if session.url:
            session.message = "Open the sign-in link in your browser to finish signing in."
        else:
            session.message = "Waiting for sign-in confirmation in your browser…"

    return get_login_status(provider)


def get_login_status(provider: str) -> AiAuthFlowStatus:
    if provider not in ("chatgpt", "gemini", "openrouter"):
        raise HTTPException(status_code=400, detail="Unknown AI provider.")

    pstatus = provider_status(provider)
    session = _LOGIN_SESSIONS.get(provider)

    if pstatus.signed_in:
        if session and session.state == "pending":
            session.state = "authenticated"
            session.message = "Signed in successfully."
        return AiAuthFlowStatus(
            provider=provider,
            state="authenticated",
            url=session.url if session else None,
            code=session.code if session else None,
            message=pstatus.message,
            provider_status=pstatus,
        )

    if session:
        return AiAuthFlowStatus(
            provider=provider,
            state=session.state,
            url=session.url,
            code=session.code,
            message=session.message,
            provider_status=pstatus,
        )

    return AiAuthFlowStatus(
        provider=provider,
        state="idle",
        message=pstatus.message,
        provider_status=pstatus,
    )


async def cancel_login(provider: str) -> AiAuthFlowStatus:
    await _terminate_session(provider)
    return get_login_status(provider)


async def logout(provider: str) -> ProviderStatus:
    if provider not in ("chatgpt", "gemini"):
        raise HTTPException(status_code=400, detail="Subscription sign-out is only supported for ChatGPT and Gemini.")
    await _terminate_session(provider)

    if provider == "chatgpt":
        codex_bin, env = _resolve_cli(get_settings().codex_cli_bin)
        if codex_bin:
            proc = await asyncio.create_subprocess_exec(
                codex_bin,
                "logout",
                env=env,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.PIPE,
                creationflags=NO_CONSOLE,
            )
            await proc.wait()
    elif provider == "gemini":
        for fname in ("oauth_creds.json", "google_accounts.json"):
            p = Path.home() / ".gemini" / fname
            if p.is_file():
                p.unlink(missing_ok=True)

    return provider_status(provider)


def get_ai_config() -> AiConfigInfo:
    s = get_settings()
    mode = s.ai_auth_mode.strip().lower()
    if mode not in ("auto", "subscription", "api"):
        mode = "auto"
    return AiConfigInfo(
        ai_auth_mode=mode,  # type: ignore[arg-type]
        has_openai_api_key=bool(s.openai_api_key.strip()),
        has_gemini_api_key=bool(s.gemini_api_key.strip()),
        has_openrouter_api_key=bool(s.openrouter_api_key.strip()),
    )


def _upsert_env_file(env_path: Path, updates: dict[str, str]) -> None:
    lines: list[str] = []
    if env_path.is_file():
        lines = env_path.read_text(encoding="utf-8").splitlines()

    remaining = dict(updates)
    new_lines: list[str] = []
    for line in lines:
        stripped = line.strip()
        if not stripped or stripped.startswith("#") or "=" not in line:
            new_lines.append(line)
            continue
        key = line.split("=", 1)[0].strip()
        if key in remaining:
            val = remaining.pop(key)
            new_lines.append(f"{key}={val}")
        else:
            new_lines.append(line)

    for key, val in remaining.items():
        new_lines.append(f"{key}={val}")

    env_path.parent.mkdir(parents=True, exist_ok=True)
    env_path.write_text("\n".join(new_lines) + "\n", encoding="utf-8")
    try:
        os.chmod(env_path, 0o600)
    except OSError:
        pass


def update_ai_config(body: AiConfigUpdate) -> AiConfigInfo:
    updates: dict[str, str] = {}
    if body.ai_auth_mode is not None:
        updates["AI_AUTH_MODE"] = body.ai_auth_mode
    if body.openai_api_key is not None:
        updates["OPENAI_API_KEY"] = body.openai_api_key.strip()
    if body.gemini_api_key is not None:
        updates["GEMINI_API_KEY"] = body.gemini_api_key.strip()
    if body.openrouter_api_key is not None:
        updates["OPENROUTER_API_KEY"] = body.openrouter_api_key.strip()

    if updates:
        env_path = main_env_file()
        env_path.parent.mkdir(parents=True, exist_ok=True)
        _upsert_env_file(env_path, updates)
        for key, val in updates.items():
            os.environ[key] = val
        get_settings.cache_clear()

    return get_ai_config()


def _compose_cli_prompt(system: str, user_content: str) -> str:
    return (
        "You are assisting a user inside LatexEditor. "
        "Do not run shell commands or modify files; respond with plain text / LaTeX only.\n\n"
        f"=== System Instructions ===\n{system.strip()}\n\n"
        f"=== User Request ===\n{user_content.strip()}\n"
    )


async def _run_cli_subprocess(
    cmd: list[str],
    env: dict[str, str],
    prompt_text: str,
    timeout_s: int,
    login_hint: str,
) -> tuple[int, str, str]:
    try:
        proc = await asyncio.create_subprocess_exec(
            *cmd,
            env=env,
            stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
            creationflags=NO_CONSOLE,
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
            detail=f"AI request timed out after {timeout_s}s. Try a shorter prompt or retry.",
        )

    return (
        proc.returncode or 0,
        stdout_b.decode("utf-8", errors="replace").strip(),
        stderr_b.decode("utf-8", errors="replace").strip(),
    )


async def _chatgpt_subscription(system: str, user: str, model_id: str | None) -> str:
    settings = get_settings()
    codex_bin, env = _resolve_cli(settings.codex_cli_bin)
    if not codex_bin:
        raise HTTPException(
            status_code=400,
            detail="ChatGPT subscription backend not available. Use Settings to enter an OpenAI API key.",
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
            env,
            prompt_text,
            timeout_s=settings.ai_cli_timeout_seconds,
            login_hint="ChatGPT subscription backend not available.",
        )

        reply = out_file.read_text(encoding="utf-8", errors="replace").strip() if out_file.is_file() else ""
        if code == 0 and reply:
            return reply
        if code == 0 and stdout:
            return stdout

        detail = (stderr or stdout or "ChatGPT subscription request failed.").splitlines()[-1]
        if any(k in (stderr + stdout).lower() for k in ("login", "auth", "unauthorized", "not logged in")):
            raise HTTPException(
                status_code=502,
                detail="Your ChatGPT session expired. Click Sign in in the AI panel to reconnect.",
            )
        raise HTTPException(status_code=502, detail=f"ChatGPT error: {detail[:240]}")


async def _gemini_subscription(system: str, user: str, model_id: str | None) -> str:
    settings = get_settings()
    gemini_bin, env = _resolve_cli(settings.gemini_cli_bin)
    if not gemini_bin:
        raise HTTPException(
            status_code=400,
            detail="Gemini subscription backend not available. Use Settings to enter a Gemini API key.",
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
        env,
        prompt_text,
        timeout_s=settings.ai_cli_timeout_seconds,
        login_hint="Gemini subscription backend not available.",
    )

    if code == 0 and stdout:
        return stdout

    combined = f"{stderr}\n{stdout}".strip()
    detail = (stderr or stdout or "Gemini subscription request failed.").splitlines()[-1]
    if any(k in combined.lower() for k in ("login", "auth", "oauth", "not logged in", "credentials")):
        raise HTTPException(
            status_code=502,
            detail="Your Gemini session expired. Click Sign in in the AI panel to reconnect.",
        )
    raise HTTPException(status_code=502, detail=f"Gemini error: {detail[:240]}")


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
