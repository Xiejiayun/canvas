import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import { generatePrototypeWithProgress } from "./generation-ipc";

it("passes the optional purpose through preload without adding an Auto field", async () => {
  const events = new EventEmitter();
  const inputs: unknown[] = [];
  const ipc = Object.assign(events, { invoke: async (_channel: string, input: unknown) => { inputs.push(input); return {}; } });
  const automatic = { intent: "Create page designs" };
  const explicit = { ...automatic, purpose: "design" };
  await generatePrototypeWithProgress(ipc, automatic);
  await generatePrototypeWithProgress(ipc, explicit);
  expect(inputs).toEqual([automatic, explicit]);
  expect(inputs[0]).not.toHaveProperty("purpose");
});

it("uses a fresh progress route for each activation of the same retained submission", async () => {
  const events = new EventEmitter();
  const calls: Array<{ channel: string; input: unknown; requestId: unknown }> = [];
  const progress = { steps: [{ id: "build", label: "Build", status: "active" }], sources: [] };
  const ipc = Object.assign(events, { invoke: async (channel: string, input: unknown, requestId: unknown) => {
    calls.push({ channel, input, requestId });
    events.emit("models:generation-progress", {}, { requestId, progress });
    return { status: "unconfirmed", message: "Retained" };
  } });
  const input = { sessionId: "original-session", submissionId: "durable-submission" }, updates = vi.fn();
  for (let index = 0; index < 2; index++) await expect(generatePrototypeWithProgress(ipc, input, updates, undefined, "models:resume-generation")).resolves.toMatchObject({ status: "unconfirmed" });
  expect(calls.map(call => ({ channel: call.channel, input: call.input }))).toEqual(Array(2).fill({ channel: "models:resume-generation", input }));
  expect(calls[0]!.requestId).not.toBe(calls[1]!.requestId);
  expect(calls.every(call => call.requestId !== input.submissionId)).toBe(true);
  expect(updates).toHaveBeenCalledTimes(2);
  expect(events.listenerCount("models:generation-progress")).toBe(0);
  expect(events.listenerCount("models:generation-interaction")).toBe(0);
});

describe("desktop generation progress IPC", () => {
  it("passes skipped steps and warnings to the renderer with a successful final result", async () => {
    const events = new EventEmitter();
    const progress = { steps: [{ id: "search", label: "Search references", status: "skipped" }], sources: [], warnings: [{ code: "generation_web_search_incomplete", message: "Web search did not complete. Online information could not be verified.", stepId: "search" }] };
    const result = { document: {}, progress };
    const ipc = Object.assign(events, { invoke: async (_channel: string, _input: unknown, requestId: unknown) => { events.emit("models:generation-progress", {}, { requestId, progress }); return result; } });
    const updates = vi.fn();
    await expect(generatePrototypeWithProgress(ipc, {}, updates)).resolves.toEqual(result);
    expect(updates).toHaveBeenCalledWith(progress);
    expect(events.listenerCount("models:generation-progress")).toBe(0);
  });

  it("isolates concurrent calls and removes listeners on success and failure", async () => {
    const events = new EventEmitter();
    const requests: Array<{ id: unknown; resolve(value: unknown): void; reject(error: Error): void }> = [];
    const ipc = Object.assign(events, {
      invoke: (_channel: string, _input: unknown, id: unknown) => new Promise((resolve, reject) => { requests.push({ id, resolve, reject }); }),
    });
    const firstUpdate = vi.fn();
    const secondUpdate = vi.fn();
    const first = generatePrototypeWithProgress(ipc, {}, firstUpdate);
    const second = generatePrototypeWithProgress(ipc, {}, secondUpdate).catch((error: unknown) => error);
    const progress = { steps: [{ id: "search", label: "Search GitHub", status: "active" }], sources: [] };
    events.emit("models:generation-progress", {}, { requestId: requests[0]!.id, progress });
    expect(firstUpdate).toHaveBeenCalledWith(progress);
    expect(secondUpdate).not.toHaveBeenCalled();
    requests[0]!.resolve({ document: {} });
    await first;
    expect(events.listenerCount("models:generation-progress")).toBe(1);
    requests[1]!.reject(new Error("Disconnected"));
    expect(await second).toBeInstanceOf(Error);
    expect(events.listenerCount("models:generation-progress")).toBe(0);
  });
});


it("routes models:edit-native progress and interactions and cleans up listeners", async () => {
  const events = new EventEmitter();
  const calls: Array<{ channel: string; input: unknown; requestId: unknown; supportsInteraction: unknown }> = [];
  const progress = { steps: [{ id: "native-edit", label: "Edit native", status: "active" }], sources: [] };
  const interaction = { id: "perm-1", kind: "permission", toolName: "web_search", description: "Search specs" };
  const ipc = Object.assign(events, {
    invoke: async (channel: string, input: unknown, requestId: unknown, supportsInteraction: unknown) => {
      calls.push({ channel, input, requestId, supportsInteraction });
      events.emit("models:generation-progress", {}, { requestId, progress });
      events.emit("models:generation-interaction", {}, { requestId, interaction });
      return { summary: "Updated", providerId: "desktop:openai-responses" };
    },
  });
  const onProgress = vi.fn();
  const onInteraction = vi.fn();
  const input = { sessionId: "s1", artifactId: "a1", revisionId: "r1", goal: "Update headline", scope: "document" };
  await expect(generatePrototypeWithProgress(ipc, input, onProgress, onInteraction, "models:edit-native")).resolves.toEqual({
    summary: "Updated",
    providerId: "desktop:openai-responses",
  });
  expect(calls).toEqual([{ channel: "models:edit-native", input, requestId: expect.any(String), supportsInteraction: true }]);
  expect(onProgress).toHaveBeenCalledWith(progress);
  expect(onInteraction).toHaveBeenCalledWith(interaction);
  expect(events.listenerCount("models:generation-progress")).toBe(0);
  expect(events.listenerCount("models:generation-interaction")).toBe(0);
});

it("routes simultaneous questions to their generating request and removes interaction listeners", async () => {
  const events = new EventEmitter();
  const requests: Array<{ id: unknown; resolve(value: unknown): void }> = [];
  const ipc = Object.assign(events, { invoke: (_channel: string, _input: unknown, id: unknown) => new Promise((resolve) => { requests.push({ id, resolve }); }) });
  const firstQuestion = vi.fn(), secondQuestion = vi.fn();
  const first = generatePrototypeWithProgress(ipc, {}, undefined, firstQuestion);
  const second = generatePrototypeWithProgress(ipc, {}, undefined, secondQuestion);
  const interaction = { id: "question-1", expiresAt: "2099-01-01T00:00:00Z", kind: "question", question: "Which platform?" };
  events.emit("models:generation-interaction", {}, { requestId: requests[0]!.id, interaction });
  expect(firstQuestion).toHaveBeenCalledWith(interaction);
  expect(secondQuestion).not.toHaveBeenCalled();
  events.emit("models:generation-interaction", {}, { requestId: requests[1]!.id, interaction: { ...interaction, id: "question-2" } });
  expect(secondQuestion).toHaveBeenCalledOnce();
  requests[0]!.resolve({}); requests[1]!.resolve({});
  await Promise.all([first, second]);
  expect(events.listenerCount("models:generation-interaction")).toBe(0);
});
