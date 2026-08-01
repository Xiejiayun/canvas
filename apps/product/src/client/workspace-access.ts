export type WorkspaceRole = "owner" | "editor" | "commenter" | "viewer";

export interface WorkspaceAccess {
  projectId: string;
  actor: { actorId: string; email: string; displayName: string };
  role: WorkspaceRole;
  capabilities: { read: true; edit: boolean; comment: boolean; manageMembers: boolean };
}

export type AccessRequestStatus = "pending" | "approved" | "denied";
export type RequestedWorkspaceRole = Exclude<WorkspaceRole, "owner">;

export interface WorkspaceAccessRequest {
  projectId: string;
  requestId: string;
  requesterActorId: string;
  email: string;
  displayName: string;
  requestedRole: RequestedWorkspaceRole;
  status: AccessRequestStatus;
  createdAt: string;
  resolvedAt?: string;
  resolvedBy?: string;
  resolvedRole?: WorkspaceRole;
}

export interface WorkspaceMember {
  projectId: string;
  actorId: string;
  email: string;
  displayName: string;
  role: WorkspaceRole;
  createdAt: string;
  updatedAt: string;
}

export interface WorkspaceEntryAccess {
  projectId: string;
  membership?: WorkspaceAccess;
  accessRequests: WorkspaceAccessRequest[];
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

function optionalText(value: unknown, path: string): string | undefined {
  return value === undefined ? undefined : text(value, path);
}

function workspaceRole(value: unknown, path: string): WorkspaceRole {
  if (value !== "owner" && value !== "editor" && value !== "commenter" && value !== "viewer") {
    throw new Error(`${path} is invalid`);
  }
  return value;
}

function requestedWorkspaceRole(value: unknown, path: string): RequestedWorkspaceRole {
  const role = workspaceRole(value, path);
  if (role === "owner") throw new Error(`${path} cannot be owner`);
  return role;
}

function workspaceAccess(value: unknown, path: string): WorkspaceAccess {
  const membership = object(value, path);
  const actor = object(membership["actor"], `${path}.actor`);
  const capabilities = object(membership["capabilities"], `${path}.capabilities`);
  const role = workspaceRole(membership["role"], `${path}.role`);
  if (
    capabilities["read"] !== true
    || typeof capabilities["edit"] !== "boolean"
    || typeof capabilities["comment"] !== "boolean"
    || typeof capabilities["manageMembers"] !== "boolean"
  ) throw new Error(`${path}.capabilities is invalid`);
  const edit = role === "owner" || role === "editor";
  const comment = edit || role === "commenter";
  const manageMembers = role === "owner";
  if (
    capabilities["edit"] !== edit
    || capabilities["comment"] !== comment
    || capabilities["manageMembers"] !== manageMembers
  ) throw new Error(`${path}.capabilities disagree with ${path}.role`);
  return {
    projectId: text(membership["projectId"], `${path}.projectId`),
    actor: {
      actorId: text(actor["actorId"], `${path}.actor.actorId`),
      email: text(actor["email"], `${path}.actor.email`),
      displayName: text(actor["displayName"], `${path}.actor.displayName`),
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

function accessRequest(value: unknown, path: string): WorkspaceAccessRequest {
  const item = object(value, path);
  const status = item["status"];
  if (status !== "pending" && status !== "approved" && status !== "denied") {
    throw new Error(`${path}.status is invalid`);
  }
  const requestedRole = requestedWorkspaceRole(item["requestedRole"], `${path}.requestedRole`);
  const resolvedRole = item["resolvedRole"] === undefined
    ? undefined
    : workspaceRole(item["resolvedRole"], `${path}.resolvedRole`);
  if (
    (status === "pending" && (item["resolvedAt"] !== undefined || item["resolvedBy"] !== undefined || resolvedRole !== undefined))
    || (status === "approved" && (item["resolvedAt"] === undefined || item["resolvedBy"] === undefined || resolvedRole === undefined))
    || (status === "denied" && (item["resolvedAt"] === undefined || item["resolvedBy"] === undefined || resolvedRole !== undefined))
  ) throw new Error(`${path} resolution is incoherent`);
  const resolvedAt = optionalText(item["resolvedAt"], `${path}.resolvedAt`);
  const resolvedBy = optionalText(item["resolvedBy"], `${path}.resolvedBy`);
  return {
    projectId: text(item["projectId"], `${path}.projectId`),
    requestId: text(item["requestId"], `${path}.requestId`),
    requesterActorId: text(item["requesterActorId"], `${path}.requesterActorId`),
    email: text(item["email"], `${path}.email`),
    displayName: text(item["displayName"], `${path}.displayName`),
    requestedRole,
    status,
    createdAt: text(item["createdAt"], `${path}.createdAt`),
    ...(resolvedAt === undefined ? {} : { resolvedAt }),
    ...(resolvedBy === undefined ? {} : { resolvedBy }),
    ...(resolvedRole === undefined ? {} : { resolvedRole }),
  };
}

function member(value: unknown, path: string): WorkspaceMember {
  const item = object(value, path);
  return {
    projectId: text(item["projectId"], `${path}.projectId`),
    actorId: text(item["actorId"], `${path}.actorId`),
    email: text(item["email"], `${path}.email`),
    displayName: text(item["displayName"], `${path}.displayName`),
    role: workspaceRole(item["role"], `${path}.role`),
    createdAt: text(item["createdAt"], `${path}.createdAt`),
    updatedAt: text(item["updatedAt"], `${path}.updatedAt`),
  };
}

export function parseWorkspaceAccess(value: unknown): WorkspaceAccess {
  const body = object(value, "membership response");
  return workspaceAccess(body["membership"], "membership");
}

export function parseWorkspaceEntryAccess(value: unknown): WorkspaceEntryAccess {
  const body = object(value, "workspace access response");
  const requests = body["accessRequests"];
  if (!Array.isArray(requests)) throw new Error("workspace access response.accessRequests is invalid");
  const projectId = text(body["projectId"], "workspace access response.projectId");
  const membership = body["membership"] === null
    ? undefined
    : workspaceAccess(body["membership"], "workspace access response.membership");
  const accessRequests = requests.map((request, index) => accessRequest(request, `workspace access response.accessRequests[${index}]`));
  if (membership?.projectId !== undefined && membership.projectId !== projectId) {
    throw new Error("workspace access response membership belongs to another Project");
  }
  if (accessRequests.some((request) => request.projectId !== projectId)) {
    throw new Error("workspace access response request belongs to another Project");
  }
  return { projectId, ...(membership === undefined ? {} : { membership }), accessRequests };
}

async function json(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return undefined;
  }
}

async function requestJson(path: string, init?: RequestInit): Promise<unknown> {
  const response = await fetch(path, {
    cache: "no-store",
    credentials: "same-origin",
    ...init,
    headers: init?.body === undefined ? init?.headers : { "content-type": "application/json", ...init.headers },
  });
  const body = await json(response);
  if (!response.ok) {
    const rejection = typeof body === "object" && body !== null && !Array.isArray(body)
      ? (body as Record<string, unknown>)["rejection"]
      : undefined;
    const message = typeof rejection === "object" && rejection !== null && !Array.isArray(rejection)
      ? (rejection as Record<string, unknown>)["message"]
      : undefined;
    throw new Error(typeof message === "string" ? message : "Workspace membership request failed.");
  }
  return body;
}

export async function loadWorkspaceAccess(projectId: string): Promise<WorkspaceAccess> {
  return parseWorkspaceAccess(await requestJson(`/api/projects/${encodeURIComponent(projectId)}/membership`));
}

export async function loadWorkspaceEntryAccess(): Promise<WorkspaceEntryAccess> {
  return parseWorkspaceEntryAccess(await requestJson("/api/workspace-access"));
}

export async function requestWorkspaceAccess(
  projectId: string,
  requestedRole: RequestedWorkspaceRole,
  idempotencyKey: string,
): Promise<WorkspaceAccessRequest> {
  const body = object(await requestJson(`/api/projects/${encodeURIComponent(projectId)}/access-requests`, {
    method: "POST",
    body: JSON.stringify({ requestedRole, idempotencyKey }),
  }), "access request response");
  return accessRequest(body["accessRequest"], "access request response.accessRequest");
}

export async function loadWorkspaceMembers(projectId: string): Promise<WorkspaceMember[]> {
  const body = object(await requestJson(`/api/projects/${encodeURIComponent(projectId)}/members`), "members response");
  if (!Array.isArray(body["members"])) throw new Error("members response.members is invalid");
  return body["members"].map((value, index) => member(value, `members response.members[${index}]`));
}

export async function loadWorkspaceAccessRequests(projectId: string): Promise<WorkspaceAccessRequest[]> {
  const body = object(await requestJson(`/api/projects/${encodeURIComponent(projectId)}/access-requests`), "access requests response");
  if (!Array.isArray(body["accessRequests"])) throw new Error("access requests response.accessRequests is invalid");
  return body["accessRequests"].map((value, index) => accessRequest(value, `access requests response.accessRequests[${index}]`));
}

export async function resolveWorkspaceAccessRequest(
  projectId: string,
  requestId: string,
  input: { decision: "approve"; role: WorkspaceRole; idempotencyKey: string } | { decision: "deny"; idempotencyKey: string },
): Promise<WorkspaceAccessRequest> {
  const body = object(await requestJson(`/api/projects/${encodeURIComponent(projectId)}/access-requests/${encodeURIComponent(requestId)}/resolve`, {
    method: "POST",
    body: JSON.stringify(input),
  }), "access resolution response");
  return accessRequest(body["accessRequest"], "access resolution response.accessRequest");
}

export async function changeWorkspaceMemberRole(
  projectId: string,
  actorId: string,
  expectedRole: WorkspaceRole,
  role: WorkspaceRole,
  idempotencyKey: string,
): Promise<void> {
  await requestJson(`/api/projects/${encodeURIComponent(projectId)}/members/${encodeURIComponent(actorId)}/role`, {
    method: "POST",
    body: JSON.stringify({ expectedRole, role, idempotencyKey }),
  });
}

export async function removeWorkspaceMember(
  projectId: string,
  actorId: string,
  expectedRole: WorkspaceRole,
  idempotencyKey: string,
): Promise<void> {
  await requestJson(`/api/projects/${encodeURIComponent(projectId)}/members/${encodeURIComponent(actorId)}/remove`, {
    method: "POST",
    body: JSON.stringify({ expectedRole, idempotencyKey }),
  });
}
