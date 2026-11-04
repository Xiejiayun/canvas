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
  setAccountEnabled(enabled: boolean, actorId?: string): void;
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
  let accountActorId: string | undefined;
  let accountEpoch = 0;
  // A read taken before/during a write cannot restore an older cached version.
  // Write epochs also fence late receipts after a newer dialog saves or removes.
  let accountMutationEpoch = 0;
  let account: AccountModelSettings | undefined;
  const changedConnection = () => new Error("The model connection changed while this request was pending. Reopen settings to read its saved state.");
  const currentAccount = (reading = false) => {
    const epoch = accountEpoch;
    const mutationEpoch = accountMutationEpoch;
    return () => {
      if (epoch !== accountEpoch) throw new Error("The active account changed. Reopen model settings and try again.");
      if (reading && mutationEpoch !== accountMutationEpoch) throw changedConnection();
    };
  };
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
    setAccountEnabled(enabled, actorId) {
      const nextActorId = enabled ? actorId : undefined;
      if (accountEnabled !== enabled || accountActorId !== nextActorId) {
        accountEpoch += 1;
        account = undefined;
      }
      accountEnabled = enabled;
      accountActorId = nextActorId;
    },
    configured: () => accountEnabled ? account !== undefined : saved !== undefined && saved.model.trim() !== "" && saved.baseUrl.trim() !== "",
    generationConnection() {
      if (saved === undefined) throw new Error("Configure and save a model connection before generating.");
      return structuredClone(saved);
    },
    async getSettings() {
      if (accountEnabled) {
        const assertCurrent = currentAccount(true);
        const response = await accountRequest("/api/account/model-connection");
        const connection = response.status === 404 ? undefined : (await response.json() as { connection: AccountModelSettings }).connection;
        assertCurrent();
        account = connection;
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
      const assertCurrent = currentAccount(true);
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
      assertCurrent();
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
      const assertCurrent = currentAccount(true);
      const response = await accountRequest("/api/account/model-connection");
      const connection = response.status === 404 ? undefined : (await response.json() as { connection: AccountModelSettings }).connection;
      assertCurrent();
      account = connection;
      return structuredClone(account);
    },
    async saveAccountSettings(draft) {
      if (!accountEnabled) throw new Error("Sign in before saving a model connection to your account.");
      const assertCurrent = currentAccount();
      const mutationEpoch = ++accountMutationEpoch;
      const connection = resolvedDraft(draft);
      const response = await accountRequest("/api/account/model-connection", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ expectedVersion: account?.version ?? 0, connection }),
      });
      const savedAccount = (await response.json() as { connection: AccountModelSettings }).connection;
      assertCurrent();
      if (mutationEpoch !== accountMutationEpoch) throw changedConnection();
      account = savedAccount;
      accountMutationEpoch += 1;
      return structuredClone(account);
    },
    async removeAccountSettings() {
      if (!accountEnabled || account === undefined) return;
      const assertCurrent = currentAccount();
      const mutationEpoch = ++accountMutationEpoch;
      await accountRequest("/api/account/model-connection", {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ expectedVersion: account.version }),
      });
      assertCurrent();
      if (mutationEpoch !== accountMutationEpoch) throw changedConnection();
      account = undefined;
      accountMutationEpoch += 1;
    },
  };
}
