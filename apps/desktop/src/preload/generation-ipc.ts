import { parseGenerationInteraction, type GenerationInteraction } from "@societas/product-runtime/generation-interaction";
import type { PrototypeGenerationProgress } from "@societas/product-runtime/prototype-generation-provider";

interface GenerationIpc {
  invoke(channel: string, ...args: unknown[]): Promise<unknown>;
  on(channel: string, listener: (event: unknown, value: unknown) => void): unknown;
  removeListener(channel: string, listener: (event: unknown, value: unknown) => void): unknown;
}

let nextRequest = 0;

export type GenerationIpcChannel = "models:generate-prototype" | "models:resume-generation" | "models:edit-native";

export async function generatePrototypeWithProgress(ipc: GenerationIpc, input: unknown, onProgress?: (progress: PrototypeGenerationProgress) => void, onInteraction?: (interaction: GenerationInteraction) => void, channel: GenerationIpcChannel = "models:generate-prototype"): Promise<unknown> {
  const requestId = `${Date.now()}:${++nextRequest}`;
  const listener = (_event: unknown, value: unknown) => {
    if (typeof value !== "object" || value === null || !("requestId" in value) || value.requestId !== requestId || !("progress" in value)) return;
    onProgress?.(value.progress as PrototypeGenerationProgress);
  };
  const interactionListener = (_event: unknown, value: unknown) => {
    if (typeof value !== "object" || value === null || !("requestId" in value) || value.requestId !== requestId || !("interaction" in value)) return;
    onInteraction?.(parseGenerationInteraction(value.interaction));
  };
  ipc.on("models:generation-progress", listener);
  ipc.on("models:generation-interaction", interactionListener);
  try { return await ipc.invoke(channel, input, requestId, onInteraction !== undefined); }
  finally { ipc.removeListener("models:generation-progress", listener); ipc.removeListener("models:generation-interaction", interactionListener); }
}
