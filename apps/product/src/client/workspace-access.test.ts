import { afterEach, describe, expect, it, vi } from "vitest";

import {
  parseWorkspaceAccess,
  parseWorkspaceEntryAccess,
  requestWorkspaceAccess,
} from "./workspace-access";

afterEach(() => vi.unstubAllGlobals());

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

  it("decodes a nonmember entry with only that actor's request lifecycle", () => {
    expect(parseWorkspaceEntryAccess({
      projectId: "project-1",
      membership: null,
      accessRequests: [{
        tenantId: "tenant-1",
        projectId: "project-1",
        requestId: "request-1",
        requesterActorId: "actor-1",
        email: "actor@example.com",
        displayName: "Actor",
        requestedRole: "editor",
        status: "pending",
        createdAt: "2026-08-01T09:00:00.000Z",
      }],
    })).toEqual({
      projectId: "project-1",
      accessRequests: [{
        projectId: "project-1",
        requestId: "request-1",
        requesterActorId: "actor-1",
        email: "actor@example.com",
        displayName: "Actor",
        requestedRole: "editor",
        status: "pending",
        createdAt: "2026-08-01T09:00:00.000Z",
      }],
    });
  });

  it("rejects incoherent access-request resolution state", () => {
    expect(() => parseWorkspaceEntryAccess({
      projectId: "project-1",
      membership: null,
      accessRequests: [{
        projectId: "project-1",
        requestId: "request-1",
        requesterActorId: "actor-1",
        email: "actor@example.com",
        displayName: "Actor",
        requestedRole: "viewer",
        status: "approved",
        createdAt: "2026-08-01T09:00:00.000Z",
      }],
    })).toThrow(/resolution/u);
  });

  it("posts a closed idempotent access request to the discovered Project", async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({ accessRequest: {
      projectId: "project-1",
      requestId: "request-1",
      requesterActorId: "actor-1",
      email: "actor@example.com",
      displayName: "Actor",
      requestedRole: "commenter",
      status: "pending",
      createdAt: "2026-08-01T09:00:00.000Z",
    } }), { status: 201, headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", fetch);

    await expect(requestWorkspaceAccess("project-1", "commenter", "request-once")).resolves.toMatchObject({
      requestId: "request-1",
      requestedRole: "commenter",
    });
    expect(fetch).toHaveBeenCalledWith("/api/projects/project-1/access-requests", expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ requestedRole: "commenter", idempotencyKey: "request-once" }),
      credentials: "same-origin",
    }));
  });
});
