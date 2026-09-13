import type { PrototypeGenerationProgress } from "@societas/product-runtime/prototype-generation-provider";

interface GenerationIpc {
  invoke(channel: string, ...args: unknown[]): Promise<unknown>;
  on(channel: string, listener: (event: unknown, value: unknown) => void): unknown;
  removeListener(channel: string, listener: (event: unknown, value: unknown) => void): unknown;
}

let nextRequest = 0;

export async function generatePrototypeWithProgress(ipc: GenerationIpc, input: unknown, onProgress?: (progress: PrototypeGenerationProgress) => void): Promise<unknown> {
  const requestId = `${Date.now()}:${++nextRequest}`;
  const listener = (_event: unknown, value: unknown) => {
    if (typeof value !== "object" || value === null || !("requestId" in value) || value.requestId !== requestId || !("progress" in value)) return;
    onProgress?.(value.progress as PrototypeGenerationProgress);
  };
  ipc.on("models:generation-progress", listener);
  try { return await ipc.invoke("models:generate-prototype", input, requestId); }
  finally { ipc.removeListener("models:generation-progress", listener); }
}
