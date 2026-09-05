import type { ModelSettingsDraft, PublicModelSettings } from "./model-settings.js";

export interface AccountModelSettings extends PublicModelSettings {
  version: number;
  verifiedAt: string;
  updatedAt: string;
}

export interface AccountPrototypeInput {
  intent: string;
  prototypeId: string;
  artifactKind: string;
}

export function normalizeCanvasAccountOrigin(value: string): string {
  if (value.trim() === "") throw new Error("Canvas account server is not configured.");
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("Canvas account server must be an absolute URL.");
  }
  const loopback = url.protocol === "http:" && (url.hostname === "127.0.0.1" || url.hostname === "localhost" || url.hostname === "[::1]");
  if ((!loopback && url.protocol !== "https:") || url.username !== "" || url.password !== "" || (url.pathname !== "" && url.pathname !== "/") || url.search !== "" || url.hash !== "") {
    throw new Error("Canvas account server must use HTTPS or loopback HTTP without path, credentials, query, or fragment.");
  }
  return url.origin;
}

function record(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error(`${label} is invalid.`);
  return value as Record<string, unknown>;
}

function accountSettings(value: unknown): AccountModelSettings {
  const input = record(value, "Account model connection");
  const protocol = input["protocol"];
  if (protocol !== "openai-responses" && protocol !== "openai-chat-completions") throw new Error("Account model protocol is invalid.");
  if (!Number.isSafeInteger(input["version"]) || (input["version"] as number) < 1) throw new Error("Account model version is invalid.");
  if (typeof input["baseUrl"] !== "string" || typeof input["model"] !== "string" || !Number.isSafeInteger(input["timeoutMs"]) || typeof input["hasApiKey"] !== "boolean" || typeof input["verifiedAt"] !== "string" || typeof input["updatedAt"] !== "string") {
    throw new Error("Account model connection is malformed.");
  }
  return structuredClone(input) as unknown as AccountModelSettings;
}

export class AccountModelClient {
  readonly #origin: string;
  readonly #accessToken: () => Promise<string>;
  readonly #fetch: typeof fetch;
  #connection: AccountModelSettings | undefined;

  constructor(origin: string, accessToken: () => Promise<string>, fetchImpl: typeof fetch = fetch) {
    this.#origin = normalizeCanvasAccountOrigin(origin);
    this.#accessToken = accessToken;
    this.#fetch = fetchImpl;
  }

  async #request(path: string, init: RequestInit = {}): Promise<Response> {
    const token = await this.#accessToken();
    const response = await this.#fetch(`${this.#origin}${path}`, {
      ...init,
      headers: { ...Object.fromEntries(new Headers(init.headers)), authorization: `Bearer ${token}` },
      redirect: "error",
      signal: init.signal ?? AbortSignal.timeout(300_000),
    });
    if (response.status === 401) throw new Error("Canvas account authentication expired. Sign in again.");
    return response;
  }

  async getSettings(): Promise<AccountModelSettings | undefined> {
    const response = await this.#request("/api/account/model-connection");
    if (response.status === 404) {
      this.#connection = undefined;
      return undefined;
    }
    if (!response.ok) throw new Error(`Canvas account model connection failed with HTTP ${response.status}.`);
    const value = accountSettings(record(await response.json(), "Account model response")["connection"]);
    this.#connection = value;
    return structuredClone(value);
  }

  async saveSettings(connection: ModelSettingsDraft): Promise<AccountModelSettings> {
    const response = await this.#request("/api/account/model-connection", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ expectedVersion: this.#connection?.version ?? 0, connection }),
    });
    if (!response.ok) throw new Error(`Canvas account model connection save failed with HTTP ${response.status}.`);
    const value = accountSettings(record(await response.json(), "Account model response")["connection"]);
    this.#connection = value;
    return structuredClone(value);
  }

  async testConnection(connection: ModelSettingsDraft): Promise<{ ok: true; models: string[]; message: string }> {
    const response = await this.#request("/api/account/model-connection/test", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ connection }),
    });
    if (!response.ok) throw new Error(`Canvas account model connection test failed with HTTP ${response.status}.`);
    const body = record(await response.json(), "Account model test response");
    if (body["ok"] !== true || !Array.isArray(body["models"]) || typeof body["message"] !== "string") {
      throw new Error("Account model test response is malformed.");
    }
    return { ok: true, models: body["models"].filter((value): value is string => typeof value === "string"), message: body["message"] };
  }

  async removeSettings(): Promise<void> {
    const connection = this.#connection ?? await this.getSettings();
    if (connection === undefined) return;
    const response = await this.#request("/api/account/model-connection", {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ expectedVersion: connection.version }),
    });
    if (response.status !== 204) throw new Error(`Canvas account model connection removal failed with HTTP ${response.status}.`);
    this.#connection = undefined;
  }

  async generatePrototype(input: AccountPrototypeInput): Promise<{ document: unknown; providerId: string }> {
    const response = await this.#request("/api/account/model-connection/generate", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(input),
    });
    if (!response.ok) throw new Error(`Canvas account prototype generation failed with HTTP ${response.status}.`);
    const body = record(await response.json(), "Account prototype response");
    if (typeof body["providerId"] !== "string" || body["document"] === undefined) throw new Error("Account prototype response is malformed.");
    return { document: structuredClone(body["document"]), providerId: body["providerId"] };
  }
}
