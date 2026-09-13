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
  startAuthorization(): Promise<string>;
  getModels(): Promise<GitHubCopilotModel[]>;
  testConnection(connection: GitHubCopilotDraft): Promise<{ ok: true; models: string[]; message: string }>;
  saveConnection(expectedVersion: number, connection: GitHubCopilotDraft): Promise<GitHubCopilotState>;
  disconnect(expectedVersion: number): Promise<void>;
  deactivate(): Promise<void>;
}

export type GitHubCopilotCallback = { connected: true } | { error: string };

const CALLBACK_ERRORS: Record<string, string> = {
  access_denied: "GitHub authorization was cancelled. You can connect again when ready.",
  invalid_state: "The authorization request expired or could not be verified. Connect again.",
  session_expired: "Your Canvas session expired. Sign in to Canvas and connect again.",
  account_mismatch: "Your Canvas account changed during authorization. Connect again.",
  not_configured: "GitHub Copilot is not configured on this server yet.",
};

export function readGitHubCopilotCallback(url: URL): { callback?: GitHubCopilotCallback; cleanUrl: URL } {
  const cleanUrl = new URL(url);
  const error = cleanUrl.searchParams.get("copilotError");
  const connected = cleanUrl.searchParams.get("copilot") === "connected";
  cleanUrl.searchParams.delete("copilot");
  cleanUrl.searchParams.delete("copilotError");
  return {
    cleanUrl,
    ...(error === null
      ? connected ? { callback: { connected: true as const } } : {}
      : { callback: { error: CALLBACK_ERRORS[error] ?? "GitHub authorization failed. Please connect again." } }),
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
