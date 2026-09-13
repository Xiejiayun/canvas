import { parseGenerationInteraction, type GenerationInteraction } from "@societas/product-runtime/generation-interaction";
import type { PendingGenerationInteraction } from "./GenerationInteractionCard";

export async function loadTaskInteractions(taskId: string, signal?: AbortSignal, fetcher: typeof fetch = fetch): Promise<GenerationInteraction[]> {
  const response = await fetcher(`/api/account/generation-interactions?taskId=${encodeURIComponent(taskId)}`, { signal });
  if (!response.ok) throw new Error(`Pending task questions could not be loaded (${response.status}).`);
  const body: unknown = await response.json();
  if (typeof body !== "object" || body === null || !("interactions" in body) || !Array.isArray(body.interactions) || body.interactions.length > 32) throw new Error("Pending task questions are malformed.");
  const interactions = body.interactions.map(parseGenerationInteraction);
  if (new Set(interactions.map((interaction) => interaction.id)).size !== interactions.length) throw new Error("Pending task question identities are duplicated.");
  return interactions;
}

export function replaceTaskInteractions(current: PendingGenerationInteraction[], taskId: string, interactions: GenerationInteraction[], answered: ReadonlySet<string>): PendingGenerationInteraction[] {
  return [
    ...current.filter((pending) => pending.taskId !== taskId),
    ...interactions.filter((interaction) => !answered.has(interaction.id)).map((interaction) => ({ taskId, interaction })),
  ];
}
