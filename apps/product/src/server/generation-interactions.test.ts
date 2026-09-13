import { describe, expect, it, vi } from "vitest";
import { GenerationInteractionBroker } from "./generation-interactions";
import type { GenerationInteraction } from "@societas/product-runtime/generation-interaction";

describe("generation interaction ownership and lifetime", () => {
  it("requires the creating actor and a valid one-time response within the same server", async () => {
    const broker = new GenerationInteractionBroker();
    const controller = new AbortController();
    let interaction!: GenerationInteraction;
    const scope = broker.open("actor-a", controller.signal, Date.now() + 10_000, (value) => { interaction = value; }, () => controller.abort());
    const pending = scope.onInteraction({ kind: "question", question: "Choose a platform", choices: ["Web", "Mobile"], allowFreeform: false });
    expect(broker.respond("actor-b", interaction.id, { kind: "answer", answer: "Web", wasFreeform: false })).toBe("unavailable");
    expect(new GenerationInteractionBroker().respond("actor-a", interaction.id, { kind: "answer", answer: "Web", wasFreeform: false })).toBe("unavailable");
    expect(() => broker.respond("actor-a", interaction.id, { kind: "answer", answer: "Unlisted", wasFreeform: false })).toThrow(/input mode/);
    expect(() => broker.respond("actor-a", interaction.id, { kind: "permission", approved: true })).toThrow(/invalid/);
    expect(broker.respond("actor-a", interaction.id, { kind: "answer", answer: "Web", wasFreeform: false })).toBe("accepted");
    expect(await pending).toEqual({ kind: "answer", answer: "Web", wasFreeform: false });
    expect(broker.respond("actor-a", interaction.id, { kind: "answer", answer: "Web", wasFreeform: false })).toBe("unavailable");
    scope.close();
  });

  it("rejects pending input on disconnect and refuses late answers", async () => {
    const broker = new GenerationInteractionBroker();
    const controller = new AbortController();
    let interaction!: GenerationInteraction;
    const scope = broker.open("actor", controller.signal, Date.now() + 10_000, (value) => { interaction = value; }, () => controller.abort());
    const pending = scope.onInteraction({ kind: "permission", toolName: "edit", description: "Edit the generated document" }).catch((error: unknown) => error);
    controller.abort();
    expect(await pending).toBeInstanceOf(Error);
    expect(broker.respond("actor", interaction.id, { kind: "permission", approved: true })).toBe("unavailable");
    await expect(scope.onInteraction({ kind: "question", question: "Late question" })).rejects.toThrow(/expired/);
  });

  it("expires unanswered requests without granting permission", async () => {
    vi.useFakeTimers();
    try {
      const broker = new GenerationInteractionBroker();
      const cancel = vi.fn();
      let interaction!: GenerationInteraction;
      const scope = broker.open("actor", new AbortController().signal, Date.now() + 25, (value) => { interaction = value; }, cancel);
      const pending = scope.onInteraction({ kind: "permission", toolName: "shell", description: "Run generated code" }).catch((error: unknown) => error);
      await vi.advanceTimersByTimeAsync(25);
      expect(await pending).toBeInstanceOf(Error);
      expect(cancel).toHaveBeenCalledOnce();
      expect(broker.respond("actor", interaction.id, { kind: "permission", approved: true })).toBe("unavailable");
      scope.close();
    } finally { vi.useRealTimers(); }
  });

  it("returns an explicit denial and cancellation without inventing user answers", async () => {
    const broker = new GenerationInteractionBroker();
    const cancel = vi.fn();
    let interaction!: GenerationInteraction;
    const scope = broker.open("actor", new AbortController().signal, Date.now() + 10_000, (value) => { interaction = value; }, cancel);
    const permission = scope.onInteraction({ kind: "permission", toolName: "shell", description: "Run generated code" });
    broker.respond("actor", interaction.id, { kind: "permission", approved: false });
    expect(await permission).toEqual({ kind: "permission", approved: false });
    const question = scope.onInteraction({ kind: "question", question: "What should change?" });
    broker.respond("actor", interaction.id, { kind: "cancel" });
    expect(await question).toEqual({ kind: "cancel" });
    expect(cancel).toHaveBeenCalledOnce();
    scope.close();
  });
});
