import { describe, expect, it } from "vitest";

import { LocalSessionStore } from "./local-session-store";

function snapshot(title = "Architecture review") {
  return {
    projectId: "project-local-1",
    projectName: title,
    intent: "Map the system",
    prototypes: [{ id: "prototype-1", kind: "diagram" }],
    frames: [],
    conversations: [{ id: "message-1", role: "user", text: "Map it", createdAt: "2026-08-13T00:00:00.000Z" }],
  };
}

describe("LocalSessionStore", () => {
  it("saves, lists, reads, and revisions durable workspace snapshots", () => {
    const store = new LocalSessionStore(":memory:");
    const first = store.save({ sessionId: "session-1", snapshot: snapshot() });
    const second = store.save({ sessionId: "session-1", snapshot: snapshot("Architecture review v2") });

    expect(first.localRevision).toBe(1);
    expect(second.localRevision).toBe(2);
    expect(store.pendingSyncCount()).toBe(1);
    expect(store.list()).toEqual([second]);
    expect(store.read("session-1")?.snapshot.projectName).toBe("Architecture review v2");
    store.close();
  });

  it("archives without deleting the local database record", () => {
    const store = new LocalSessionStore(":memory:");
    store.save({ sessionId: "session-1", snapshot: snapshot() });
    store.archive("session-1");

    expect(store.list()).toEqual([]);
    expect(store.read("session-1")).toBeUndefined();
    expect(store.pendingSyncCount()).toBe(1);
    store.close();
  });

  it("rejects malformed renderer payloads at the main-process boundary", () => {
    const store = new LocalSessionStore(":memory:");
    expect(() => store.save({
      sessionId: "session-1",
      snapshot: { ...snapshot(), prototypes: undefined } as never,
    })).toThrow(/prototypes and conversations must be arrays/u);
    store.close();
  });
});
