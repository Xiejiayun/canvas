import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { isDiagramType, parseHtmlAppPurpose, type DemoGenerationKind } from "@societas/prototype-artifacts";
import { parseArtifactEditInput, type ArtifactEditInput } from "@societas/product-runtime/artifact-edit-input";
import type { GenerationInteraction, GenerationInteractionResponse } from "@societas/product-runtime/generation-interaction";
import { OpenAiPrototypeGenerationProvider, type PrototypeGenerationProgress } from "@societas/product-runtime/prototype-generation-provider";
import { generateRequestedArtifact, parseAccountGenerationBinding, type AccountGenerationBinding, type HtmlAppInspector, type NativeGenerationInput } from "@societas/product-runtime";
import { parsePrototypeGenerationImages, parsePrototypeGenerationImageReferences, type PrototypeGenerationImage, type PrototypeGenerationImageReference } from "@societas/product-runtime/generation-images";
import { collectArtifactResourceRefs, readArtifactDocument } from "@societas/editable-artifact-contracts";
import type { ArtifactResourceRef } from "@societas/blob-store-contracts";
import type { LocalGeneratedArtifactResources } from "../shared/artifact-storage.js";
import type { LocalSessionStore } from "./local-session-store.js";

import { normalizeModelSettings, type ModelSettingsDraft, type ModelSettingsStore, type PublicModelSettings } from "./model-settings.js";
import { AccountModelClient, CanvasAccountChangedError, type AccountModelSettings } from "./account-model-client.js";
import type { DesktopCopilotService } from "./desktop-copilot-service.js";

export interface GeneratePrototypeInput {
  sessionId?: string;
  purpose?: "design" | "prototype";
  intent: string;
  prototypeId: string;
  artifactKind: Exclude<DemoGenerationKind, "blank"> | "poster" | "scene";
  artifactEdit?: ArtifactEditInput;
  imageReferences?: PrototypeGenerationImageReference[];
  referenceImages?: PrototypeGenerationImage[];
}

export interface ModelConnectionResult {
  ok: true;
  models: string[];
  message: string;
}

export type DesktopGenerationBinding =
  | { source: "local"; revision: string; connection: Omit<PublicModelSettings, "hasApiKey"> }
  | { source: "account"; revision: string; actorId: string; origin: string; connection: AccountGenerationBinding };

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

export function parseDesktopGenerationInput(value: unknown): GeneratePrototypeInput {
  const input = record(value);
  if (input === undefined) throw new Error("Prototype generation input must be an object.");
  if (Object.keys(input).some((key) => !["intent", "prototypeId", "artifactKind", "artifactEdit", "imageReferences", "referenceImages", "purpose", "sessionId"].includes(key))) throw new Error("Prototype generation input contains an unsupported field.");
  const intent = input["intent"];
  const prototypeId = input["prototypeId"];
  const artifactKind = input["artifactKind"];
  const sessionId = input["sessionId"];
  if (sessionId !== undefined && (typeof sessionId !== "string" || !sessionId.trim() || sessionId.length > 1024 || [...sessionId].some(character => character.charCodeAt(0) < 32))) throw new Error("Generation session id is invalid.");
  if (typeof intent !== "string" || intent.trim() === "" || intent.length > 20_000) {
    throw new Error("Prototype intent must be a non-empty string of at most 20000 characters.");
  }
  if (typeof prototypeId !== "string" || prototypeId.trim() === "" || prototypeId.length > 320) {
    throw new Error("Prototype id is invalid.");
  }
  if (artifactKind !== "mobile" && artifactKind !== "web" && artifactKind !== "diagram" && artifactKind !== "scene" && artifactKind !== "poster" && !isDiagramType(artifactKind)) {
    throw new Error("Requested artifact kind is unsupported.");
  }
  const imageReferences = parsePrototypeGenerationImageReferences(input["imageReferences"]);
  const referenceImages = parsePrototypeGenerationImages(input["referenceImages"]);
  const purpose = parseHtmlAppPurpose(input["purpose"]);
  if (imageReferences.length > 0 && referenceImages.length > 0 && (imageReferences.length !== referenceImages.length || imageReferences.some(reference => !referenceImages.some(image => image.revisionId === reference.revisionId && image.name === reference.name && image.role === reference.role)))) throw new Error("Image data must match the selected image references.");
  return { intent: intent.trim(), prototypeId, artifactKind, ...(sessionId === undefined ? {} : { sessionId: sessionId as string }), ...(purpose === undefined ? {} : { purpose }), ...(input["artifactEdit"] === undefined ? {} : { artifactEdit: parseArtifactEditInput(input["artifactEdit"], prototypeId, artifactKind) }),
    ...(imageReferences.length === 0 ? {} : { imageReferences }), ...(referenceImages.length === 0 ? {} : { referenceImages }) };
}

export class DesktopModelService {
  readonly #settings: ModelSettingsStore;
  readonly #fetch: typeof fetch;
  readonly #account: AccountModelClient | undefined;

  constructor(settings: ModelSettingsStore, fetchImpl: typeof fetch = fetch, account?: AccountModelClient, private readonly copilot?: DesktopCopilotService, private readonly htmlAppInspector?: HtmlAppInspector, private readonly nativeStorage?: Pick<LocalSessionStore, "read" | "artifacts">) {
    this.#settings = settings;
    this.#fetch = fetchImpl;
    this.#account = account;
  }

  async testConnection(value: unknown): Promise<ModelConnectionResult> {
    const draft = record(value);
    if (draft === undefined) throw new Error("Model connection settings must be an object.");
    const settings = normalizeModelSettings(draft, false);
    if (
      this.#settings.usesAccountSource()
      && this.#account !== undefined
      && draft["apiKey"] === undefined
      && draft["clearApiKey"] !== true
    ) {
      const account = await this.#account.getSettings();
      if (
        account !== undefined
        && account.protocol === settings.protocol
        && account.baseUrl === settings.baseUrl
        && account.model === settings.model
      ) return this.#account.testConnection(value as ModelSettingsDraft);
    }
    const apiKey = draft["clearApiKey"] === true
      ? undefined
      : typeof draft["apiKey"] === "string" && draft["apiKey"].trim() !== ""
      ? draft["apiKey"].trim()
      : this.#settings.apiKey(settings.baseUrl);
    const authorizationHeaders: Record<string, string> = apiKey === undefined ? {} : { authorization: `Bearer ${apiKey}` };
    const response = await this.#fetch(`${settings.baseUrl}/models`, {
      headers: authorizationHeaders,
      signal: AbortSignal.timeout(Math.min(settings.timeoutMs, 30_000)),
    });
    if (!response.ok) throw new Error(`Model endpoint returned HTTP ${response.status}.`);
    const payload = record(await response.json());
    const values = Array.isArray(payload?.["data"]) ? payload["data"] : [];
    const models = [...new Set(values.flatMap((value) => {
      const id = record(value)?.["id"];
      return typeof id === "string" && id.trim() !== "" ? [id] : [];
    }))].slice(0, 200);
    const model = settings.model || models[0];
    if (model === undefined) throw new Error("Model endpoint returned no models. Enter a model ID before testing generation.");
    const responsesProtocol = settings.protocol === "openai-responses";
    const generationResponse = await this.#fetch(`${settings.baseUrl}/${responsesProtocol ? "responses" : "chat/completions"}`, {
      method: "POST",
      headers: { ...authorizationHeaders, "content-type": "application/json" },
      body: JSON.stringify(responsesProtocol ? {
        model,
        input: "Reply with OK.",
        max_output_tokens: 32,
        store: false,
      } : {
        model,
        messages: [{ role: "user", content: "Reply with OK." }],
        max_tokens: 32,
      }),
      signal: AbortSignal.timeout(Math.min(settings.timeoutMs, 30_000)),
    });
    if (!generationResponse.ok) throw new Error(`Model generation endpoint returned HTTP ${generationResponse.status}.`);
    return {
      ok: true,
      models,
      message: `Connected. Verified ${settings.protocol === "openai-responses" ? "Responses API" : "Chat Completions"} generation with ${model}.`,
    };
  }

  async respondToGenerationInteraction(id: string, response: GenerationInteractionResponse): Promise<void> {
    if (this.#account === undefined) throw new Error("Canvas account server is not configured.");
    await this.#account.respondToGenerationInteraction(id, response);
  }

  async captureGenerationBinding(): Promise<DesktopGenerationBinding> {
    const revision = this.#settings.generationRevision();
    if (!this.#settings.usesAccountSource()) {
      return { source: "local", revision, connection: normalizeModelSettings(this.#settings.get()) };
    }
    const identity = this.#account?.generationIdentity();
    if (identity?.actorId === undefined) throw new Error("Sign in to the original Canvas account before preparing generation.");
    const copilot = await this.copilot?.readGenerationConnection();
    let connection: AccountGenerationBinding;
    if (copilot?.connection.selected) {
      const selected = copilot.connection;
      connection = parseAccountGenerationBinding({ source: "github-copilot", version: selected.version, model: selected.model, timeoutMs: selected.timeoutMs, updatedAt: selected.updatedAt });
    } else {
      if (this.#settings.usesCopilotSource()) throw new Error("The selected GitHub Copilot connection is unavailable.");
      const selected = await this.#account!.getSettings();
      if (selected === undefined) throw new Error("The selected account model connection is unavailable.");
      connection = parseAccountGenerationBinding({ source: "openai", version: selected.version, protocol: selected.protocol, baseUrl: selected.baseUrl, model: selected.model, timeoutMs: selected.timeoutMs, updatedAt: selected.updatedAt });
    }
    const binding: DesktopGenerationBinding = { source: "account", revision, origin: identity.origin, actorId: identity.actorId, connection };
    this.assertGenerationBinding(binding);
    return binding;
  }

  assertGenerationBinding(binding: DesktopGenerationBinding): void {
    if (this.#settings.generationRevision() !== binding.revision || this.#settings.usesAccountSource() !== (binding.source === "account")) throw new Error("The original model connection changed. Keep this request and start a separate generation to use another model.");
    if (binding.source === "account") {
      const current = this.#account?.generationIdentity();
      if (current?.actorId !== binding.actorId || current?.origin !== binding.origin) throw new CanvasAccountChangedError();
    } else {
      const current = normalizeModelSettings(this.#settings.get()), expected = binding.connection;
      if (current.baseUrl !== expected.baseUrl || current.model !== expected.model || current.protocol !== expected.protocol || current.timeoutMs !== expected.timeoutMs) throw new Error("The original local model connection changed.");
    }
  }

  async validateGenerationBinding(binding: DesktopGenerationBinding): Promise<void> {
    this.assertGenerationBinding(binding);
    const current = await this.captureGenerationBinding();
    if (!isDeepStrictEqual(current, binding)) throw new Error("The original model connection changed.");
    this.assertGenerationBinding(binding);
  }

  async generatePrototype(value: unknown, onProgress?: (progress: PrototypeGenerationProgress) => void, signal?: AbortSignal, onInteraction?: (interaction: GenerationInteraction) => void, binding?: DesktopGenerationBinding): Promise<{ document: unknown; providerId: string; progress?: PrototypeGenerationProgress } & LocalGeneratedArtifactResources> {
    const input = parseDesktopGenerationInput(value);
    if (binding !== undefined) this.assertGenerationBinding(binding);
    if (input.imageReferences?.length && !input.referenceImages?.length) throw new Error("Image data is unavailable for this generation. Reattach the images before generating.");
    const native = input.artifactKind === "scene" || input.artifactKind === "poster", sessionId = input.sessionId;
    const session = native && sessionId !== undefined ? this.nativeStorage?.read(sessionId) : undefined;
    if (native && session === undefined) throw new Error("Create and save the local Canvas session before generating native content.");
    const assertSession = () => {
      signal?.throwIfAborted();
      if (sessionId === undefined || session === undefined || this.nativeStorage?.read(sessionId)?.projectId !== session.projectId) throw new Error("The local generation session is no longer available.");
    };
    if (this.#settings.usesAccountSource()) {
      if (this.#account === undefined) throw new Error("Canvas account server is not configured.");
      // Account generation also works on this local session. Its attachment IDs
      // are not durable Project revisions; send the validated image bytes.
      const result = await this.#account.generatePrototype({ intent: input.intent, prototypeId: input.prototypeId, artifactKind: input.artifactKind,
        ...(binding?.source === "account" ? { expectedConnection: binding.connection } : {}),
        ...(input.purpose === undefined ? {} : { purpose: input.purpose }),
        ...(input.artifactEdit === undefined ? {} : { artifactEdit: input.artifactEdit }),
        ...(input.referenceImages === undefined ? {} : { referenceImages: input.referenceImages }) }, onProgress, signal, onInteraction);
      if (native) {
        assertSession();
        const document = readArtifactDocument(result.document);
        if (document.status !== "supported" || document.document.kind !== input.artifactKind || document.document.prototypeId !== input.prototypeId) throw new Error("The account model returned an invalid native document.");
        // The account endpoint does not transport immutable asset bytes or local
        // upload authority. A server hash or receipt must never become a local grant.
        if (collectArtifactResourceRefs(document.document).length > 0) throw new Error("This account-generated Scene or Poster contains media that cannot yet be transferred into Canvas Desktop. Use a local model connection for generated 3D assets, or create it in the web Canvas.");
        return { ...result, resourceSessionId: sessionId!, generatedResources: [] };
      }
      return result;
    }
    const settings = this.#settings.resolve();
    const provider = new OpenAiPrototypeGenerationProvider({
      baseUrl: settings.baseUrl,
      model: settings.model,
      timeoutMs: settings.timeoutMs,
      protocol: settings.protocol,
      ...(settings.apiKey === undefined ? {} : { apiKey: settings.apiKey }),
      providerId: `desktop:${settings.protocol}`,
      fetchImpl: this.#fetch,
      htmlAppInspector: this.htmlAppInspector,
    });
    const uploads = new Map<string, ArtifactResourceRef>();
    const resourcePorts: Pick<NativeGenerationInput, "stageResource" | "readResourceBinding"> = native ? {
      stageResource: async (resource, bytes) => {
        assertSession();
        const staged = this.nativeStorage!.artifacts.stageResource({ sessionId: sessionId!, uploadId: randomUUID(), resource, bytes });
        uploads.set(staged.uploadId, structuredClone(staged.resource));
        return { hash: staged.resource.hash, source: { kind: "upload", uploadId: staged.uploadId } };
      },
      readResourceBinding: async binding => {
        assertSession();
        const resource = binding.source.kind === "upload" ? uploads.get(binding.source.uploadId) : undefined;
        if (resource === undefined || resource.hash !== binding.hash || binding.source.kind !== "upload") throw new Error("Generation resource receipt does not belong to this local session.");
        const bytes = this.nativeStorage!.artifacts.readResource({ sessionId: sessionId!, resource, source: binding.source });
        return { resource: structuredClone(resource), bytes };
      },
    } : {};
    const result = await generateRequestedArtifact(provider, {
      kind: input.artifactKind,
      prototypeId: input.prototypeId,
      intent: input.intent,
      ...(input.purpose === undefined ? {} : { purpose: input.purpose }),
      ...(input.artifactEdit === undefined ? {} : { artifactEdit: input.artifactEdit }),
      ...(input.referenceImages === undefined ? {} : { referenceImages: input.referenceImages }),
      now: new Date().toISOString(),
      onProgress,
      signal,
      ...resourcePorts,
    });
    if (native) {
      assertSession();
      if (!("generatedResources" in result)) throw new Error("Native generation did not return its resource receipts.");
      const hashes = new Set(collectArtifactResourceRefs(result.document).map(resource => resource.hash));
      return { ...result, generatedResources: result.generatedResources.filter(item => hashes.has(item.resource.hash)), resourceSessionId: sessionId! };
    }
    return result;
  }

  async getSettings(): Promise<PublicModelSettings> {
    if (this.copilot !== undefined && (this.#settings.usesAccountSource() || this.#settings.get().model === "")) {
      try {
        const state = await this.copilot.getConnection();
        if (state.connection.selected || this.#settings.usesCopilotSource()) return this.#emptyOpenAiSettings();
      } catch (error) {
        if (error instanceof CanvasAccountChangedError) throw error;
        // A temporary outage must not silently switch a selected Copilot account to a local provider.
        if (this.#settings.usesCopilotSource()) return this.#emptyOpenAiSettings();
      }
    }
    if (this.#settings.usesAccountSource() && this.#account !== undefined) {
      try {
        const account = await this.#account.getSettings();
        if (account !== undefined) return account;
        this.#settings.setAccountSource(false);
      } catch (error) {
        if (error instanceof CanvasAccountChangedError) throw error;
        this.#settings.setAccountSource(false);
        return this.#settings.get();
      }
    }
    const local = this.#settings.get();
    if (local.model === "" && this.#account !== undefined) {
      try {
        const account = await this.#account.getSettings();
        if (account !== undefined) {
          this.#settings.setAccountSource(true);
          return account;
        }
      } catch (error) {
        if (error instanceof CanvasAccountChangedError) throw error;
        // A local connection remains usable while signed out or offline.
      }
    }
    return local;
  }

  saveSettings(value: ModelSettingsDraft): PublicModelSettings {
    return this.#settings.save(value);
  }

  #emptyOpenAiSettings(): PublicModelSettings {
    return { protocol: "openai-responses", baseUrl: "", model: "", timeoutMs: 180_000, hasApiKey: false };
  }

  async getAccountSettings(): Promise<AccountModelSettings | undefined> {
    return this.#account?.getSettings();
  }

  async saveAccountSettings(value: ModelSettingsDraft): Promise<AccountModelSettings> {
    if (this.#account === undefined) throw new Error("Canvas account server is not configured.");
    const saved = await this.#account.saveSettings(value);
    this.#settings.setAccountSource(true);
    return saved;
  }

  async removeAccountSettings(): Promise<void> {
    if (this.#account === undefined) throw new Error("Canvas account server is not configured.");
    await this.#account.removeSettings();
    this.#settings.setAccountSource(false);
  }
}
