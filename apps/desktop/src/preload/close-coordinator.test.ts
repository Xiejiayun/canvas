import { describe, expect, it, vi } from "vitest";
import { createCloseCoordinator } from "./close-coordinator.js";
function deferred() { let resolve!: () => void; const promise = new Promise<void>(accept => { resolve = accept; }); return { promise, resolve }; }
describe("desktop close coordinator", () => {
  it("acknowledges only after both snapshot and slow native draft finish", async () => {
    const send = vi.fn(), coordinator = createCloseCoordinator(send), draft = deferred();
    coordinator.register(async () => undefined); coordinator.register(() => draft.promise);
    const closing = coordinator.flush("close-1");
    await Promise.resolve(); await Promise.resolve(); expect(send).not.toHaveBeenCalled();
    draft.resolve(); await closing;
    expect(send.mock.calls).toEqual([["app:close-ready", "close-1"]]);
  });
  it("asks once about unsent input only after successful saves, without forwarding the draft", async () => {
    const send = vi.fn(), coordinator = createCloseCoordinator(send), snapshot = deferred();
    coordinator.register(async () => "confirm-discard" as const);
    coordinator.register(async () => "confirm-discard" as const);
    coordinator.register(() => snapshot.promise);
    const closing = coordinator.flush("close-dirty");
    await Promise.resolve(); await Promise.resolve(); expect(send).not.toHaveBeenCalled();
    snapshot.resolve(); await closing;
    expect(send.mock.calls).toEqual([["app:close-ready", "close-dirty", "confirm-discard"]]);
    coordinator.register(async () => { throw new Error("Save failed"); });
    await coordinator.flush("close-failed");
    expect(send.mock.calls.slice(1)).toEqual([["app:close-failed", "close-failed", "Save failed"]]);
  });
  it("reports failed draft persistence and waits for remaining writes before cancellation", async () => {
    const send = vi.fn(), coordinator = createCloseCoordinator(send), snapshot = deferred();
    coordinator.register(async () => { throw new Error("IME input is not committed"); }); coordinator.register(() => snapshot.promise);
    const closing = coordinator.flush("close-1");
    await Promise.resolve(); await Promise.resolve(); expect(send).not.toHaveBeenCalled();
    snapshot.resolve(); await closing;
    expect(send.mock.calls).toEqual([["app:close-failed", "close-1", "IME input is not committed"]]);
  });
  it("does not run duplicate attempts and rejects editor replacement during an in-flight close", async () => {
    const send = vi.fn(), coordinator = createCloseCoordinator(send), draft = deferred(), handler = vi.fn(() => draft.promise);
    const unregister = coordinator.register(handler);
    const closing = coordinator.flush("close-1"); await coordinator.flush("close-1");
    unregister(); coordinator.register(async () => undefined); draft.resolve(); await closing;
    expect(handler).toHaveBeenCalledOnce(); expect(send.mock.calls[0]?.[0]).toBe("app:close-failed");
    await coordinator.flush("close-2"); expect(send.mock.calls[1]).toEqual(["app:close-ready", "close-2"]);
  });
});
