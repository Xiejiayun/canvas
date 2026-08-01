import { describe, expect, it } from "vitest";

import {
  parseAgentJobPresence,
  parseProjectPresenceSnapshot,
  presenceColor,
} from "./project-presence";

describe("project presence client contract", () => {
  it("accepts the closed collaborator and coarse Agent projections", () => {
    expect(parseProjectPresenceSnapshot({
      presence: {
        revision: 4,
        selfActorId: "actor-1",
        members: [{
          actorId: "actor-2",
          displayName: "Collaborator",
          role: "editor",
          activity: "active",
          cursor: { x: 12, y: 24 },
          selection: { prototypeId: "prototype-1", nodeIds: ["node-1"] },
          viewport: { x: 1, y: 2, zoom: 0.8 },
          updatedAt: "2026-08-02T02:00:00.000Z",
          sessionCount: 2,
        }],
      },
    })).toEqual({
      revision: 4,
      selfActorId: "actor-1",
      members: [expect.objectContaining({ actorId: "actor-2", sessionCount: 2 })],
    });
    expect(parseAgentJobPresence({ jobs: [{
      jobId: "task-1",
      memberId: "actor-2",
      type: "prototype.generate",
      status: "running",
      updatedAt: "2026-08-02T02:00:01.000Z",
    }] })).toEqual([expect.objectContaining({ jobId: "task-1", status: "running" })]);
  });

  it("rejects identity leaks, duplicate actors, and detailed Agent payloads", () => {
    const member = {
      actorId: "actor-2",
      displayName: "Collaborator",
      role: "viewer",
      activity: "idle",
      selection: { nodeIds: [] },
      viewport: { x: 1, y: 2, zoom: 1 },
      updatedAt: "2026-08-02T02:00:00.000Z",
      sessionCount: 1,
    };
    expect(() => parseProjectPresenceSnapshot({ presence: { revision: 1, selfActorId: "actor-1", members: [{ ...member, email: "private@example.test" }] } })).toThrow(/email/u);
    expect(() => parseProjectPresenceSnapshot({ presence: { revision: 1, selfActorId: "actor-1", members: [member, member] } })).toThrow(/unique actors/u);
    expect(() => parseAgentJobPresence({ jobs: [{ jobId: "task-1", memberId: "actor-2", type: "generate", status: "running", updatedAt: "2026-08-02T02:00:01.000Z", prompt: "private" }] })).toThrow(/prompt/u);
  });

  it("assigns a stable palette color per actor", () => {
    expect(presenceColor("actor-1")).toBe(presenceColor("actor-1"));
    expect(presenceColor("actor-1")).toMatch(/^#[0-9a-f]{6}$/u);
  });
});
