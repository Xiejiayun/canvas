import type {
  AccountModelSettings,
  DesktopModelConnectionResult,
  DesktopModelSettings,
  DesktopModelSettingsDraft,
  ModelConnectionApi,
} from "./desktop-runtime";

export interface BrowserModelConnectionClient extends ModelConnectionApi {
  configured(): boolean;
  generationConnection(): DesktopModelSettingsDraft;
  setAccountEnabled(enabled: boolean): void;
}

export async function saveModelConnection(
  models: ModelConnectionApi,
  draft: DesktopModelSettingsDraft,
  scope: "account" | "local",
  afterSave?: () => Promise<void>,
): Promise<DesktopModelSettings | AccountModelSettings> {
  if (scope === "account" && models.saveAccountSettings === undefined) throw new Error("Account model settings are unavailable.");
  const settings = scope === "account" ? await models.saveAccountSettings!(draft) : await models.saveSettings(draft);
  await afterSave?.();
  return settings;
}

const EMPTY_SETTINGS: DesktopModelSettings = {
  protocol: "openai-responses",
  baseUrl: "",
  model: "",
  timeoutMs: 180_000,
  hasApiKey: false,
};

function responseError(body: unknown, fallback: string): Error {
  if (typeof body === "object" && body !== null && !Array.isArray(body)) {
    const value = body as Record<string, unknown>;
    const error = value["error"];
    if (typeof error === "object" && error !== null && !Array.isArray(error)) {
      const message = (error as Record<string, unknown>)["message"];
      if (typeof message === "string") return new Error(message);
    }
    const rejection = value["rejection"];
    if (typeof rejection === "object" && rejection !== null && !Array.isArray(rejection)) {
      const message = (rejection as Record<string, unknown>)["message"];
      if (typeof message === "string") return new Error(message);
    }
  }
  return new Error(fallback);
}

export function createBrowserModelConnectionClient(fetchImpl: typeof fetch = fetch, options: { development?: boolean } = {}): BrowserModelConnectionClient {
  let saved: DesktopModelSettingsDraft | undefined;
  let accountEnabled = false;
  let account: AccountModelSettings | undefined;
  const accountRequest = async (path: string, init?: RequestInit): Promise<Response> => {
    const response = await fetchImpl(path, init);
    if (response.status === 404 && init === undefined) return response;
    if (!response.ok) {
      const body = await response.json().catch(() => undefined);
      throw responseError(body, `Account model connection request failed (${response.status}).`);
    }
    return response;
  };
  const resolvedDraft = (draft: DesktopModelSettingsDraft): DesktopModelSettingsDraft => {
    const apiKey = draft.apiKey?.trim() || (
      !accountEnabled && saved?.baseUrl === draft.baseUrl && saved.protocol === draft.protocol ? saved.apiKey : undefined
    );
    return {
      protocol: draft.protocol,
      baseUrl: draft.baseUrl,
      model: draft.model,
      timeoutMs: draft.timeoutMs,
      ...(apiKey === undefined ? {} : { apiKey }),
      ...(draft.clearApiKey === true ? { clearApiKey: true as const } : {}),
    };
  };
  return {
    setAccountEnabled(enabled) { accountEnabled = enabled; if (!enabled) account = undefined; },
    configured: () => accountEnabled ? account !== undefined : saved !== undefined && saved.model.trim() !== "" && saved.baseUrl.trim() !== "",
    generationConnection() {
      if (saved === undefined) throw new Error("Configure and save a model connection before generating.");
      return structuredClone(saved);
    },
    async getSettings() {
      if (accountEnabled) {
        const response = await accountRequest("/api/account/model-connection");
        account = response.status === 404 ? undefined : (await response.json() as { connection: AccountModelSettings }).connection;
        return structuredClone(account ?? EMPTY_SETTINGS);
      }
      if (saved === undefined) return structuredClone(EMPTY_SETTINGS);
      return {
        protocol: saved.protocol,
        baseUrl: saved.baseUrl,
        model: saved.model,
        timeoutMs: saved.timeoutMs,
        hasApiKey: saved.apiKey !== undefined,
      };
    },
    async testConnection(draft) {
      const connection = resolvedDraft(draft);
      const path = accountEnabled
        ? "/api/account/model-connection/test"
        : options.development === true
          ? "/api/dev/model-connection/test"
          : "/api/local/model-connection/test";
      const response = await fetchImpl(path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ connection }),
      });
      const body = await response.json() as DesktopModelConnectionResult | unknown;
      if (!response.ok) throw responseError(body, `Model connection test failed (${response.status}).`);
      return body as DesktopModelConnectionResult;
    },
    async saveSettings(draft) {
      const connection = resolvedDraft(draft);
      saved = {
        protocol: connection.protocol,
        baseUrl: connection.baseUrl.trim().replace(/\/$/u, ""),
        model: connection.model.trim(),
        timeoutMs: connection.timeoutMs,
        ...(connection.clearApiKey === true ? {} : connection.apiKey === undefined ? {} : { apiKey: connection.apiKey }),
      };
      return {
        protocol: saved.protocol,
        baseUrl: saved.baseUrl,
        model: saved.model,
        timeoutMs: saved.timeoutMs,
        hasApiKey: saved.apiKey !== undefined,
      };
    },
    async getAccountSettings() {
      if (!accountEnabled) return undefined;
      const response = await accountRequest("/api/account/model-connection");
      if (response.status === 404) {
        account = undefined;
        return undefined;
      }
      account = (await response.json() as { connection: AccountModelSettings }).connection;
      return structuredClone(account);
    },
    async saveAccountSettings(draft) {
      if (!accountEnabled) throw new Error("Sign in before saving a model connection to your account.");
      const connection = resolvedDraft(draft);
      const response = await accountRequest("/api/account/model-connection", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ expectedVersion: account?.version ?? 0, connection }),
      });
      account = (await response.json() as { connection: AccountModelSettings }).connection;
      return structuredClone(account);
    },
    async removeAccountSettings() {
      if (!accountEnabled || account === undefined) return;
      await accountRequest("/api/account/model-connection", {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ expectedVersion: account.version }),
      });
      account = undefined;
    },
  };
}
