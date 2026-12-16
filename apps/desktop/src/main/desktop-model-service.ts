import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { isDiagramType, parseHtmlAppPurpose, type DemoGenerationKind } from "@societas/prototype-artifacts";
import { parseArtifactEditInput, type ArtifactEditInput } from "@societas/product-runtime/artifact-edit-input";
import {
  parseGenerationInteractionRequest, parseGenerationInteractionResponse,
  type GenerationInteraction, type GenerationInteractionHandler, type GenerationInteractionRequest, type GenerationInteractionResponse,
} from "@societas/product-runtime/generation-interaction";
import { GenerationFailure } from "@societas/product-runtime/generation-failure";
import { OpenAiPrototypeGenerationProvider, type PrototypeGenerationProgress } from "@societas/product-runtime/prototype-generation-provider";
import {
  generateRequestedArtifact, nativeGenerationResources, parseAccountGenerationBinding,
  type AccountGenerationBinding, type HtmlAppInspector, type NativeGenerationInput,
} from "@societas/product-runtime";
import { parsePrototypeGenerationImages, parsePrototypeGenerationImageReferences, type PrototypeGenerationImage, type PrototypeGenerationImageReference } from "@societas/product-runtime/generation-images";
import {
  collectArtifactResourceRefs, parseArtifactPlacementMutation, parseNativeArtifactEditScope, readArtifactDocument,
  validateNativeEditScopeForDocument, validateScopedNativeArtifactEdit,
  type NativeArtifactEditScope,
} from "@societas/editable-artifact-contracts";
import type { ArtifactResourceRef } from "@societas/blob-store-contracts";
import type { LocalGeneratedArtifactResources, LocalNativeEditCommit, LocalNativeEditResult } from "../shared/artifact-storage.js";
import type { LocalNativeArtifacts } from "./local-native-artifacts.js";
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

export interface EditNativePrototypeInput {
  sessionId: string;
  artifactId: string;
  revisionId: string;
  intent: string;
  editScope: NativeArtifactEditScope;
  commit?: LocalNativeEditCommit;
}

export interface ModelConnectionResult {
  ok: true;
  models: string[];
  message: string;
}

export type DesktopGenerationBinding =
  | { source: "local"; revision: string; connection: Omit<PublicModelSettings, "hasApiKey"> }
  | { source: "account"; revision: string; actorId: string; origin: string; connection: AccountGenerationBinding };

type DesktopNativeStorage = Pick<LocalSessionStore, "read" | "artifacts"> & {
  nativeArtifacts?: Pick<LocalNativeArtifacts, "getRevision" | "mutate">;
};

interface PendingLocalInteraction {
  request: GenerationInteractionRequest;
  respond(response: GenerationInteractionResponse): void;
  reject(error: Error): void;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

function boundedId(value: unknown, label: string, maximum = 240): string {
  if (typeof value !== "string" || !value.trim() || value.length > maximum || [...value].some(character => character.charCodeAt(0) < 32)) {
    throw new Error(`${label} is invalid.`);
  }
  return value;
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

export function parseDesktopNativeEditInput(value: unknown): EditNativePrototypeInput {
  const input = record(value);
  if (input === undefined) throw new Error("Native edit input must be an object.");
  const allowed = ["sessionId", "artifactId", "revisionId", "intent", "goal", "scope", "pageId", "objectIds", "commit"];
  if (Object.keys(input).some(key => !allowed.includes(key))) throw new Error("Native edit input contains an unsupported field.");
  const sessionId = boundedId(input["sessionId"], "Native edit session id", 1024);
  const artifactId = boundedId(input["artifactId"], "Native edit artifact id");
  const revisionId = boundedId(input["revisionId"], "Native edit revision id");
  if (input["intent"] !== undefined && input["goal"] !== undefined && input["intent"] !== input["goal"]) {
    throw new Error("Native edit input cannot specify conflicting intent and goal fields.");
  }
  const rawIntent = input["intent"] ?? input["goal"];
  if (typeof rawIntent !== "string" || rawIntent.trim() === "" || rawIntent.length > 10_000) {
    throw new Error("Native edit intent must be a non-empty string of at most 10000 characters.");
  }
  const editScope = parseNativeArtifactEditScope({
    scope: input["scope"] ?? "document",
    pageId: input["pageId"] ?? "",
    objectIds: input["objectIds"] ?? [],
  });
  let commit: LocalNativeEditCommit | undefined;
  if (input["commit"] !== undefined) {
    const rawCommit = record(input["commit"]);
    if (rawCommit === undefined || Object.keys(rawCommit).some(key => !["mutationId", "clientTimestamp", "target", "keepPreviousPlacement"].includes(key))) {
      throw new Error("Native edit commit configuration is invalid.");
    }
    const target = record(rawCommit["target"]);
    if (target === undefined || Object.keys(target).some(key => !["placementId", "artifactId", "revisionId", "elementRevision"].includes(key))) {
      throw new Error("Native edit target is invalid.");
    }
    const placementId = boundedId(target["placementId"], "Native edit placement id");
    const targetArtifactId = boundedId(target["artifactId"], "Native edit target artifact id");
    const targetRevisionId = boundedId(target["revisionId"], "Native edit target revision id");
    const elementRevision = target["elementRevision"];
    if (!Number.isSafeInteger(elementRevision) || (elementRevision as number) < 1) {
      throw new Error("Native edit target element revision is invalid.");
    }
    if (targetArtifactId !== artifactId || targetRevisionId !== revisionId) {
      throw new Error("Native edit commit target must match the pinned artifact and revision.");
    }
    const mutationId = boundedId(rawCommit["mutationId"], "Native edit mutation id");
    const clientTimestamp = rawCommit["clientTimestamp"] === undefined ? undefined : boundedId(rawCommit["clientTimestamp"], "Native edit client timestamp", 64);
    let keepPreviousPlacement: LocalNativeEditCommit["keepPreviousPlacement"];
    if (rawCommit["keepPreviousPlacement"] !== undefined) {
      const parsed = parseArtifactPlacementMutation({
        operation: "place",
        mutationId,
        clientTimestamp: clientTimestamp ?? "1970-01-01T00:00:00.000Z",
        source: { artifactId, revisionId },
        placement: rawCommit["keepPreviousPlacement"],
      });
      if (parsed.operation !== "place") throw new Error("Native edit previous placement is invalid.");
      keepPreviousPlacement = parsed.placement;
    }
    commit = {
      mutationId,
      ...(clientTimestamp === undefined ? {} : { clientTimestamp }),
      target: { placementId, artifactId, revisionId, elementRevision: elementRevision as number },
      ...(keepPreviousPlacement === undefined ? {} : { keepPreviousPlacement }),
    };
  }
  return { sessionId, artifactId, revisionId, intent: rawIntent.trim(), editScope, ...(commit === undefined ? {} : { commit }) };
}

export class DesktopModelService {
  readonly #settings: ModelSettingsStore;
  readonly #fetch: typeof fetch;
  readonly #account: AccountModelClient | undefined;
  readonly #localInteractions = new Map<string, PendingLocalInteraction>();

  constructor(settings: ModelSettingsStore, fetchImpl: typeof fetch = fetch, account?: AccountModelClient, private readonly copilot?: DesktopCopilotService, private readonly htmlAppInspector?: HtmlAppInspector, private readonly nativeStorage?: DesktopNativeStorage) {
    this.#settings = settings;
    this.#fetch = fetchImpl;
    this.#account = account;
  }

  #openLocalInteractions(onInteraction: ((interaction: GenerationInteraction) => void) | undefined, signal?: AbortSignal): { handler?: GenerationInteractionHandler; close(): void } {
    if (onInteraction === undefined) return { close: () => {} };
    const ids = new Set<string>();
    let closed = false;
    const close = () => {
      if (closed) return;
      closed = true;
      signal?.removeEventListener("abort", close);
      for (const id of ids) {
        const pending = this.#localInteractions.get(id);
        this.#localInteractions.delete(id);
        pending?.reject(new Error("This generation request is no longer active."));
      }
      ids.clear();
    };
    signal?.addEventListener("abort", close, { once: true });
    if (signal?.aborted) close();
    const handler: GenerationInteractionHandler = async (rawRequest) => {
      signal?.throwIfAborted();
      if (closed) throw new Error("This generation request is no longer active.");
      if (ids.size >= 32 || this.#localInteractions.size >= 1000) throw new Error("Too many pending generation interactions.");
      const request = parseGenerationInteractionRequest(rawRequest);
      const id = randomUUID();
      const interaction: GenerationInteraction = { ...request, id };
      return new Promise<GenerationInteractionResponse>((resolve, reject) => {
        const clear = () => {
          ids.delete(id);
          this.#localInteractions.delete(id);
        };
        ids.add(id);
        this.#localInteractions.set(id, {
          request,
          respond: response => { clear(); resolve(response); },
          reject: error => { clear(); reject(error); },
        });
        try {
          onInteraction(interaction);
        } catch (error) {
          clear();
          reject(error instanceof Error ? error : new Error(String(error)));
        }
      });
    };
    return { handler, close };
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
    const local = this.#localInteractions.get(id);
    if (local !== undefined) {
      const validated = parseGenerationInteractionResponse(response, local.request);
      local.respond(validated);
      return;
    }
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
    const localInteractions = this.#openLocalInteractions(onInteraction, signal);
    try {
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
        ...(localInteractions.handler === undefined ? {} : { onInteraction: localInteractions.handler }),
        ...resourcePorts,
      });
      if (native) {
        assertSession();
        if (!("generatedResources" in result)) throw new Error("Native generation did not return its resource receipts.");
        const hashes = new Set(collectArtifactResourceRefs(result.document).map(resource => resource.hash));
        return { ...result, generatedResources: result.generatedResources.filter(item => hashes.has(item.resource.hash)), resourceSessionId: sessionId! };
      }
      return result;
    } finally {
      localInteractions.close();
    }
  }

  async editNativePrototype(
    value: unknown,
    onProgress?: (progress: PrototypeGenerationProgress) => void,
    signal?: AbortSignal,
    onInteraction?: (interaction: GenerationInteraction) => void,
    binding?: DesktopGenerationBinding,
  ): Promise<LocalNativeEditResult> {
    const input = parseDesktopNativeEditInput(value);
    if (binding !== undefined) this.assertGenerationBinding(binding);
    if (this.#settings.usesAccountSource()) {
      throw new Error("Desktop native AI editing requires a local model connection. Configure a local OpenAI-compatible model in Model Settings, or edit in the web Canvas.");
    }
    const session = this.nativeStorage?.read(input.sessionId);
    const nativeArtifacts = this.nativeStorage?.nativeArtifacts;
    if (session === undefined || nativeArtifacts === undefined) {
      throw new Error("Create and save the local Canvas session before editing native content.");
    }
    const assertSession = () => {
      signal?.throwIfAborted();
      const current = this.nativeStorage?.read(input.sessionId);
      if (current === undefined || current.projectId !== session.projectId || current.accountId !== session.accountId) {
        throw new Error("The local generation session is no longer available.");
      }
    };
    const pinned = nativeArtifacts.getRevision({ sessionId: input.sessionId, artifactId: input.artifactId, revisionId: input.revisionId });
    if (pinned.artifact.headRevisionId !== input.revisionId) {
      throw new Error("Native editing requires the current artifact head; fork historical revisions before editing.");
    }
    const readPinned = readArtifactDocument(pinned.revision.document);
    if (readPinned.status !== "supported" || (readPinned.document.kind !== "poster" && readPinned.document.kind !== "scene")) {
      throw new Error("Native AI editing supports Poster and 3D Scene documents.");
    }
    const baseDocument = readPinned.document;
    validateNativeEditScopeForDocument(baseDocument, input.editScope);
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
    const baseResources = new Map(collectArtifactResourceRefs(baseDocument).map(resource => [resource.hash, resource]));
    const stagedUploads = new Map<string, { resource: ArtifactResourceRef; uploadId: string }>();
    const progress: PrototypeGenerationProgress = {
      steps: [
        { id: "native-edit", label: baseDocument.kind === "scene" ? "应用三维场景编辑操作" : "应用海报编辑操作", status: "active" },
        { id: "native-validate", label: "校验编辑范围与资源完整性", status: "pending" },
        ...(input.commit === undefined ? [] : [{ id: "native-commit", label: "保存更新后的本机版本", status: "pending" as const }]),
      ],
      sources: [],
    };
    const publish = () => onProgress?.(structuredClone(progress));
    publish();
    const localInteractions = this.#openLocalInteractions(onInteraction, signal);
    try {
      const now = new Date().toISOString();
      const edit = await provider.editNative({
        document: structuredClone(baseDocument),
        editScope: input.editScope,
        intent: input.intent,
        now,
        ...(signal === undefined ? {} : { signal }),
        ...(localInteractions.handler === undefined ? {} : { onInteraction: localInteractions.handler }),
        stageResource: async (resource, bytes) => {
          assertSession();
          const staged = this.nativeStorage!.artifacts.stageResource({ sessionId: input.sessionId, uploadId: randomUUID(), resource, bytes });
          stagedUploads.set(staged.resource.hash, { resource: structuredClone(staged.resource), uploadId: staged.uploadId });
          return { hash: staged.resource.hash, source: { kind: "upload", uploadId: staged.uploadId } };
        },
        readResource: async resource => {
          assertSession();
          const staged = stagedUploads.get(resource.hash);
          if (staged !== undefined) {
            if (staged.resource.mediaType !== resource.mediaType || staged.resource.sizeBytes !== resource.sizeBytes) {
              throw new Error("Staged native resource metadata does not match.");
            }
            return this.nativeStorage!.artifacts.readResource({ sessionId: input.sessionId, resource: staged.resource, source: { kind: "upload", uploadId: staged.uploadId } });
          }
          const inherited = baseResources.get(resource.hash);
          if (inherited === undefined || inherited.mediaType !== resource.mediaType || inherited.sizeBytes !== resource.sizeBytes) {
            throw new Error("Requested resource does not belong to the pinned native revision.");
          }
          return this.nativeStorage!.artifacts.readResource({
            sessionId: input.sessionId,
            resource: inherited,
            source: { kind: "revision", artifactId: input.artifactId, revisionId: input.revisionId },
          });
        },
      });
      assertSession();
      progress.steps[0]!.status = "complete";
      progress.steps[1]!.status = "active";
      publish();
      const generatedResources = edit.generatedResources ?? [];
      const validated = validateScopedNativeArtifactEdit(baseDocument, edit.document, input.editScope, {
        admittedResources: generatedResources.map(item => item.resource),
      });
      const resources = nativeGenerationResources(
        validated,
        { revisionId: input.revisionId, contentHash: pinned.revision.contentHash, document: baseDocument },
        generatedResources,
      );
      progress.steps[1]!.status = "complete";
      let mutationResult: LocalNativeEditResult["mutationResult"];
      if (input.commit !== undefined) {
        progress.steps[2]!.status = "active";
        publish();
        assertSession();
        mutationResult = await nativeArtifacts.mutate({
          sessionId: input.sessionId,
          mutation: {
            operation: "save",
            mutationId: input.commit.mutationId,
            clientTimestamp: input.commit.clientTimestamp ?? now,
            target: input.commit.target,
            expectedHeadRevisionId: input.revisionId,
            document: validated,
            resources,
            ...(input.commit.keepPreviousPlacement === undefined ? {} : { keepPreviousPlacement: input.commit.keepPreviousPlacement }),
          },
        });
        progress.steps[2]!.status = "complete";
      }
      publish();
      const retainedHashes = new Set(collectArtifactResourceRefs(validated).map(ref => ref.hash));
      const usedGenerated = generatedResources.filter(item => retainedHashes.has(item.resource.hash));
      return {
        summary: edit.summary,
        providerId: edit.providerId,
        document: validated,
        resources,
        resourceSessionId: input.sessionId,
        generatedResources: usedGenerated,
        ...(mutationResult === undefined ? {} : { mutationResult }),
      };
    } catch (error) {
      const active = progress.steps.find(step => step.status === "active");
      if (active !== undefined) active.status = "failed";
      publish();
      if (error instanceof GenerationFailure) throw error;
      throw error;
    } finally {
      localInteractions.close();
    }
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
