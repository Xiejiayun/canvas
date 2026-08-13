import { isDiagramType, type DemoGenerationKind } from "@societas/prototype-artifacts";
import { OpenAiPrototypeGenerationProvider } from "@societas/product-runtime/prototype-generation-provider";

import { normalizeModelSettings, type ModelSettingsDraft, type ModelSettingsStore, type PublicModelSettings } from "./model-settings.js";

interface GeneratePrototypeInput {
  intent: string;
  prototypeId: string;
  artifactKind: Exclude<DemoGenerationKind, "blank">;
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
  const intent = input["intent"];
  const prototypeId = input["prototypeId"];
  const artifactKind = input["artifactKind"];
  if (typeof intent !== "string" || intent.trim() === "" || intent.length > 20_000) {
    throw new Error("Prototype intent must be a non-empty string of at most 20000 characters.");
  }
  if (typeof prototypeId !== "string" || prototypeId.trim() === "" || prototypeId.length > 320) {
    throw new Error("Prototype id is invalid.");
  }
  if (artifactKind !== "mobile" && artifactKind !== "web" && artifactKind !== "diagram" && !isDiagramType(artifactKind)) {
    throw new Error("Requested artifact kind is unsupported.");
  }
  return { intent: intent.trim(), prototypeId, artifactKind };
}

export class DesktopModelService {
  readonly #settings: ModelSettingsStore;
  readonly #fetch: typeof fetch;

  constructor(settings: ModelSettingsStore, fetchImpl: typeof fetch = fetch) {
    this.#settings = settings;
    this.#fetch = fetchImpl;
  }

  async testConnection(value: unknown): Promise<ModelConnectionResult> {
    const draft = record(value);
    if (draft === undefined) throw new Error("Model connection settings must be an object.");
    const settings = normalizeModelSettings(draft, false);
    const apiKey = draft["clearApiKey"] === true
      ? undefined
      : typeof draft["apiKey"] === "string" && draft["apiKey"].trim() !== ""
      ? draft["apiKey"].trim()
      : this.#settings.apiKey(settings.baseUrl);
    const response = await this.#fetch(`${settings.baseUrl}/models`, {
      headers: apiKey === undefined ? {} : { authorization: `Bearer ${apiKey}` },
      signal: AbortSignal.timeout(Math.min(settings.timeoutMs, 30_000)),
    });
    if (!response.ok) throw new Error(`Model endpoint returned HTTP ${response.status}.`);
    const payload = record(await response.json());
    const values = Array.isArray(payload?.["data"]) ? payload["data"] : [];
    const models = [...new Set(values.flatMap((value) => {
      const id = record(value)?.["id"];
      return typeof id === "string" && id.trim() !== "" ? [id] : [];
    }))].slice(0, 200);
    return { ok: true, models, message: models.length === 0 ? "Connected. Enter the model ID manually." : `Connected. Found ${models.length} model${models.length === 1 ? "" : "s"}.` };
  }

  async generatePrototype(value: unknown): Promise<{ document: unknown; providerId: string }> {
    const input = generationInput(value);
    const settings = this.#settings.resolve();
    const provider = new OpenAiPrototypeGenerationProvider({
      baseUrl: settings.baseUrl,
      model: settings.model,
      timeoutMs: settings.timeoutMs,
      protocol: settings.protocol,
      ...(settings.apiKey === undefined ? {} : { apiKey: settings.apiKey }),
      providerId: `desktop:${settings.protocol}`,
      fetchImpl: this.#fetch,
    });
    return provider.generate({
      kind: input.artifactKind,
      prototypeId: input.prototypeId,
      intent: input.intent,
      now: new Date().toISOString(),
    });
  }

  getSettings(): PublicModelSettings {
    return this.#settings.get();
  }

  saveSettings(value: ModelSettingsDraft): PublicModelSettings {
    return this.#settings.save(value);
  }
}
