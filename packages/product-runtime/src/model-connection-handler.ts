import {
  UserModelConnectionStoreError,
  type SaveUserModelConnectionInput,
  type StoredUserModelConnection,
} from "@societas/persistence-postgres";
import { isDiagramType, parseHtmlAppPurpose } from "@societas/prototype-artifacts";
import { isNativeGenerationKind } from "@societas/editable-artifact-contracts/metadata";
import { generateRequestedArtifact } from "./native-artifact-generation.js";
import { parseArtifactEditInput } from "./artifact-edit-input.js";

import type { ProductRequestIdentity } from "./google-auth-store.js";
import {
  ModelCredentialCipher,
  assertPublicModelEndpoint,
  modelCredentialAad,
  normalizeModelConnectionDraft,
  probeModelConnection,
  type ModelConnectionDraft,
  type ModelConnectionProbeResult,
  type PublicModelConnection,
  type ModelEndpointResolver,
} from "./model-connection.js";
import { OpenAiPrototypeGenerationProvider, type GenerationInteractionHandler, type PrototypeGenerationProgress, type PrototypeGenerationProvider } from "./prototype-generation-provider.js";
import { GenerationFailure, generationFailureDetails } from "./generation-failure.js";
import type { GitHubCopilotConnectionService } from "./github-copilot-connection.js";
import type { HtmlAppInspector } from "./html-app-inspector.js";
import { inspectedHtmlGenerationProvider } from "./html-generation-boundary.js";
import { parsePrototypeGenerationImages } from "./generation-images.js";
import { createStructuredWorkflowProviders, OpenAiWorkflowModel, type StructuredWorkflowProviders } from "./workflow-structured-provider.js";

export interface UserModelConnectionStorePort {
  get(tenantId: string, actorId: string): Promise<StoredUserModelConnection | undefined>;
  save(input: SaveUserModelConnectionInput): Promise<StoredUserModelConnection>;
  delete(tenantId: string, actorId: string, expectedVersion: number): Promise<void>;
}

/** Non-secret identity of the model selected when a Desktop request was retained. */
export type AccountGenerationBinding = {
  source: "github-copilot"; version: number; model: string; timeoutMs: number; updatedAt: string;
} | {
  source: "openai"; version: number; model: string; timeoutMs: number; updatedAt: string;
  protocol: "openai-chat-completions" | "openai-responses"; baseUrl: string;
};

export function parseAccountGenerationBinding(raw: unknown): AccountGenerationBinding {
  const value = closedBody(raw, ["source", "version", "model", "timeoutMs", "updatedAt", "protocol", "baseUrl"]);
  if ((value["source"] !== "openai" && value["source"] !== "github-copilot") || !Number.isSafeInteger(value["version"]) || Number(value["version"]) < 1
    || typeof value["model"] !== "string" || !value["model"].trim() || value["model"].length > 160
    || !Number.isSafeInteger(value["timeoutMs"]) || Number(value["timeoutMs"]) < 5000 || Number(value["timeoutMs"]) > 300000
    || typeof value["updatedAt"] !== "string" || !Number.isFinite(Date.parse(value["updatedAt"]))) throw new TypeError("The retained account model identity is invalid.");
  if (value["source"] === "openai") {
    // This identity does not grant endpoint access. providerFor applies the
    // runtime's endpoint policy to the actual saved connection before use.
    let connection;
    try {
      connection = normalizeModelConnectionDraft({ protocol: value["protocol"], baseUrl: value["baseUrl"], model: value["model"], timeoutMs: value["timeoutMs"] }, { requireModel: true, allowLoopbackHttp: true });
    } catch { throw new TypeError("The retained account model identity is invalid."); }
    return { source: "openai", version: Number(value["version"]), model: connection.model, timeoutMs: connection.timeoutMs, protocol: connection.protocol, baseUrl: connection.baseUrl, updatedAt: value["updatedAt"] };
  }
  if (value["protocol"] !== undefined || value["baseUrl"] !== undefined) throw new TypeError("Copilot model identity cannot contain an OpenAI endpoint.");
  return { source: "github-copilot", version: Number(value["version"]), model: value["model"], timeoutMs: Number(value["timeoutMs"]), updatedAt: value["updatedAt"] };
}

export interface UserModelConnectionServiceOptions {
  htmlAppInspector?: HtmlAppInspector;
  copilot?: Pick<GitHubCopilotConnectionService, "resolveProvider" | "resolveWorkflowModel" | "deactivate">;
  tenantId: string;
  cipher?: ModelCredentialCipher;
  allowLoopbackHttp: boolean;
  fetchImpl?: typeof fetch;
  now?: () => string;
  resolveHost?: ModelEndpointResolver;
}

function publicConnection(connection: StoredUserModelConnection): PublicModelConnection {
  return {
    version: connection.version,
    protocol: connection.protocol,
    baseUrl: connection.baseUrl,
    model: connection.model,
    timeoutMs: connection.timeoutMs,
    hasApiKey: connection.credentialEnvelope !== undefined,
    verifiedAt: connection.verifiedAt,
    updatedAt: connection.updatedAt,
  };
}

function aad(tenantId: string, actorId: string, connection: Pick<StoredUserModelConnection, "protocol" | "baseUrl">) {
  return modelCredentialAad({ tenantId, actorId, protocol: connection.protocol, baseUrl: connection.baseUrl });
}

export class UserModelConnectionService {
  readonly #store: UserModelConnectionStorePort;
  readonly #tenantId: string;
  readonly #cipher: ModelCredentialCipher | undefined;
  readonly #allowLoopbackHttp: boolean;
  readonly #fetch: typeof fetch;
  readonly #now: () => string;
  readonly #resolveHost: ModelEndpointResolver | undefined;
  readonly #copilot: UserModelConnectionServiceOptions["copilot"];
  readonly #htmlAppInspector: HtmlAppInspector | undefined;

  constructor(store: UserModelConnectionStorePort, options: UserModelConnectionServiceOptions) {
    this.#store = store;
    this.#tenantId = options.tenantId;
    this.#cipher = options.cipher;
    this.#allowLoopbackHttp = options.allowLoopbackHttp;
    this.#fetch = options.fetchImpl ?? fetch;
    this.#now = options.now ?? (() => new Date().toISOString());
    this.#resolveHost = options.resolveHost;
    this.#copilot = options.copilot;
    this.#htmlAppInspector = options.htmlAppInspector;
  }

  async get(actorId: string): Promise<PublicModelConnection | undefined> {
    const connection = await this.#store.get(this.#tenantId, actorId);
    return connection === undefined ? undefined : publicConnection(connection);
  }

  #decrypt(actorId: string, connection: StoredUserModelConnection): string | undefined {
    if (connection.credentialEnvelope === undefined) return undefined;
    if (this.#cipher === undefined) throw new Error("Account model credential encryption is unavailable.");
    return this.#cipher.decrypt(connection.credentialEnvelope, aad(this.#tenantId, actorId, connection));
  }

  async #candidate(actorId: string, raw: unknown, requireModel: boolean): Promise<{
    draft: ModelConnectionDraft;
    apiKey?: string;
  }> {
    const draft = normalizeModelConnectionDraft(raw, {
      requireModel,
      allowLoopbackHttp: this.#allowLoopbackHttp,
    });
    if (!this.#allowLoopbackHttp) await assertPublicModelEndpoint(draft.baseUrl, this.#resolveHost);
    const current = await this.#store.get(this.#tenantId, actorId);
    let apiKey = draft.apiKey;
    if (
      apiKey === undefined
      && draft.clearApiKey !== true
      && current !== undefined
      && current.protocol === draft.protocol
      && current.baseUrl === draft.baseUrl
    ) {
      apiKey = this.#decrypt(actorId, current);
    }
    return {
      draft,
      ...(apiKey === undefined ? {} : { apiKey }),
    };
  }

  async test(actorId: string, raw: unknown): Promise<ModelConnectionProbeResult> {
    const candidate = await this.#candidate(actorId, raw, false);
    return probeModelConnection({
      protocol: candidate.draft.protocol,
      baseUrl: candidate.draft.baseUrl,
      model: candidate.draft.model,
      timeoutMs: candidate.draft.timeoutMs,
      ...(candidate.apiKey === undefined ? {} : { apiKey: candidate.apiKey }),
    }, this.#fetch, { requirePublicAddress: !this.#allowLoopbackHttp });
  }

  async save(actorId: string, expectedVersion: number, raw: unknown): Promise<PublicModelConnection> {
    const candidate = await this.#candidate(actorId, raw, true);
    const verified = await probeModelConnection({
      protocol: candidate.draft.protocol,
      baseUrl: candidate.draft.baseUrl,
      model: candidate.draft.model,
      timeoutMs: candidate.draft.timeoutMs,
      ...(candidate.apiKey === undefined ? {} : { apiKey: candidate.apiKey }),
    }, this.#fetch, { requirePublicAddress: !this.#allowLoopbackHttp });
    let credentialEnvelope: Record<string, unknown> | undefined;
    if (candidate.apiKey !== undefined) {
      if (this.#cipher === undefined) throw new Error("Account model credential encryption is unavailable.");
      credentialEnvelope = this.#cipher.encrypt(candidate.apiKey, modelCredentialAad({
        tenantId: this.#tenantId,
        actorId,
        protocol: candidate.draft.protocol,
        baseUrl: candidate.draft.baseUrl,
      }));
    }
    const now = this.#now();
    const saved = await this.#store.save({
      tenantId: this.#tenantId,
      actorId,
      expectedVersion,
      protocol: candidate.draft.protocol,
      baseUrl: candidate.draft.baseUrl,
      model: verified.model,
      timeoutMs: candidate.draft.timeoutMs,
      ...(credentialEnvelope === undefined ? {} : { credentialEnvelope }),
      verifiedAt: now,
      updatedAt: now,
    });
    await this.#copilot?.deactivate(actorId);
    return publicConnection(saved);
  }

  async delete(actorId: string, expectedVersion: number): Promise<void> {
    await this.#store.delete(this.#tenantId, actorId, expectedVersion);
  }

  async workflowProvidersFor(actorId: string): Promise<StructuredWorkflowProviders> {
    const copilot = await this.#copilot?.resolveWorkflowModel(actorId);
    if (copilot) return createStructuredWorkflowProviders(copilot);
    const connection = await this.#store.get(this.#tenantId, actorId);
    if (!connection) throw new Error("Connect an account model before running this workflow.");
    if (!this.#allowLoopbackHttp) await assertPublicModelEndpoint(connection.baseUrl, this.#resolveHost);
    const identity = (value: StoredUserModelConnection) => JSON.stringify([value.version, value.protocol, value.baseUrl, value.model, value.timeoutMs, value.createdAt, value.updatedAt, value.verifiedAt, value.credentialEnvelope]);
    const pinned = identity(connection);
    const apiKey = this.#decrypt(actorId, connection);
    return createStructuredWorkflowProviders(new OpenAiWorkflowModel({
      protocol: connection.protocol, baseUrl: connection.baseUrl, model: connection.model, timeoutMs: connection.timeoutMs,
      ...(apiKey === undefined ? {} : { apiKey }), fetchImpl: this.#fetch, requirePublicAddress: !this.#allowLoopbackHttp,
      assertCurrent: async () => {
        const latest = await this.#store.get(this.#tenantId, actorId);
        if (!latest || identity(latest) !== pinned || await this.#copilot?.resolveWorkflowModel(actorId)) throw new Error("Your account model connection changed. Retry the workflow with the selected connection.");
      },
    }));
  }

  providerFor(actorId: string, expected?: AccountGenerationBinding): PrototypeGenerationProvider {
    const resolve = async (): Promise<PrototypeGenerationProvider> => {
      const copilot = await this.#copilot?.resolveProvider(actorId, expected?.source === "github-copilot" ? expected : undefined);
      if (copilot !== undefined) {
        if (expected?.source === "openai") throw new Error("The original account model selection changed.");
        return copilot;
      }
      if (expected?.source === "github-copilot") throw new Error("The original Copilot model is no longer selected.");
      const connection = await this.#store.get(this.#tenantId, actorId);
      if (connection === undefined) throw new Error("Model connection is required.");
      if (expected !== undefined && (connection.version !== expected.version || connection.model !== expected.model || connection.timeoutMs !== expected.timeoutMs || connection.updatedAt !== expected.updatedAt || connection.baseUrl !== expected.baseUrl || connection.protocol !== expected.protocol)) throw new Error("The original account model connection changed.");
      if (!this.#allowLoopbackHttp) await assertPublicModelEndpoint(connection.baseUrl, this.#resolveHost);
      const apiKey = this.#decrypt(actorId, connection);
      return new OpenAiPrototypeGenerationProvider({
        ...(this.#htmlAppInspector === undefined ? {} : { htmlAppInspector: this.#htmlAppInspector }),
        baseUrl: connection.baseUrl, model: connection.model, timeoutMs: connection.timeoutMs, protocol: connection.protocol, accountRevision: connection.version,
        ...(apiKey === undefined ? {} : { apiKey }), providerId: "account-model-connection", fetchImpl: this.#fetch,
        requirePublicAddress: !this.#allowLoopbackHttp,
      });
    };
    return inspectedHtmlGenerationProvider({
      id: "account-model-connection",
      generate: async input => (await resolve()).generate(input),
      sceneRouteKey: async () => {
        const provider = await resolve();
        return provider.sceneRouteKey?.() ?? provider.id;
      },
      planScene: async (input, onInteraction) => {
        const provider = await resolve();
        if (!provider.planScene) throw new Error("The selected account model does not support 3D planning.");
        return provider.planScene(input, onInteraction);
      },
      researchScene: async input => {
        const provider = await resolve();
        if (!provider.researchScene) throw new Error("The selected account model does not support reference search.");
        return provider.researchScene(input);
      },
      editNative: async input => {
        const provider = await resolve();
        if (provider.editNative === undefined) throw new Error("The selected account model does not support native editing.");
        return provider.editNative(input);
      },
      reviewNative: async input => {
        const provider = await resolve();
        if (provider.reviewNative === undefined) throw new Error("The selected account model does not support native image review.");
        return provider.reviewNative(input);
      },
    }, this.#htmlAppInspector);
  }

  async generate(actorId: string, raw: unknown, signal?: AbortSignal, onProgress?: (progress: PrototypeGenerationProgress) => void, onInteraction?: GenerationInteractionHandler) {
    const input = closedBody(raw, ["intent", "prototypeId", "artifactKind", "purpose", "artifactEdit", "referenceImages", "expectedConnection"]);
    const expected = input["expectedConnection"] === undefined ? undefined : parseAccountGenerationBinding(input["expectedConnection"]);
    const purpose = parseHtmlAppPurpose(input["purpose"]);
    const intent = input["intent"];
    const prototypeId = input["prototypeId"];
    const artifactKind = input["artifactKind"];
    if (typeof intent !== "string" || intent.trim() === "" || intent.length > 20_000) throw new TypeError("Prototype intent is invalid.");
    if (typeof prototypeId !== "string" || prototypeId.trim() === "" || prototypeId.length > 320) throw new TypeError("Prototype id is invalid.");
    if (artifactKind !== "mobile" && artifactKind !== "web" && artifactKind !== "diagram" && !isDiagramType(artifactKind) && !isNativeGenerationKind(artifactKind)) {
      throw new TypeError("Requested prototype kind is unsupported.");
    }
    const generationInput: Parameters<typeof generateRequestedArtifact>[1] = {
      ...(purpose === undefined ? {} : { purpose }),
      ...(input["referenceImages"] === undefined ? {} : { referenceImages: parsePrototypeGenerationImages(input["referenceImages"]) }),
      kind: artifactKind,
      prototypeId: prototypeId.trim(),
      intent: intent.trim(),
      now: this.#now(),
      ...(input["artifactEdit"] === undefined ? {} : { artifactEdit: parseArtifactEditInput(input["artifactEdit"], prototypeId.trim(), artifactKind) }),
      ...(signal === undefined ? {} : { signal }),
      ...(onProgress === undefined ? {} : { onProgress }),
      ...(onInteraction === undefined ? {} : { onInteraction }),
    };
    try { return await generateRequestedArtifact(this.providerFor(actorId, expected), generationInput); }
    catch (error) { throw error instanceof GenerationFailure ? error : new GenerationFailure("generation_provider_failed"); }
  }
}

interface RequestEnvelope {
  method: string;
  path: string;
  body?: unknown;
}

function envelope(raw: unknown): RequestEnvelope | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
  const value = raw as Record<string, unknown>;
  if (Reflect.ownKeys(value).some((key) => typeof key !== "string" || !["method", "path", "body"].includes(key))) return undefined;
  if (typeof value["method"] !== "string" || typeof value["path"] !== "string") return undefined;
  return {
    method: value["method"].toUpperCase(),
    path: value["path"],
    ...(value["body"] === undefined ? {} : { body: value["body"] }),
  };
}

function closedBody(raw: unknown, allowed: readonly string[]): Record<string, unknown> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new TypeError("Request body must be an object.");
  const body = raw as Record<string, unknown>;
  if (Reflect.ownKeys(body).some((key) => typeof key !== "string" || !allowed.includes(key))) {
    throw new TypeError("Request body contains an unsupported field.");
  }
  return body;
}

function expectedVersion(value: unknown, allowZero: boolean): number {
  if (!Number.isSafeInteger(value) || (value as number) < (allowZero ? 0 : 1)) {
    throw new TypeError(`expectedVersion must be a ${allowZero ? "non-negative" : "positive"} safe integer.`);
  }
  return value as number;
}

function response(statusCode: number, body: unknown) {
  return { statusCode, body, headers: { "cache-control": "no-store" } };
}

export function isUserModelConnectionRequest(raw: unknown): boolean {
  const request = envelope(raw);
  return request !== undefined && /^\/api\/account\/model-connection(?:\/(?:test|generate))?(?:\?|$)/u.test(request.path);
}

export function createUserModelConnectionHandler(service: UserModelConnectionService) {
  return async (raw: unknown, identity?: ProductRequestIdentity, signal?: AbortSignal, onProgress?: (progress: PrototypeGenerationProgress) => void, onInteraction?: GenerationInteractionHandler) => {
    const request = envelope(raw);
    if (request === undefined) return response(400, { rejection: { code: "invalid_request", message: "Request must be a closed HTTP envelope." } });
    if (identity === undefined) return response(401, { rejection: { code: "authentication_required", message: "Sign in to manage an account model connection." } });
    if (identity.authMethod !== "google") return response(404, { rejection: { code: "resource_not_found", message: "Resource not found." } });
    const pathname = request.path.split("?", 1)[0];
    try {
      if (pathname === "/api/account/model-connection" && request.method === "GET") {
        const connection = await service.get(identity.actorId);
        return connection === undefined
          ? response(404, { rejection: { code: "model_connection_not_found", message: "No account model connection is saved." } })
          : response(200, { connection });
      }
      if (pathname === "/api/account/model-connection/test" && request.method === "POST") {
        const body = closedBody(request.body, ["connection"]);
        return response(200, await service.test(identity.actorId, body["connection"]));
      }
      if (pathname === "/api/account/model-connection/generate" && request.method === "POST") {
        return response(200, await service.generate(identity.actorId, request.body, signal, onProgress, onInteraction));
      }
      if (pathname === "/api/account/model-connection" && request.method === "PUT") {
        const body = closedBody(request.body, ["expectedVersion", "connection"]);
        const connection = await service.save(identity.actorId, expectedVersion(body["expectedVersion"], true), body["connection"]);
        return response(200, { connection });
      }
      if (pathname === "/api/account/model-connection" && request.method === "DELETE") {
        const body = closedBody(request.body, ["expectedVersion"]);
        await service.delete(identity.actorId, expectedVersion(body["expectedVersion"], false));
        return response(204, undefined);
      }
      return response(405, { rejection: { code: "method_not_allowed", message: "Method not allowed." } });
    } catch (error) {
      if (request.method === "POST" && pathname === "/api/account/model-connection/generate" && !(error instanceof TypeError)) {
        const failure = generationFailureDetails(error);
        return response(502, { rejection: { code: failure.code, message: failure.message, ...(failure.diagnostic === undefined ? {} : { detail: failure.diagnostic }) } });
      }
      if (error instanceof UserModelConnectionStoreError) {
        const status = error.code === "missing_record" ? 404 : error.code === "conflicting_record" ? 409 : 400;
        return response(status, { rejection: { code: `model_connection_${error.code}`, message: error.message, ...(error.detail === undefined ? {} : { detail: error.detail }) } });
      }
      if (error instanceof TypeError) return response(400, { rejection: { code: "invalid_request", message: error.message } });
      if (error instanceof Error) return response(502, { rejection: { code: "model_connection_failed", message: error.message } });
      throw error;
    }
  };
}
