import { describe, expect, it } from "vitest";
import { loadTaskInteractions, replaceTaskInteractions } from "./generation-interactions-client";
import type { GenerationInteraction } from "@societas/product-runtime/generation-interaction";
import type { PendingGenerationInteraction } from "./GenerationInteractionCard";

const question: GenerationInteraction = { id: "question-1", expiresAt: "2099-01-01T00:00:00Z", kind: "question", question: "Which direction?", choices: ["Left", "Right"], allowFreeform: false };

describe("queued task interaction polling", () => {
  it("loads validated task-scoped requests with the monitor cancellation signal", async () => {
    const controller = new AbortController();
    const fetcher: typeof fetch = async (input, init) => {
      expect(input).toBe("/api/account/generation-interactions?taskId=task%3A1");
      expect(init?.signal).toBe(controller.signal);
      return Response.json({ interactions: [question] });
    };
    expect(await loadTaskInteractions("task:1", controller.signal, fetcher)).toEqual([question]);
    await expect(loadTaskInteractions("task:1", undefined, async () => Response.json({ interactions: [question, question] }))).rejects.toThrow(/duplicated/);
    await expect(loadTaskInteractions("task:1", undefined, async () => Response.json({ interactions: [{ ...question, kind: "unknown" }] }))).rejects.toThrow(/kind/);
  });

  it("updates only the polled task and never revives a question answered during an earlier poll", () => {
    const generation: PendingGenerationInteraction = { placeholderId: "draft-1", interaction: { ...question, id: "generation-1" } };
    const otherTask: PendingGenerationInteraction = { taskId: "task-2", interaction: { ...question, id: "other-1" } };
    const pending: PendingGenerationInteraction[] = [generation, otherTask, { taskId: "task-1", interaction: question }];
    expect(replaceTaskInteractions(pending, "task-1", [question], new Set([question.id]))).toEqual([generation, otherTask]);
    expect(replaceTaskInteractions(pending, "task-1", [], new Set())).toEqual([generation, otherTask]);
    expect(replaceTaskInteractions(pending, "task-1", [{ ...question, id: "question-2" }], new Set())).toEqual([generation, otherTask, { taskId: "task-1", interaction: { ...question, id: "question-2" } }]);
  });
});
