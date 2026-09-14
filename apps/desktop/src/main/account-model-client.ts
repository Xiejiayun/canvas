import { parseGenerationInteractionResponse, type GenerationInteraction, type GenerationInteractionResponse } from "@societas/product-runtime/generation-interaction";
import { createGenerationFetch } from "@societas/product-runtime/generation-fetch";
import type { ArtifactEditInput } from "@societas/product-runtime/artifact-edit-input";
import type { ModelSettingsDraft, PublicModelSettings } from "./model-settings.js";
import { parseGenerationProgress, readGenerationResponse, type PrototypeGenerationProgress } from "../../../product/src/client/generation-progress.js";

export interface AccountModelSettings extends PublicModelSettings {
  version: number;
  verifiedAt: string;
  updatedAt: string;
}

export interface AccountPrototypeInput {
  intent: string;
  prototypeId: string;
  artifactKind: string;
  artifactEdit?: ArtifactEditInput;
}

export class CanvasAccountChangedError extends Error {
  constructor() {
    super("Canvas account changed. Reload model settings.");
    this.name = "CanvasAccountChangedError";
  }
}

interface AccountResponse {
  response: Response;
  actorId: string | undefined;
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
  readonly #currentActor: () => string | undefined;
  readonly #interactions = new Map<string, { actorId: string | undefined; interaction: GenerationInteraction }>();
  #connection: { actorId: string | undefined; settings: AccountModelSettings } | undefined;

  constructor(origin: string, accessToken: () => Promise<string>, fetchImpl: typeof fetch = fetch, currentActor: () => string | undefined = () => undefined) {
    this.#origin = normalizeCanvasAccountOrigin(origin);
    this.#accessToken = accessToken;
    this.#fetch = fetchImpl;
    this.#currentActor = currentActor;
  }

  #assertActor(actorId: string | undefined): void {
    if (this.#currentActor() !== actorId) throw new CanvasAccountChangedError();
  }

  #cachedConnection(): AccountModelSettings | undefined {
    if (this.#connection?.actorId !== this.#currentActor()) this.#connection = undefined;
    return this.#connection?.settings;
  }

  #response(request: AccountResponse): Response {
    this.#assertActor(request.actorId);
    return request.response;
  }

  async #body(request: AccountResponse, label: string): Promise<Record<string, unknown>> {
    let value: unknown;
    try { value = await request.response.json(); }
    finally { this.#assertActor(request.actorId); }
    return record(value, label);
  }

  async #request(path: string, init: RequestInit = {}, fetchImpl: typeof fetch = this.#fetch): Promise<AccountResponse> {
    const actorId = this.#currentActor();
    this.#cachedConnection();
    let token: string;
    try { token = await this.#accessToken(); }
    finally { this.#assertActor(actorId); }
    let response: Response;
    try {
      response = await fetchImpl(`${this.#origin}${path}`, {
        ...init,
        credentials: "omit",
        headers: { ...Object.fromEntries(new Headers(init.headers)), authorization: `Bearer ${token}` },
        redirect: "error",
        signal: init.signal === undefined ? AbortSignal.timeout(300_000) : init.signal,
      });
    } finally { this.#assertActor(actorId); }
    if (response.status === 401) throw new Error("Canvas account authentication expired. Sign in again.");
    return { response, actorId };
  }

  async getSettings(): Promise<AccountModelSettings | undefined> {
    const request = await this.#request("/api/account/model-connection");
    const response = this.#response(request);
    if (response.status === 404) {
      this.#connection = undefined;
      return undefined;
    }
    if (!response.ok) throw new Error(`Canvas account model connection failed with HTTP ${response.status}.`);
    const value = accountSettings((await this.#body(request, "Account model response"))["connection"]);
    this.#assertActor(request.actorId);
    this.#connection = { actorId: request.actorId, settings: value };
    return structuredClone(value);
  }

  async saveSettings(connection: ModelSettingsDraft): Promise<AccountModelSettings> {
    const request = await this.#request("/api/account/model-connection", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ expectedVersion: this.#cachedConnection()?.version ?? 0, connection }),
    });
    const response = this.#response(request);
    if (!response.ok) throw new Error(`Canvas account model connection save failed with HTTP ${response.status}.`);
    const value = accountSettings((await this.#body(request, "Account model response"))["connection"]);
    this.#assertActor(request.actorId);
    this.#connection = { actorId: request.actorId, settings: value };
    return structuredClone(value);
  }

  async testConnection(connection: ModelSettingsDraft): Promise<{ ok: true; models: string[]; message: string }> {
    const request = await this.#request("/api/account/model-connection/test", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ connection }),
    });
    const response = this.#response(request);
    if (!response.ok) throw new Error(`Canvas account model connection test failed with HTTP ${response.status}.`);
    const body = await this.#body(request, "Account model test response");
    this.#assertActor(request.actorId);
    if (body["ok"] !== true || !Array.isArray(body["models"]) || typeof body["message"] !== "string") {
      throw new Error("Account model test response is malformed.");
    }
    return { ok: true, models: body["models"].filter((value): value is string => typeof value === "string"), message: body["message"] };
  }

  async removeSettings(): Promise<void> {
    const actorId = this.#currentActor();
    const connection = this.#cachedConnection() ?? await this.getSettings();
    this.#assertActor(actorId);
    if (connection === undefined) return;
    const request = await this.#request("/api/account/model-connection", {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ expectedVersion: connection.version }),
    });
    const response = this.#response(request);
    if (response.status !== 204) throw new Error(`Canvas account model connection removal failed with HTTP ${response.status}.`);
    this.#connection = undefined;
  }

  async respondToGenerationInteraction(id: string, raw: GenerationInteractionResponse): Promise<void> {
    const pending = this.#interactions.get(id);
    if (pending === undefined) throw new Error("This generation request is no longer active.");
    this.#assertActor(pending.actorId);
    const response = parseGenerationInteractionResponse(raw, pending.interaction);
    const request = await this.#request(`/api/account/generation-interactions/${encodeURIComponent(id)}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(response) });
    this.#assertActor(pending.actorId);
    if (this.#response(request).status !== 204) throw new Error("The generation response could not be sent. The request may have expired.");
    this.#interactions.delete(id);
  }

  async generatePrototype(input: AccountPrototypeInput, onProgress?: (progress: PrototypeGenerationProgress) => void, signal?: AbortSignal, onInteraction?: (interaction: GenerationInteraction) => void): Promise<{ document: unknown; providerId: string; progress?: PrototypeGenerationProgress }> {
    const actorId = this.#currentActor();
    const generationFetch = createGenerationFetch(this.#fetch);
    try {
      const request = await this.#request("/api/account/model-connection/generate", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/x-ndjson" },
        body: JSON.stringify(input),
        signal: signal ?? null,
      }, generationFetch.fetch);
      const response = this.#response(request);
      let result: Awaited<ReturnType<typeof readGenerationResponse>>;
      const interactionIds = new Set<string>();
      try {
        result = await readGenerationResponse(response, (progress) => { this.#assertActor(request.actorId); onProgress?.(progress); }, onInteraction === undefined ? undefined : (interaction) => {
          this.#assertActor(request.actorId);
          interactionIds.add(interaction.id);
          this.#interactions.set(interaction.id, { actorId: request.actorId, interaction });
          onInteraction(interaction);
        });
      } finally {
        for (const id of interactionIds) this.#interactions.delete(id);
        this.#assertActor(request.actorId);
      }
      if (result.statusCode === 499) throw new Error("Generation was cancelled.");
      if (result.statusCode >= 400) throw new Error(`Canvas account prototype generation failed with HTTP ${result.statusCode}.`);
      const body = record(result.body, "Account prototype response");
      if (typeof body["providerId"] !== "string" || body["document"] === undefined) throw new Error("Account prototype response is malformed.");
      return { document: structuredClone(body["document"]), providerId: body["providerId"], ...(body["progress"] === undefined ? {} : { progress: parseGenerationProgress(body["progress"]) }) };
    } finally {
      try { await generationFetch.close(); }
      finally { this.#assertActor(actorId); }
    }
  }
}
