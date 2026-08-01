import { describe, expect, it } from "vitest";

import { parseWorkspaceAccess } from "./workspace-access";

describe("workspace access", () => {
  it("decodes closed role and capability truth", () => {
    expect(parseWorkspaceAccess({ membership: {
      projectId: "project-1",
      actor: { actorId: "actor-1", email: "actor@example.com", displayName: "Actor" },
      role: "viewer",
      capabilities: { read: true, edit: false, comment: false, manageMembers: false },
    } })).toEqual({
      projectId: "project-1",
      actor: { actorId: "actor-1", email: "actor@example.com", displayName: "Actor" },
      role: "viewer",
      capabilities: { read: true, edit: false, comment: false, manageMembers: false },
    });
  });

  it("rejects unknown roles and incoherent capabilities", () => {
    expect(() => parseWorkspaceAccess({ membership: {
      projectId: "project-1",
      actor: { actorId: "actor-1", email: "actor@example.com", displayName: "Actor" },
      role: "admin",
      capabilities: { read: true, edit: true, comment: true, manageMembers: true },
    } })).toThrow(/role/u);
    expect(() => parseWorkspaceAccess({ membership: {
      projectId: "project-1",
      actor: { actorId: "actor-1", email: "actor@example.com", displayName: "Actor" },
      role: "viewer",
      capabilities: { read: false, edit: false, comment: false, manageMembers: false },
    } })).toThrow(/capabilities/u);
  });
});
