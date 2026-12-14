import { useEffect, useState } from "react";
import {
  apiClient,
  type AiProvider,
  type ModelOption,
  type PromptInfo,
  type ProviderStatus,
} from "../api/client";

interface Props {
  providers: ProviderStatus[];
  getContext: () => string;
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

export function AiPanel({ providers, getContext }: Props) {
  const [provider, setProvider] = useState<AiProvider>("chatgpt");
  const [models, setModels] = useState<ModelOption[]>([]);
  const [selectedModels, setSelectedModels] = useState<Record<AiProvider, string>>(DEFAULT_MODELS);
  const [prompts, setPrompts] = useState<PromptInfo[]>([]);
  const [promptId, setPromptId] = useState("");
  const [input, setInput] = useState("");
  const [messages, setMessages] = useState<Msg[]>([]);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void apiClient
      .models(provider)
      .then((list) => {
        if (cancelled) return;
        setModels(list);
        if (list.length > 0) {
          setSelectedModels((current) =>
            list.some((m) => m.id === current[provider])
              ? current
              : { ...current, [provider]: list[0].id }
          );
        }
      })
      .catch(() => {
        if (!cancelled) setModels([]);
      });
    return () => {
      cancelled = true;
    };
  }, [provider]);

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

  const status = providers.find((p) => p.provider === provider);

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
        context: getContext().slice(0, 8000),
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
      {status && !status.configured && <div className="empty-state">{status.message}</div>}
      <div className="ai-messages">
        {messages.length === 0 && (
          <div className="empty-state">
            {status?.configured
              ? `Ask about your document. ${status.message}`
              : "Ask about your document. Uses your local ChatGPT / Gemini CLI subscription or optional API keys."}
          </div>
        )}
        {messages.map((m, i) => (
          <div
            key={i}
            className={`ai-msg ${m.role === "user" ? "user" : ""} ${m.role === "error" ? "error" : ""}`}
          >
            {m.text}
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
          Send
        </button>
      </div>
    </>
  );
}
