import { randomUUID } from "node:crypto";
import { parseGenerationInteractionRequest, parseGenerationInteractionResponse, type GenerationInteraction, type GenerationInteractionHandler, type GenerationInteractionResponse } from "./generation-interaction.js";

interface PendingInteraction {
  actorId: string;
  taskId?: string;
  interaction: GenerationInteraction;
  respond(response: GenerationInteractionResponse): void;
  reject(error: Error): void;
}
export interface GenerationTaskScope {
  onInteraction: GenerationInteractionHandler;
  signal: AbortSignal;
  close(): void;
}

function identity(value: string, label: string): void {
  if (!value || value.length > 240 || value.trim() !== value || /[\r\n]/u.test(value)) throw new Error(`Invalid interaction ${label}.`);
}

/** One broker per runtime composition. Dialogs are actor-owned and intentionally ephemeral. */
export class GenerationInteractionBroker {
  readonly #pending = new Map<string, PendingInteraction>();
  readonly #tasks = new Map<string, GenerationTaskScope>();
  readonly #scopeClosers = new Set<() => void>();
  #closed = false;

  open(actorId: string, signal: AbortSignal, expiresAt: number | undefined, publish: (interaction: GenerationInteraction) => void, cancel: () => void, taskId?: string): { onInteraction: GenerationInteractionHandler; readonly hasPending: boolean; close(): void } {
    identity(actorId, "actor");
    if (taskId !== undefined) identity(taskId, "task");
    if (expiresAt !== undefined && !Number.isSafeInteger(expiresAt)) throw new Error("Invalid interaction expiry.");
    const ids = new Set<string>();
    let closed = false;
    const close = () => {
      if (closed) return;
      closed = true; signal.removeEventListener("abort", close); this.#scopeClosers.delete(shutdown);
      for (const id of ids) this.#pending.get(id)?.reject(new Error("Generation interaction is no longer active."));
      ids.clear();
    };
    const shutdown = () => { try { cancel(); } finally { close(); } };
    this.#scopeClosers.add(shutdown); signal.addEventListener("abort", close, { once: true });
    if (signal.aborted || this.#closed) close();
    return {
      close,
      get hasPending() { return ids.size > 0; },
      onInteraction: async (raw) => {
        if (closed || this.#closed || signal.aborted || (expiresAt !== undefined && Date.now() >= expiresAt)) throw new Error("Generation interaction has expired.");
        if (ids.size >= 32 || this.#pending.size >= 1000) throw new Error("Too many pending generation interactions.");
        const interaction: GenerationInteraction = { ...parseGenerationInteractionRequest(raw), id: randomUUID(), ...(expiresAt === undefined ? {} : { expiresAt: new Date(expiresAt).toISOString() }) };
        return new Promise<GenerationInteractionResponse>((resolve, reject) => {
          const clear = () => { clearTimeout(timer); ids.delete(interaction.id); this.#pending.delete(interaction.id); };
          const timer = expiresAt === undefined ? undefined : setTimeout(() => { clear(); reject(new Error("Generation interaction expired without a response.")); cancel(); }, Math.max(1, Math.min(2147483647, expiresAt - Date.now())));
          ids.add(interaction.id);
          this.#pending.set(interaction.id, { actorId, ...(taskId === undefined ? {} : { taskId }), interaction,
            respond: (response) => { clear(); resolve(response); if (response.kind === "cancel") cancel(); },
            reject: (error) => { clear(); reject(error); },
          });
          try { publish(interaction); } catch (error) { clear(); reject(error); }
        });
      },
    };
  }

  createTaskScope(options: { actorId: string; taskId: string; signal?: AbortSignal; expiresAt?: number }): GenerationTaskScope {
    identity(options.actorId, "actor"); identity(options.taskId, "task");
    if (this.#closed) throw new Error("Generation interactions are closed.");
    const expiresAt = options.expiresAt;
    if (expiresAt !== undefined && !Number.isSafeInteger(expiresAt)) throw new Error("Invalid interaction expiry.");
    const key = JSON.stringify([options.actorId, options.taskId]);
    this.#tasks.get(key)?.close();
    if (this.#tasks.size >= 1000) throw new Error("Too many active generation tasks.");
    const controller = new AbortController();
    const cancel = () => controller.abort(new Error("Generation task was cancelled or expired."));
    const requestScope = this.open(options.actorId, controller.signal, expiresAt, () => {}, cancel, options.taskId);
    let closed = false;
    const close = () => {
      if (closed) return;
      closed = true; clearTimeout(timer); options.signal?.removeEventListener("abort", cancel); controller.signal.removeEventListener("abort", close);
      requestScope.close(); controller.abort(new Error("Generation task is no longer active."));
      if (this.#tasks.get(key) === scope) this.#tasks.delete(key);
    };
    const timer = expiresAt === undefined ? undefined : setTimeout(cancel, Math.max(1, Math.min(2147483647, expiresAt - Date.now())));
    const scope = { onInteraction: requestScope.onInteraction, signal: controller.signal, close };
    this.#tasks.set(key, scope);
    controller.signal.addEventListener("abort", close, { once: true });
    options.signal?.addEventListener("abort", cancel, { once: true });
    if (options.signal?.aborted || (expiresAt !== undefined && Date.now() >= expiresAt)) cancel();
    return scope;
  }

  pending(actorId: string, taskId: string): GenerationInteraction[] {
    identity(actorId, "actor"); identity(taskId, "task");
    return [...this.#pending.values()].filter((entry) => entry.actorId === actorId && entry.taskId === taskId && (entry.interaction.expiresAt === undefined || Date.now() < Date.parse(entry.interaction.expiresAt))).map((entry) => structuredClone(entry.interaction));
  }

  respond(actorId: string, id: string, raw: unknown): "accepted" | "unavailable" {
    const pending = this.#pending.get(id);
    if (pending === undefined || pending.actorId !== actorId || (pending.interaction.expiresAt !== undefined && Date.now() >= Date.parse(pending.interaction.expiresAt))) return "unavailable";
    pending.respond(parseGenerationInteractionResponse(raw, pending.interaction)); return "accepted";
  }

  cancelTask(actorId: string, taskId: string): boolean {
    const scope = this.#tasks.get(JSON.stringify([actorId, taskId]));
    if (scope === undefined) return false; scope.close(); return true;
  }

  close(): void {
    this.#closed = true;
    for (const scope of this.#tasks.values()) scope.close();
    for (const close of this.#scopeClosers) close();
  }
}
