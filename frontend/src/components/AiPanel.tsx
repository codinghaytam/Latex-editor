import { useCallback, useEffect, useState } from "react";
import {
  apiClient,
  type AiAuthFlowStatus,
  type AiConfigInfo,
  type AiProvider,
  type CompileDiagnostic,
  type ModelOption,
  type PromptInfo,
  type ProviderStatus,
} from "../api/client";

interface Props {
  providers: ProviderStatus[];
  onProvidersChanged: () => void;
  getContext: () => string;
  getDiagnostics?: () => CompileDiagnostic[];
  onInsertText?: (text: string) => void;
}

interface Msg {
  role: "user" | "assistant" | "error";
  text: string;
}

const DEFAULT_MODELS: Record<AiProvider, string> = {
  chatgpt: "default",
  gemini: "default",
  openrouter: "openai/gpt-4o-mini",
};

const MAX_CONTEXT_CHARS = 8000;
const MAX_DIAGNOSTICS = 20;

function buildContext(source: string, diagnostics: CompileDiagnostic[]): string {
  if (diagnostics.length === 0) return source.slice(0, MAX_CONTEXT_CHARS);
  const lines = diagnostics
    .slice(0, MAX_DIAGNOSTICS)
    .map(
      (d) =>
        `- [${d.severity}] ${d.file}:${d.line}${d.column ? `:${d.column}` : ""} ${d.message}`
    );
  if (diagnostics.length > MAX_DIAGNOSTICS) {
    lines.push(`- …and ${diagnostics.length - MAX_DIAGNOSTICS} more`);
  }
  const header = `Current compiler diagnostics:\n${lines.join("\n")}\n\nCurrent file:\n`;
  return header + source.slice(0, Math.max(0, MAX_CONTEXT_CHARS - header.length));
}

export function AiPanel({
  providers,
  onProvidersChanged,
  getContext,
  getDiagnostics,
  onInsertText,
}: Props) {
  const [provider, setProvider] = useState<AiProvider>("chatgpt");
  const [models, setModels] = useState<ModelOption[]>([]);
  const [selectedModels, setSelectedModels] = useState<Record<AiProvider, string>>(DEFAULT_MODELS);
  const [prompts, setPrompts] = useState<PromptInfo[]>([]);
  const [promptId, setPromptId] = useState("");
  const [input, setInput] = useState("");
  const [messages, setMessages] = useState<Msg[]>([]);
  const [busy, setBusy] = useState(false);
  const [copiedMsg, setCopiedMsg] = useState<number | null>(null);

  // In-app auth & settings state (no terminal/CLI access needed)
  const [authFlow, setAuthFlow] = useState<AiAuthFlowStatus | null>(null);
  const [authBusy, setAuthBusy] = useState(false);
  const [copiedCode, setCopiedCode] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [aiConfig, setAiConfig] = useState<AiConfigInfo | null>(null);
  const [authModeDraft, setAuthModeDraft] = useState<"auto" | "subscription" | "api">("auto");
  const [apiKeyDraft, setApiKeyDraft] = useState("");
  const [settingsMsg, setSettingsMsg] = useState("");

  const status = providers.find((p) => p.provider === provider);
  const supportsSubscription = provider === "chatgpt" || provider === "gemini";

  const loadModels = useCallback(async (target: AiProvider) => {
    try {
      const list = await apiClient.models(target);
      setModels(list);
      if (list.length > 0) {
        setSelectedModels((current) =>
          list.some((m) => m.id === current[target])
            ? current
            : { ...current, [target]: list[0]!.id }
        );
      }
    } catch {
      setModels([]);
    }
  }, []);

  useEffect(() => {
    void loadModels(provider);
    setAuthFlow(null);
    setSettingsMsg("");
    setApiKeyDraft("");
  }, [provider, status?.auth_mode, status?.configured, loadModels]);

  useEffect(() => {
    let cancelled = false;
    void apiClient
      .prompts(provider)
      .then((list) => {
        if (cancelled) return;
        setPrompts(list);
        setPromptId(list[0]?.id ?? "");
      })
      .catch(() => {
        if (!cancelled) {
          setPrompts([]);
          setPromptId("");
        }
      });
    return () => {
      cancelled = true;
    };
  }, [provider]);

  // Poll login status while an in-app OAuth sign-in flow is pending.
  useEffect(() => {
    if (!authFlow || authFlow.state !== "pending") return;
    const timer = window.setInterval(() => {
      void apiClient
        .aiLoginStatus(provider)
        .then((next) => {
          setAuthFlow(next);
          if (next.state === "authenticated" || next.state === "error") {
            onProvidersChanged();
            void loadModels(provider);
          }
        })
        .catch(() => {
          /* ignore transient poll error */
        });
    }, 2000);
    return () => window.clearInterval(timer);
  }, [authFlow, provider, onProvidersChanged, loadModels]);

  const openSettings = async () => {
    const nextOpen = !showSettings;
    setShowSettings(nextOpen);
    setSettingsMsg("");
    setApiKeyDraft("");
    if (nextOpen) {
      try {
        const cfg = await apiClient.aiConfig();
        setAiConfig(cfg);
        setAuthModeDraft(cfg.ai_auth_mode);
      } catch {
        setSettingsMsg("Could not load AI settings.");
      }
    }
  };

  const handleStartLogin = async () => {
    if (!supportsSubscription || authBusy) return;
    setAuthBusy(true);
    setCopiedCode(false);
    try {
      const flow = await apiClient.aiStartLogin(provider);
      setAuthFlow(flow);
      if (flow.state === "authenticated") {
        onProvidersChanged();
        void loadModels(provider);
      }
    } catch (e) {
      setAuthFlow({
        provider,
        state: "error",
        message: e instanceof Error ? e.message : "Could not start sign-in.",
        provider_status: status ?? {
          provider,
          configured: false,
          message: "Not signed in.",
        },
      });
    } finally {
      setAuthBusy(false);
    }
  };

  const handleCancelLogin = async () => {
    try {
      await apiClient.aiCancelLogin(provider);
    } finally {
      setAuthFlow(null);
    }
  };

  const handleLogout = async () => {
    if (!supportsSubscription || authBusy) return;
    setAuthBusy(true);
    try {
      await apiClient.aiLogout(provider);
      setAuthFlow(null);
      onProvidersChanged();
      void loadModels(provider);
    } finally {
      setAuthBusy(false);
    }
  };

  const handleSaveSettings = async (clearKey = false) => {
    setSettingsMsg("");
    try {
      const payload: {
        ai_auth_mode: "auto" | "subscription" | "api";
        openai_api_key?: string;
        gemini_api_key?: string;
        openrouter_api_key?: string;
      } = { ai_auth_mode: authModeDraft };

      if (clearKey || apiKeyDraft.trim()) {
        const val = clearKey ? "" : apiKeyDraft.trim();
        if (provider === "chatgpt") payload.openai_api_key = val;
        if (provider === "gemini") payload.gemini_api_key = val;
        if (provider === "openrouter") payload.openrouter_api_key = val;
      }

      const updated = await apiClient.saveAiConfig(payload);
      setAiConfig(updated);
      setApiKeyDraft("");
      setSettingsMsg(clearKey ? "API key cleared." : "Saved.");
      onProvidersChanged();
      void loadModels(provider);
    } catch (e) {
      setSettingsMsg(e instanceof Error ? e.message : "Could not save settings.");
    }
  };

  const copyCode = async (code: string) => {
    try {
      await navigator.clipboard.writeText(code);
      setCopiedCode(true);
      window.setTimeout(() => setCopiedCode(false), 1800);
    } catch {
      /* ignore clipboard error */
    }
  };

  const copyReply = async (index: number, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedMsg(index);
      window.setTimeout(() => setCopiedMsg((c) => (c === index ? null : c)), 1500);
    } catch {
      /* ignore clipboard error */
    }
  };

  const send = async () => {
    const text = input.trim();
    if (!text || busy) return;
    if (!promptId) {
      setMessages((m) => [...m, { role: "error", text: "Pick a prompt template first." }]);
      return;
    }
    if (status && !status.configured) {
      setMessages((m) => [...m, { role: "error", text: status.message }]);
      return;
    }
    setInput("");
    setMessages((m) => [...m, { role: "user", text }]);
    setBusy(true);
    try {
      const res = await apiClient.chat({
        provider,
        model_id: selectedModels[provider],
        prompt_id: promptId,
        message: text,
        context: buildContext(getContext(), getDiagnostics?.() ?? []),
      });
      setMessages((m) => [...m, { role: "assistant", text: res.reply }]);
    } catch (e) {
      setMessages((m) => [
        ...m,
        { role: "error", text: e instanceof Error ? e.message : "AI request failed." },
      ]);
    } finally {
      setBusy(false);
    }
  };

  const providerLabel =
    provider === "chatgpt" ? "ChatGPT" : provider === "gemini" ? "Gemini" : "OpenRouter";

  const hasSavedKeyForProvider =
    provider === "chatgpt"
      ? Boolean(aiConfig?.has_openai_api_key ?? status?.has_api_key)
      : provider === "gemini"
        ? Boolean(aiConfig?.has_gemini_api_key ?? status?.has_api_key)
        : Boolean(aiConfig?.has_openrouter_api_key ?? status?.has_api_key);

  return (
    <>
      <div className="ai-controls">
        <select
          value={provider}
          onChange={(e) => setProvider(e.target.value as AiProvider)}
          aria-label="AI provider"
        >
          <option value="chatgpt">ChatGPT</option>
          <option value="gemini">Gemini</option>
          <option value="openrouter">OpenRouter</option>
        </select>
        <select
          value={selectedModels[provider]}
          onChange={(e) =>
            setSelectedModels((current) => ({ ...current, [provider]: e.target.value }))
          }
          disabled={models.length === 0}
          aria-label="AI model"
        >
          {models.map((model) => (
            <option key={model.id} value={model.id}>
              {model.name}
            </option>
          ))}
        </select>
        <select
          value={promptId}
          onChange={(e) => setPromptId(e.target.value)}
          aria-label="Prompt template"
        >
          {prompts.length === 0 && <option value="">No prompts</option>}
          {prompts.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </div>

      <div className="ai-auth-bar">
        <span className={`ai-auth-pill ${status?.configured ? "ok" : "warn"}`}>
          {status?.auth_mode === "subscription"
            ? `${providerLabel} Sub`
            : status?.auth_mode === "api"
              ? `${providerLabel} API`
              : "Not connected"}
        </span>
        <span className="spacer" />
        {supportsSubscription && status?.cli_available && !status?.signed_in && (
          <button
            type="button"
            disabled={authBusy}
            onClick={() => void handleStartLogin()}
          >
            {authBusy ? "Starting…" : `Sign in`}
          </button>
        )}
        {supportsSubscription && status?.signed_in && (
          <button
            type="button"
            className="ghost"
            disabled={authBusy}
            onClick={() => void handleLogout()}
          >
            Sign out
          </button>
        )}
        <button
          type="button"
          className={`ghost${showSettings ? " active" : ""}`}
          onClick={() => void openSettings()}
        >
          Settings
        </button>
      </div>

      {authFlow && authFlow.state !== "idle" && authFlow.state !== "authenticated" && (
        <div className={`ai-auth-card ${authFlow.state === "error" ? "error" : ""}`}>
          <div className="ai-auth-card-msg">{authFlow.message}</div>
          {authFlow.code && (
            <div className="ai-auth-code-row">
              <code className="ai-auth-code">{authFlow.code}</code>
              <button
                type="button"
                className="ghost"
                onClick={() => void copyCode(authFlow.code!)}
              >
                {copiedCode ? "Copied" : "Copy code"}
              </button>
            </div>
          )}
          <div className="ai-auth-actions">
            {authFlow.url && (
              <a
                className="ai-auth-link"
                href={authFlow.url}
                target="_blank"
                rel="noopener noreferrer"
              >
                Open Sign-in Page
              </a>
            )}
            <button type="button" className="ghost" onClick={() => void handleCancelLogin()}>
              Cancel
            </button>
          </div>
        </div>
      )}

      {showSettings && (
        <div className="ai-settings-card">
          <label className="ai-settings-row">
            <span>Auth mode</span>
            <select
              value={authModeDraft}
              onChange={(e) =>
                setAuthModeDraft(e.target.value as "auto" | "subscription" | "api")
              }
              aria-label="AI auth mode"
            >
              <option value="auto">Auto (Subscription, fallback to API)</option>
              <option value="subscription">Subscription only</option>
              <option value="api">API key only</option>
            </select>
          </label>
          <label className="ai-settings-row">
            <span>
              {providerLabel} API key {hasSavedKeyForProvider ? "(saved)" : "(optional)"}
            </span>
            <input
              type="password"
              value={apiKeyDraft}
              onChange={(e) => setApiKeyDraft(e.target.value)}
              placeholder={hasSavedKeyForProvider ? "Enter new key to replace…" : "Paste API key…"}
              autoComplete="off"
            />
          </label>
          <div className="ai-auth-actions">
            <button type="button" onClick={() => void handleSaveSettings(false)}>
              Save
            </button>
            {hasSavedKeyForProvider && (
              <button
                type="button"
                className="ghost"
                onClick={() => void handleSaveSettings(true)}
              >
                Clear key
              </button>
            )}
            {settingsMsg && <span className="ai-settings-msg">{settingsMsg}</span>}
          </div>
        </div>
      )}

      {status && !status.configured && !authFlow && !showSettings && (
        <div className="empty-state">{status.message}</div>
      )}
      <div className="ai-messages">
        {messages.length === 0 && (
          <div className="empty-state">
            {status?.configured
              ? `Ask about your document. ${status.message}`
              : "Connect your ChatGPT / Gemini subscription or add an API key above to start."}
          </div>
        )}
        {messages.map((m, i) => (
          <div
            key={i}
            className={`ai-msg ${m.role === "user" ? "user" : ""} ${m.role === "error" ? "error" : ""}`}
          >
            <div className="ai-msg-text">{m.text}</div>
            {m.role === "assistant" ? (
              <div className="ai-msg-actions">
                <button
                  type="button"
                  className="ghost tiny"
                  onClick={() => void copyReply(i, m.text)}
                >
                  {copiedMsg === i ? "Copied" : "Copy"}
                </button>
                {onInsertText ? (
                  <button
                    type="button"
                    className="ghost tiny"
                    onClick={() => onInsertText(m.text)}
                    title="Insert at cursor in the editor"
                  >
                    Insert
                  </button>
                ) : null}
              </div>
            ) : null}
          </div>
        ))}
      </div>
      <div className="ai-compose">
        <textarea
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Ask the assistant…"
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              void send();
            }
          }}
        />
        <button type="button" disabled={busy} onClick={() => void send()}>
          {busy ? "…" : "Send"}
        </button>
      </div>
    </>
  );
}
