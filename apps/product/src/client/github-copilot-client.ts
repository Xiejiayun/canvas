export interface GitHubCopilotConnection {
  version: number;
  authorized: boolean;
  githubUser?: { id: string; login: string };
  selected: boolean;
  model?: string;
  timeoutMs: number;
  verifiedAt?: string;
  updatedAt?: string;
}

export interface GitHubCopilotState {
  enabled: boolean;
  connection: GitHubCopilotConnection;
}

export interface GitHubCopilotDraft {
  model: string;
  timeoutMs: number;
}

export interface GitHubCopilotModel { id: string; name: string }

export interface GitHubCopilotApi {
  getConnection(): Promise<GitHubCopilotState>;
  startAuthorization(): Promise<string | void>;
  getModels(): Promise<GitHubCopilotModel[]>;
  testConnection(connection: GitHubCopilotDraft): Promise<{ ok: true; models: string[]; message: string }>;
  saveConnection(expectedVersion: number, connection: GitHubCopilotDraft): Promise<GitHubCopilotState>;
  disconnect(expectedVersion: number): Promise<void>;
  deactivate(): Promise<void>;
}

export type GitHubCopilotCallback = { connected: true } | { error: string } | { settings: true };

const SETTINGS_INTENT_KEY = "canvas.github-copilot.settings";
const SETTINGS_INTENT_TTL_MS = 30 * 60_000;

const CALLBACK_ERRORS: Record<string, string> = {
  access_denied: "GitHub authorization was cancelled. You can connect again when ready.",
  invalid_state: "The authorization request expired or could not be verified. Connect again.",
  session_expired: "Your Canvas session expired. Sign in to Canvas and connect again.",
  account_mismatch: "Your Canvas account changed during authorization. Connect again.",
  not_configured: "GitHub Copilot is not configured on this server yet.",
};

export function readGitHubCopilotCallback(url: URL, storage?: Pick<Storage, "getItem">, now = Date.now()): { callback?: GitHubCopilotCallback; cleanUrl: URL } {
  const cleanUrl = new URL(url);
  const error = cleanUrl.searchParams.get("copilotError");
  const connected = cleanUrl.searchParams.get("copilot") === "connected";
  let pendingSettings = false;
  try { const expiresAt = Number(storage?.getItem(SETTINGS_INTENT_KEY)); pendingSettings = expiresAt > now && expiresAt <= now + SETTINGS_INTENT_TTL_MS; } catch { /* Browsers can disable session storage. */ }
  const settings = cleanUrl.searchParams.get("copilotSettings") === "1" || pendingSettings;
  cleanUrl.searchParams.delete("copilot");
  cleanUrl.searchParams.delete("copilotError");
  cleanUrl.searchParams.delete("copilotSettings");
  return {
    cleanUrl,
    ...(error === null
      ? connected ? { callback: { connected: true as const } } : settings ? { callback: { settings: true as const } } : {}
      : { callback: { error: CALLBACK_ERRORS[error] ?? "GitHub authorization failed. Please connect again." } }),
  };
}

export function preserveGitHubCopilotSettingsIntent(storage: Pick<Storage, "setItem" | "removeItem">, pending: boolean, now = Date.now()): void {
  try {
    if (pending) storage.setItem(SETTINGS_INTENT_KEY, String(now + SETTINGS_INTENT_TTL_MS));
    else storage.removeItem(SETTINGS_INTENT_KEY);
  } catch { /* The URL still opens settings when storage is unavailable. */ }
}

export async function startGitHubCopilotAuthorization(api: GitHubCopilotApi, navigate: (url: string) => void, isCurrent = () => true): Promise<"redirected" | "external" | "stale"> {
  const url = await api.startAuthorization();
  if (!isCurrent()) return "stale";
  if (typeof url === "string") { navigate(url); return "redirected"; }
  return "external";
}

export function createGitHubCopilotRefresh(api: GitHubCopilotApi, callbacks: {
  onConnection(state: GitHubCopilotState): void;
  onModels(models: GitHubCopilotModel[], state: GitHubCopilotState): void;
}, now: () => number = Date.now) {
  let active = true;
  let pending = false;
  let lastRefresh = -Infinity;
  const refresh = async (): Promise<boolean> => {
    if (!active || pending) return false;
    pending = true;
    lastRefresh = now();
    try {
      const state = await api.getConnection();
      if (!active) return false;
      callbacks.onConnection(state);
      const models = state.enabled && state.connection.authorized ? await api.getModels() : [];
      if (!active) return false;
      callbacks.onModels(models, state);
      return true;
    } finally { pending = false; }
  };
  return {
    refresh,
    refreshOnFocus: () => now() - lastRefresh < 5_000 ? Promise.resolve(false) : refresh(),
    dispose() { active = false; },
  };
}

function responseError(body: unknown, status: number): Error {
  if (typeof body === "object" && body !== null && "error" in body) {
    const error = body.error;
    if (typeof error === "object" && error !== null && "message" in error && typeof error.message === "string") {
      return new Error(error.message);
    }
  }
  return new Error(`GitHub Copilot request failed (${status}).`);
}

export function createGitHubCopilotClient(fetchImpl: typeof fetch = fetch): GitHubCopilotApi {
  const request = async <T>(path: string, method = "GET", body?: unknown): Promise<T> => {
    const response = await fetchImpl(path, {
      method,
      credentials: "same-origin",
      cache: "no-store",
      ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    });
    if (response.status === 204 && response.ok) return undefined as T;
    const result: unknown = await response.json().catch(() => undefined);
    if (!response.ok) throw responseError(result, response.status);
    return result as T;
  };
  const base = "/api/account/github-copilot";
  return {
    getConnection: () => request<GitHubCopilotState>(base),
    async startAuthorization() {
      const { authorizationUrl } = await request<{ authorizationUrl: string }>("/api/auth/github-copilot/start", "POST", {});
      const url = new URL(authorizationUrl);
      if (url.origin !== "https://github.com" || url.pathname !== "/login/oauth/authorize" || url.username !== "" || url.password !== "") {
        throw new Error("The server returned an invalid GitHub authorization address.");
      }
      return url.href;
    },
    async getModels() { return (await request<{ models: GitHubCopilotModel[] }>(`${base}/models`)).models; },
    testConnection: (connection) => request(`${base}/test`, "POST", { connection }),
    saveConnection: (expectedVersion, connection) => request(base, "PUT", { expectedVersion, connection }),
    disconnect: (expectedVersion) => request(base, "DELETE", { expectedVersion }),
    deactivate: () => request(`${base}/deactivate`, "POST", {}),
  };
}
