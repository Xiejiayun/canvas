export type ProjectPresenceRole = "owner" | "editor" | "commenter" | "viewer";
export type ProjectPresenceActivity = "active" | "idle";

export interface ProjectPresencePoint { x: number; y: number }
export interface ProjectPresenceViewport extends ProjectPresencePoint { zoom: number }
/** prototypeId is the Canvas placement ID; nodeIds are scoped to that placement. */
export interface ProjectPresenceSelection { prototypeId?: string; nodeIds: string[] }

export interface ProjectMemberPresence {
  actorId: string;
  displayName: string;
  role: ProjectPresenceRole;
  activity: ProjectPresenceActivity;
  cursor?: ProjectPresencePoint;
  selection: ProjectPresenceSelection;
  viewport: ProjectPresenceViewport;
  updatedAt: string;
  sessionCount: number;
}

export interface ProjectPresenceSnapshot {
  revision: number;
  selfActorId: string;
  members: ProjectMemberPresence[];
}

export interface AgentJobPresence {
  jobId: string;
  memberId: string;
  type: string;
  status: "queued" | "running" | "done" | "failed";
  updatedAt: string;
}

function record(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new TypeError(`${label} must be an object.`);
  return value as Record<string, unknown>;
}

function closed(value: Record<string, unknown>, keys: readonly string[], label: string): void {
  const allowed = new Set(keys);
  for (const key of Object.keys(value)) if (!allowed.has(key)) throw new TypeError(`${label}.${key} is not supported.`);
}

function text(value: unknown, label: string): string {
  if (typeof value !== "string" || value.trim().length === 0) throw new TypeError(`${label} must be a non-empty string.`);
  return value;
}

function number(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) throw new TypeError(`${label} must be finite.`);
  return value;
}

function integer(value: unknown, label: string): number {
  const result = number(value, label);
  if (!Number.isSafeInteger(result) || result < 0) throw new TypeError(`${label} must be a non-negative safe integer.`);
  return result;
}

function point(value: unknown, label: string): ProjectPresencePoint {
  const input = record(value, label);
  closed(input, ["x", "y"], label);
  return { x: number(input["x"], `${label}.x`), y: number(input["y"], `${label}.y`) };
}

function viewport(value: unknown, label: string): ProjectPresenceViewport {
  const input = record(value, label);
  closed(input, ["x", "y", "zoom"], label);
  return { ...point({ x: input["x"], y: input["y"] }, label), zoom: number(input["zoom"], `${label}.zoom`) };
}

function selection(value: unknown, label: string): ProjectPresenceSelection {
  const input = record(value, label);
  closed(input, ["prototypeId", "nodeIds"], label);
  if (!Array.isArray(input["nodeIds"])) throw new TypeError(`${label}.nodeIds must be an array.`);
  const nodeIds = input["nodeIds"].map((nodeId, index) => text(nodeId, `${label}.nodeIds[${index}]`));
  if (new Set(nodeIds).size !== nodeIds.length) throw new TypeError(`${label}.nodeIds must be unique.`);
  const prototypeId = input["prototypeId"] === undefined ? undefined : text(input["prototypeId"], `${label}.prototypeId`);
  return { ...(prototypeId === undefined ? {} : { prototypeId }), nodeIds };
}

function member(value: unknown, index: number): ProjectMemberPresence {
  const label = `presence.members[${index}]`;
  const input = record(value, label);
  closed(input, ["actorId", "displayName", "role", "activity", "cursor", "selection", "viewport", "updatedAt", "sessionCount"], label);
  const role = text(input["role"], `${label}.role`);
  if (role !== "owner" && role !== "editor" && role !== "commenter" && role !== "viewer") throw new TypeError(`${label}.role is unsupported.`);
  const activity = text(input["activity"], `${label}.activity`);
  if (activity !== "active" && activity !== "idle") throw new TypeError(`${label}.activity is unsupported.`);
  const updatedAt = text(input["updatedAt"], `${label}.updatedAt`);
  if (Number.isNaN(Date.parse(updatedAt))) throw new TypeError(`${label}.updatedAt must be an ISO timestamp.`);
  return {
    actorId: text(input["actorId"], `${label}.actorId`),
    displayName: text(input["displayName"], `${label}.displayName`),
    role,
    activity,
    ...(input["cursor"] === undefined ? {} : { cursor: point(input["cursor"], `${label}.cursor`) }),
    selection: selection(input["selection"], `${label}.selection`),
    viewport: viewport(input["viewport"], `${label}.viewport`),
    updatedAt,
    sessionCount: integer(input["sessionCount"], `${label}.sessionCount`),
  };
}

export function parseProjectPresenceSnapshot(value: unknown): ProjectPresenceSnapshot {
  const envelope = record(value, "response");
  closed(envelope, ["presence"], "response");
  const input = record(envelope["presence"], "presence");
  closed(input, ["revision", "selfActorId", "members"], "presence");
  if (!Array.isArray(input["members"]) || input["members"].length > 100) throw new TypeError("presence.members must contain at most 100 members.");
  const members = input["members"].map(member);
  if (new Set(members.map((candidate) => candidate.actorId)).size !== members.length) throw new TypeError("presence.members must contain unique actors.");
  return {
    revision: integer(input["revision"], "presence.revision"),
    selfActorId: text(input["selfActorId"], "presence.selfActorId"),
    members,
  };
}

export function parseAgentJobPresence(value: unknown): AgentJobPresence[] {
  const envelope = record(value, "response");
  closed(envelope, ["jobs"], "response");
  if (!Array.isArray(envelope["jobs"]) || envelope["jobs"].length > 100) throw new TypeError("response.jobs must contain at most 100 jobs.");
  return envelope["jobs"].map((value, index) => {
    const label = `response.jobs[${index}]`;
    const input = record(value, label);
    closed(input, ["jobId", "memberId", "type", "status", "updatedAt"], label);
    const status = text(input["status"], `${label}.status`);
    if (status !== "queued" && status !== "running" && status !== "done" && status !== "failed") throw new TypeError(`${label}.status is unsupported.`);
    const updatedAt = text(input["updatedAt"], `${label}.updatedAt`);
    if (Number.isNaN(Date.parse(updatedAt))) throw new TypeError(`${label}.updatedAt must be an ISO timestamp.`);
    return {
      jobId: text(input["jobId"], `${label}.jobId`),
      memberId: text(input["memberId"], `${label}.memberId`),
      type: text(input["type"], `${label}.type`),
      status,
      updatedAt,
    };
  });
}

export function presenceColor(actorId: string): string {
  const palette = ["#4f46e5", "#0284c7", "#059669", "#d97706", "#db2777", "#7c3aed", "#0f766e", "#c2410c"];
  let hash = 0;
  for (const character of actorId) hash = (hash * 31 + character.charCodeAt(0)) >>> 0;
  return palette[hash % palette.length]!;
}
