import { isDeepStrictEqual } from "node:util";
import type { GenerationInteraction } from "@societas/product-runtime/generation-interaction";
import type { PrototypeGenerationProgress } from "@societas/product-runtime/prototype-generation-provider";
import type { LocalSessionStore } from "./local-session-store.js";
import { DesktopModelService, parseDesktopGenerationInput, type DesktopGenerationBinding } from "./desktop-model-service.js";
import { createDesktopGenerationRecovery, desktopGenerationActorId, type DesktopGenerationRecord, type DesktopGenerationScope } from "./desktop-generation-journal.js";
import type { DesktopGenerationPresentation } from "../shared/generation-recovery.js";
import { desktopGenerationBase, projectDesktopGenerationDelivery } from "./desktop-generation-delivery.js";

interface GenerationCallbacks {
  onProgress?: (progress: PrototypeGenerationProgress) => void;
  onInteraction?: (interaction: GenerationInteraction) => void;
  signal?: AbortSignal;
}
function envelope(value: unknown, keys: string[], optional: string[] = []): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value) || Object.keys(value).some(key => !keys.includes(key) && !optional.includes(key)) || keys.some(key => !Object.hasOwn(value, key))) throw new Error("Local generation request has missing or unsupported fields.");
  return value as Record<string, unknown>;
}
function identity(value: unknown): string {
  if (typeof value !== "string" || !value.trim() || value.length > 160 || [...value].some(character => character.charCodeAt(0) < 32)) throw new Error("Local generation identity is invalid.");
  return value;
}
const operationKey = (scope: DesktopGenerationScope, id: string) => JSON.stringify([scope.sessionId, scope.projectId, scope.actorId, id]);
function presentation(raw: unknown, generation: ReturnType<typeof parseDesktopGenerationInput>): DesktopGenerationPresentation | undefined {
  if (raw === undefined) return undefined;
  const value = envelope(raw, ["surface", "request"]);
  if (value["surface"] !== "home" && value["surface"] !== "canvas") throw new Error("The original generation surface is invalid.");
  const shared = ["desktopSessionId", "desktopSubmissionId", "desktopExpectedAccountId", "purpose", "referenceImages", "imageReferences", "artifactKind", "placeholderId", "anchor"];
  const fields = value["surface"] === "home" ? ["intent", "preset", "referenceScenario", "customOutput", "customSize", "diagramType"]
    : ["prompt", "scope", "currentPrototype", "pageId", "selectedNodeIds", "contextRevisionId", "artifactReferences", "createVariant", "modelId", "variantBaseRevisionId"];
  const request = envelope(value["request"], ["desktopSessionId", "placeholderId", "anchor", value["surface"] === "home" ? "intent" : "prompt"], [...shared, ...fields]);
  const prompt = request[value["surface"] === "home" ? "intent" : "prompt"];
  const anchor = envelope(request["anchor"], ["x", "y"]);
  if (request["desktopSessionId"] !== generation.sessionId || typeof prompt !== "string" || prompt.trim() !== generation.intent || !Number.isFinite(anchor["x"]) || !Number.isFinite(anchor["y"])) throw new Error("The saved presentation does not match the original generation.");
  identity(request["placeholderId"]);
  desktopGenerationBase(generation, { surface: value["surface"], request });
  return structuredClone({ surface: value["surface"], request });
}

/** Main-process boundary. The renderer supplies no actor, project or model grant. */
export class DesktopGenerationController {
  readonly #runner;
  readonly #callbacks = new Map<string, GenerationCallbacks>();

  constructor(private readonly sessions: LocalSessionStore, private readonly models: DesktopModelService, private readonly currentAccount: () => string | undefined) {
    this.#runner = createDesktopGenerationRecovery(sessions.generationJournal, {
      authorize: scope => this.#assertScope(scope),
      validateExecution: async (raw, request) => {
        const input = this.#retainedInput(raw);
        const signal = this.#callbacks.get(operationKey(request.scope, request.id))?.signal;
        signal?.throwIfAborted();
        await models.validateGenerationBinding(input.model);
        signal?.throwIfAborted();
      },
      generate: async (raw, request) => {
        const input = this.#retainedInput(raw), callbacks = this.#callbacks.get(operationKey(request.scope, request.id));
        callbacks?.signal?.throwIfAborted();
        return models.generatePrototype(input.generation,
          callbacks?.onProgress === undefined ? undefined : progress => { this.#assertScope(request.scope); callbacks.onProgress!(progress); },
          callbacks?.signal,
          callbacks?.onInteraction === undefined ? undefined : interaction => { this.#assertScope(request.scope); callbacks.onInteraction!(interaction); }, input.model);
      },
    });
  }

  #scope(sessionId: string): DesktopGenerationScope {
    const session = this.sessions.read(sessionId);
    if (session === undefined) throw new Error("Create and save the original local Canvas before retaining generation.");
    const account = this.currentAccount();
    if (account !== undefined && session.accountId !== account) throw new Error("This Canvas belongs to another account.");
    // Match native local-review ownership: anonymous records remain local after
    // session adoption, and become accessible again when the user signs out.
    const actorId = desktopGenerationActorId(account);
    return { sessionId, projectId: session.projectId, actorId };
  }

  #assertScope(scope: DesktopGenerationScope): void {
    if (!isDeepStrictEqual(this.#scope(scope.sessionId), scope)) throw new Error("The original local Canvas account changed.");
  }

  #retainedInput(raw: unknown) {
    const input = envelope(raw, ["generation", "model"], ["presentation"]);
    const generation = parseDesktopGenerationInput(input["generation"]);
    if (!generation.sessionId) throw new Error("The retained generation has no original local Canvas.");
    // Only prepare() creates this field, from the trusted model service. The
    // journal verifies its bytes before any read; the service rechecks the binding.
    const model = input["model"] as DesktopGenerationBinding;
    if (typeof model !== "object" || model === null || !["local", "account"].includes(model.source)) throw new Error("The retained model binding is invalid.");
    return { generation, model, presentation: presentation(input["presentation"], generation) };
  }

  async prepare(raw: unknown): Promise<DesktopGenerationRecord> {
    const input = envelope(raw, ["submissionId", "generation"], ["presentation", "expectedAccountId"]), id = identity(input["submissionId"]);
    if (Object.hasOwn(input, "expectedAccountId") && input["expectedAccountId"] !== (this.currentAccount() ?? null)) throw new Error("The original generation account changed before preparation.");
    const generation = structuredClone(parseDesktopGenerationInput(input["generation"]));
    const scope = this.#scope(identity(generation.sessionId));
    const originalPresentation = presentation(input["presentation"], generation);
    if (generation.imageReferences?.length && !generation.referenceImages?.length) throw new Error("Image data is unavailable. Reattach the images before preparing generation.");
    const existing = this.sessions.generationJournal.read(scope, id);
    if (existing !== undefined) {
      const retained = this.#retainedInput(existing.input);
      if (!isDeepStrictEqual(retained.generation, generation) || !isDeepStrictEqual(retained.presentation, originalPresentation)) throw new Error("This submission already belongs to different input.");
      return existing;
    }
    const model = await this.models.captureGenerationBinding();
    this.#assertScope(scope);
    this.models.assertGenerationBinding(model);
    return this.sessions.generationJournal.prepare({ id, scope, input: { generation, model, ...(originalPresentation === undefined ? {} : { presentation: originalPresentation }) } });
  }

  list(raw: unknown): { records: DesktopGenerationRecord[]; unreadable: number } {
    const input = envelope(raw, ["sessionId"]), scope = this.#scope(identity(input["sessionId"]));
    const listed = this.sessions.generationJournal.list(scope);
    const records: DesktopGenerationRecord[] = []; let unreadable = listed.unreadable;
    for (const record of listed.records) {
      try { this.#retainedInput(record.input); records.push(record); }
      catch { unreadable++; }
    }
    return { records, unreadable };
  }

  read(raw: unknown): DesktopGenerationRecord {
    const input = envelope(raw, ["sessionId", "submissionId"]), scope = this.#scope(identity(input["sessionId"]));
    const record = this.sessions.generationJournal.read(scope, identity(input["submissionId"]));
    if (record === undefined) throw new Error("The original retained generation is unavailable for this account.");
    if (this.#retainedInput(record.input).generation.sessionId !== scope.sessionId) throw new Error("The retained generation targets a different local Canvas.");
    return record;
  }

  async resume(raw: unknown, callbacks: GenerationCallbacks = {}) {
    callbacks.signal?.throwIfAborted();
    const record = this.read(raw), key = operationKey(record.scope, record.id);
    // The original invocation owns progress, questions and cancellation. A second
    // activation can observe its result but cannot take over its interaction grant.
    const owner = !this.#callbacks.has(key);
    if (owner) this.#callbacks.set(key, callbacks);
    try {
      const result = await this.#runner.resume(record);
      this.#assertScope(record.scope);
      callbacks.signal?.throwIfAborted();
      return result;
    } finally { if (owner) this.#callbacks.delete(key); }
  }

  async deliver(raw: unknown) {
    const input = envelope(raw, ["sessionId", "submissionId", "expectedLocalRevision"], ["resolution"]);
    if (input["resolution"] !== undefined && input["resolution"] !== "original" && input["resolution"] !== "copy") throw new Error("The generation delivery resolution is invalid.");
    const record = this.read({ sessionId: input["sessionId"], submissionId: input["submissionId"] });
    const delivery = { scope: record.scope, submissionId: record.id, expectedAccountId: this.currentAccount() ?? null, expectedLocalRevision: input["expectedLocalRevision"] as number };
    if (record.delivery !== undefined) return this.sessions.deliverGeneration(delivery, () => { throw new Error("A delivered generation must not be merged again."); });
    const projection = projectDesktopGenerationDelivery(record, input["resolution"] === "copy" ? "copy" : "original");
    const result = projection.nativeMutation === undefined ? this.sessions.deliverGeneration(delivery, projection.merge)
      : await this.sessions.deliverNativeGeneration(delivery, projection.nativeMutation, projection.stripPlaceholder, projection.conversations);
    this.#assertScope(record.scope);
    return result;
  }

  async prepareNewAttempt(raw: unknown) {
    const input = envelope(raw, ["sessionId", "submissionId", "newSubmissionId"]);
    const original = this.read({ sessionId: input["sessionId"], submissionId: input["submissionId"] });
    const retained = this.#retainedInput(original.input), id = identity(input["newSubmissionId"]);
    if (id === original.id || retained.presentation === undefined) throw new Error("A new attempt requires its own identity and the complete original request.");
    const generation = { ...retained.generation, ...(retained.generation.artifactEdit === undefined ? { prototypeId: id } : {}) };
    const request = { ...retained.presentation.request, desktopSubmissionId: id, placeholderId: id, desktopExpectedAccountId: this.currentAccount() ?? null };
    return this.prepare({ submissionId: id, generation, presentation: { ...retained.presentation, request }, expectedAccountId: this.currentAccount() ?? null });
  }
}
