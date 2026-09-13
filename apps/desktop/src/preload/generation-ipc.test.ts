import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import { generatePrototypeWithProgress } from "./generation-ipc";

describe("desktop generation progress IPC", () => {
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
