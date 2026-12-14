export type Engine = "pdflatex" | "xelatex" | "lualatex";
export type SpellLang = "en" | "fr";

export interface ProjectSettings {
  main_file: string;
  engine: Engine;
  spell_lang: SpellLang;
  autocompile: boolean;
}

export interface ProjectInfo {
  name: string;
  settings: ProjectSettings;
}

export interface FileNode {
  name: string;
  path: string;
  type: "file" | "directory";
  children?: FileNode[];
}

export type AiProvider = "chatgpt" | "gemini" | "openrouter";

export interface ModelOption {
  id: string;
  name: string;
}

export interface PromptInfo {
  id: string;
  name: string;
  description: string;
  provider: string;
}

export interface ProviderStatus {
  provider: string;
  configured: boolean;
  message: string;
  auth_mode?: "subscription" | "api" | "none";
}

const jsonHeaders = { "Content-Type": "application/json" };

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, init);
  if (!res.ok) {
    let detail = "Request failed. Please try again.";
    try {
      const body = (await res.json()) as { detail?: string };
      if (typeof body.detail === "string") detail = body.detail;
    } catch {
      /* ignore */
    }
    throw new Error(detail);
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

function fileUrl(name: string, path: string): string {
  const encoded = path
    .split("/")
    .map((p) => encodeURIComponent(p))
    .join("/");
  return `/api/projects/${encodeURIComponent(name)}/files/${encoded}`;
}

export const apiClient = {
  listProjects: () => api<ProjectInfo[]>("/api/projects"),
  getTree: (name: string) => api<FileNode[]>(`/api/projects/${encodeURIComponent(name)}/tree`),
  getFile: (name: string, path: string) =>
    api<{ path: string; content: string }>(fileUrl(name, path)),
  saveFile: (name: string, path: string, content: string) =>
    api<{ status: string }>(fileUrl(name, path), {
      method: "PUT",
      headers: jsonHeaders,
      body: JSON.stringify({ content }),
    }),
  getSettings: (name: string) =>
    api<ProjectSettings>(`/api/projects/${encodeURIComponent(name)}/settings`),
  saveSettings: (name: string, settings: ProjectSettings) =>
    api<ProjectSettings>(`/api/projects/${encodeURIComponent(name)}/settings`, {
      method: "PUT",
      headers: jsonHeaders,
      body: JSON.stringify(settings),
    }),
  providers: () => api<ProviderStatus[]>("/api/ai/providers"),
  prompts: (provider: string) =>
    api<PromptInfo[]>(`/api/ai/prompts/${encodeURIComponent(provider)}`),
  models: (provider: AiProvider) =>
    api<ModelOption[]>(`/api/ai/models/${encodeURIComponent(provider)}`),
  chat: (body: {
    provider: AiProvider;
    model_id: string;
    prompt_id: string;
    message: string;
    context?: string;
  }) =>
    api<{ reply: string }>("/api/ai/chat", {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify(body),
    }),
  pdfUrl: (name: string) =>
    `/api/projects/${encodeURIComponent(name)}/pdf?t=${Date.now()}`,
};
