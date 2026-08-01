export type WorkspaceRole = "owner" | "editor" | "commenter" | "viewer";

export interface WorkspaceAccess {
  projectId: string;
  actor: { actorId: string; email: string; displayName: string };
  role: WorkspaceRole;
  capabilities: { read: true; edit: boolean; comment: boolean; manageMembers: boolean };
}

function object(value: unknown, path: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`${path} is invalid`);
  }
  return value as Record<string, unknown>;
}

function text(value: unknown, path: string): string {
  if (typeof value !== "string" || value.length === 0) throw new Error(`${path} is invalid`);
  return value;
}

export function parseWorkspaceAccess(value: unknown): WorkspaceAccess {
  const body = object(value, "membership response");
  const membership = object(body["membership"], "membership");
  const actor = object(membership["actor"], "membership.actor");
  const capabilities = object(membership["capabilities"], "membership.capabilities");
  const role = membership["role"];
  if (role !== "owner" && role !== "editor" && role !== "commenter" && role !== "viewer") {
    throw new Error("membership.role is invalid");
  }
  if (
    capabilities["read"] !== true
    || typeof capabilities["edit"] !== "boolean"
    || typeof capabilities["comment"] !== "boolean"
    || typeof capabilities["manageMembers"] !== "boolean"
  ) throw new Error("membership.capabilities is invalid");
  const edit = role === "owner" || role === "editor";
  const comment = edit || role === "commenter";
  const manageMembers = role === "owner";
  if (
    capabilities["edit"] !== edit
    || capabilities["comment"] !== comment
    || capabilities["manageMembers"] !== manageMembers
  ) throw new Error("membership.capabilities disagree with membership.role");
  return {
    projectId: text(membership["projectId"], "membership.projectId"),
    actor: {
      actorId: text(actor["actorId"], "membership.actor.actorId"),
      email: text(actor["email"], "membership.actor.email"),
      displayName: text(actor["displayName"], "membership.actor.displayName"),
    },
    role,
    capabilities: {
      read: true,
      edit: capabilities["edit"],
      comment: capabilities["comment"],
      manageMembers: capabilities["manageMembers"],
    },
  };
}

export async function loadWorkspaceAccess(projectId: string): Promise<WorkspaceAccess> {
  const response = await fetch(`/api/projects/${encodeURIComponent(projectId)}/membership`, {
    cache: "no-store",
    credentials: "same-origin",
  });
  if (!response.ok) throw new Error("Workspace access could not be loaded.");
  return parseWorkspaceAccess(await response.json());
}
