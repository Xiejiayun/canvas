import { isDiagramType, parseHtmlAppPurpose, type DemoGenerationKind } from "@societas/prototype-artifacts";
import { parseArtifactEditInput, type ArtifactEditInput } from "@societas/product-runtime/artifact-edit-input";
import type { GenerationInteraction, GenerationInteractionResponse } from "@societas/product-runtime/generation-interaction";
import { OpenAiPrototypeGenerationProvider, type PrototypeGenerationProgress } from "@societas/product-runtime/prototype-generation-provider";
import { generateRequestedArtifact, type HtmlAppInspector } from "@societas/product-runtime";
import { parsePrototypeGenerationImages, parsePrototypeGenerationImageReferences, type PrototypeGenerationImage, type PrototypeGenerationImageReference } from "@societas/product-runtime/generation-images";

import { normalizeModelSettings, type ModelSettingsDraft, type ModelSettingsStore, type PublicModelSettings } from "./model-settings.js";
import { AccountModelClient, CanvasAccountChangedError, type AccountModelSettings } from "./account-model-client.js";
import type { DesktopCopilotService } from "./desktop-copilot-service.js";

interface GeneratePrototypeInput {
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

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

function generationInput(value: unknown): GeneratePrototypeInput {
  const input = record(value);
  if (input === undefined) throw new Error("Prototype generation input must be an object.");
  if (Object.keys(input).some((key) => !["intent", "prototypeId", "artifactKind", "artifactEdit", "imageReferences", "referenceImages", "purpose"].includes(key))) throw new Error("Prototype generation input contains an unsupported field.");
  const intent = input["intent"];
  const prototypeId = input["prototypeId"];
  const artifactKind = input["artifactKind"];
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
  return { intent: intent.trim(), prototypeId, artifactKind, ...(purpose === undefined ? {} : { purpose }), ...(input["artifactEdit"] === undefined ? {} : { artifactEdit: parseArtifactEditInput(input["artifactEdit"], prototypeId, artifactKind) }),
    ...(imageReferences.length === 0 ? {} : { imageReferences }), ...(referenceImages.length === 0 ? {} : { referenceImages }) };
}

export class DesktopModelService {
  readonly #settings: ModelSettingsStore;
  readonly #fetch: typeof fetch;
  readonly #account: AccountModelClient | undefined;

  constructor(settings: ModelSettingsStore, fetchImpl: typeof fetch = fetch, account?: AccountModelClient, private readonly copilot?: DesktopCopilotService, private readonly htmlAppInspector?: HtmlAppInspector) {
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

  async generatePrototype(value: unknown, onProgress?: (progress: PrototypeGenerationProgress) => void, signal?: AbortSignal, onInteraction?: (interaction: GenerationInteraction) => void): Promise<{ document: unknown; providerId: string; progress?: PrototypeGenerationProgress }> {
    const input = generationInput(value);
    if (input.imageReferences?.length && !input.referenceImages?.length) throw new Error("Image data is unavailable for this generation. Reattach the images before generating.");
    if (this.#settings.usesAccountSource()) {
      if (this.#account === undefined) throw new Error("Canvas account server is not configured.");
      // Account generation also works on this local session. Its attachment IDs
      // are not durable Project revisions; send the validated image bytes.
      return this.#account.generatePrototype({ intent: input.intent, prototypeId: input.prototypeId, artifactKind: input.artifactKind,
        ...(input.purpose === undefined ? {} : { purpose: input.purpose }),
        ...(input.artifactEdit === undefined ? {} : { artifactEdit: input.artifactEdit }),
        ...(input.referenceImages === undefined ? {} : { referenceImages: input.referenceImages }) }, onProgress, signal, onInteraction);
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
    return generateRequestedArtifact(provider, {
      kind: input.artifactKind,
      prototypeId: input.prototypeId,
      intent: input.intent,
      ...(input.purpose === undefined ? {} : { purpose: input.purpose }),
      ...(input.artifactEdit === undefined ? {} : { artifactEdit: input.artifactEdit }),
      ...(input.referenceImages === undefined ? {} : { referenceImages: input.referenceImages }),
      now: new Date().toISOString(),
      onProgress,
      signal,
    });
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
