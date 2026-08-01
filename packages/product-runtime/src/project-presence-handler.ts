import type { ProductRequestIdentity } from "./google-auth-store.js";
import type { ProjectAccess } from "./project-access.js";

const MEMBER_PRESENCE_PATH = /^\/api\/projects\/([^/]+)\/presence$/u;
const UPSERT_SESSION_PATH = /^\/api\/projects\/([^/]+)\/presence\/sessions$/u;
const LEAVE_SESSION_PATH = /^\/api\/projects\/([^/]+)\/presence\/sessions\/([^/]+)\/leave$/u;
const NO_STORE = { "cache-control": "no-store" } as const;
const MAX_WAIT_MS = 20_000;
const DEFAULT_SESSION_TTL_MS = 30_000;
const MAX_COORDINATE = 10_000_000;

type ProjectRole = ProjectAccess["role"];
type PresenceActivity = "active" | "idle";

export interface PresencePoint {
  x: number;
  y: number;
}

export interface PresenceViewport extends PresencePoint {
  zoom: number;
}

export interface PresenceSelection {
  prototypeId?: string;
  nodeIds: string[];
}

export interface ProjectMemberPresence {
  actorId: string;
  displayName: string;
  role: ProjectRole;
  activity: PresenceActivity;
  cursor?: PresencePoint;
  selection: PresenceSelection;
  viewport: PresenceViewport;
  updatedAt: string;
  sessionCount: number;
}

export interface ProjectPresenceSnapshot {
  revision: number;
  selfActorId: string;
  members: ProjectMemberPresence[];
}

interface PresenceSession {
  projectId: string;
  boardId: string;
  sessionId: string;
  actorId: string;
  displayName: string;
  role: ProjectRole;
  sequence: number;
  activity: PresenceActivity;
  cursor?: PresencePoint;
  selection: PresenceSelection;
  viewport: PresenceViewport;
  updatedAtMs: number;
}

interface PresenceUpdate {
  projectId: string;
  boardId: string;
  sessionId: string;
  sequence: number;
  activity: PresenceActivity;
  cursor?: PresencePoint;
  selection: PresenceSelection;
  viewport: PresenceViewport;
}

interface HandlerResponse {
  statusCode: number;
  body: unknown;
  headers: Record<string, string>;
}

interface PresenceRequest {
  method: string;
  path: string;
  body?: unknown;
}

class ProjectPresenceError extends Error {
  constructor(
    readonly code: "invalid_request" | "presence_session_conflict",
    message: string,
    readonly path?: string,
  ) {
    super(message);
    this.name = "ProjectPresenceError";
  }
}

function invalid(message: string, path?: string): never {
  throw new ProjectPresenceError("invalid_request", message, path);
}

function record(value: unknown, path: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) invalid("must be an object", path);
  return value as Record<string, unknown>;
}

function closed(value: Record<string, unknown>, keys: readonly string[], path: string): void {
  const allowed = new Set(keys);
  for (const key of Object.keys(value)) if (!allowed.has(key)) invalid("field is not supported", `${path}.${key}`);
}

function text(value: unknown, path: string, maxLength = 160): string {
  if (typeof value !== "string") invalid("must be a string", path);
  const normalized = value.trim();
  if (normalized.length === 0 || normalized.length > maxLength) invalid(`must contain 1-${maxLength} characters`, path);
  return normalized;
}

function safeInteger(value: unknown, path: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) invalid("must be a non-negative safe integer", path);
  return value;
}

function finite(value: unknown, path: string, minimum = -MAX_COORDINATE, maximum = MAX_COORDINATE): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < minimum || value > maximum) {
    invalid(`must be a finite number between ${minimum} and ${maximum}`, path);
  }
  return value;
}

function point(value: unknown, path: string): PresencePoint {
  const input = record(value, path);
  closed(input, ["x", "y"], path);
  return { x: finite(input["x"], `${path}.x`), y: finite(input["y"], `${path}.y`) };
}

function viewport(value: unknown, path: string): PresenceViewport {
  const input = record(value, path);
  closed(input, ["x", "y", "zoom"], path);
  return {
    x: finite(input["x"], `${path}.x`),
    y: finite(input["y"], `${path}.y`),
    zoom: finite(input["zoom"], `${path}.zoom`, 0.05, 5),
  };
}

function selection(value: unknown, path: string): PresenceSelection {
  const input = record(value, path);
  closed(input, ["prototypeId", "nodeIds"], path);
  const prototypeId = input["prototypeId"] === null || input["prototypeId"] === undefined
    ? undefined
    : text(input["prototypeId"], `${path}.prototypeId`);
  if (!Array.isArray(input["nodeIds"]) || input["nodeIds"].length > 100) invalid("must be an array with at most 100 node ids", `${path}.nodeIds`);
  const nodeIds = input["nodeIds"].map((nodeId, index) => text(nodeId, `${path}.nodeIds[${index}]`));
  if (new Set(nodeIds).size !== nodeIds.length) invalid("must not contain duplicate node ids", `${path}.nodeIds`);
  return { ...(prototypeId === undefined ? {} : { prototypeId }), nodeIds };
}

function updateBody(value: unknown, projectId: string): PresenceUpdate {
  const input = record(value, "$.body");
  closed(input, ["boardId", "sessionId", "sequence", "activity", "cursor", "selection", "viewport"], "$.body");
  const activity = text(input["activity"], "$.body.activity", 16);
  if (activity !== "active" && activity !== "idle") invalid("must be active or idle", "$.body.activity");
  return {
    projectId,
    boardId: text(input["boardId"], "$.body.boardId"),
    sessionId: text(input["sessionId"], "$.body.sessionId"),
    sequence: safeInteger(input["sequence"], "$.body.sequence"),
    activity,
    ...(input["cursor"] === null || input["cursor"] === undefined ? {} : { cursor: point(input["cursor"], "$.body.cursor") }),
    selection: selection(input["selection"], "$.body.selection"),
    viewport: viewport(input["viewport"], "$.body.viewport"),
  };
}

function request(value: unknown): PresenceRequest {
  const input = record(value, "$");
  closed(input, ["method", "path", "body"], "$");
  return {
    method: text(input["method"], "$.method", 16).toUpperCase(),
    path: text(input["path"], "$.path", 2_048),
    ...(input["body"] === undefined ? {} : { body: input["body"] }),
  };
}

function query(path: string): URL {
  try {
    return new URL(path, "http://presence.local");
  } catch {
    return invalid("must be a valid request path", "$.path");
  }
}

function queryInteger(url: URL, key: string, maximum: number): number | undefined {
  const raw = url.searchParams.get(key);
  if (raw === null) return undefined;
  if (!/^\d+$/u.test(raw)) invalid("must be a non-negative integer", `$.path.${key}`);
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value > maximum) invalid(`must not exceed ${maximum}`, `$.path.${key}`);
  return value;
}

function pathSegment(value: string, path: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return invalid("must be valid URL encoding", path);
  }
}

function cloneSelection(value: PresenceSelection): PresenceSelection {
  return { ...(value.prototypeId === undefined ? {} : { prototypeId: value.prototypeId }), nodeIds: [...value.nodeIds] };
}

function sameSession(left: PresenceSession, right: PresenceSession): boolean {
  return left.activity === right.activity
    && JSON.stringify(left.cursor) === JSON.stringify(right.cursor)
    && JSON.stringify(left.selection) === JSON.stringify(right.selection)
    && JSON.stringify(left.viewport) === JSON.stringify(right.viewport);
}

export class ProjectPresenceCoordinator {
  readonly #sessions = new Map<string, PresenceSession>();
  readonly #listeners = new Set<() => void>();
  readonly #now: () => number;
  readonly #ttlMs: number;
  #revision = 0;

  constructor(options: { now?: () => number; ttlMs?: number } = {}) {
    this.#now = options.now ?? Date.now;
    this.#ttlMs = options.ttlMs ?? DEFAULT_SESSION_TTL_MS;
    if (!Number.isFinite(this.#ttlMs) || this.#ttlMs <= 0) throw new TypeError("ttlMs must be a finite positive number");
  }

  #key(projectId: string, sessionId: string): string {
    return `${projectId}\u0000${sessionId}`;
  }

  #changed(): void {
    this.#revision += 1;
    for (const listener of [...this.#listeners]) listener();
  }

  #sweep(): void {
    const cutoff = this.#now() - this.#ttlMs;
    let removed = false;
    for (const [key, session] of this.#sessions) {
      if (session.updatedAtMs <= cutoff) {
        this.#sessions.delete(key);
        removed = true;
      }
    }
    if (removed) this.#changed();
  }

  upsert(update: PresenceUpdate, identity: ProductRequestIdentity, access: ProjectAccess): { accepted: boolean; revision: number } {
    this.#sweep();
    const key = this.#key(update.projectId, update.sessionId);
    const current = this.#sessions.get(key);
    if (current !== undefined && current.actorId !== identity.actorId) {
      throw new ProjectPresenceError("presence_session_conflict", "Presence session belongs to another member.");
    }
    if (current !== undefined && update.sequence < current.sequence) return { accepted: false, revision: this.#revision };
    const next: PresenceSession = {
      ...update,
      actorId: identity.actorId,
      displayName: identity.displayName,
      role: access.role,
      ...(update.cursor === undefined ? {} : { cursor: { ...update.cursor } }),
      selection: cloneSelection(update.selection),
      viewport: { ...update.viewport },
      updatedAtMs: this.#now(),
    };
    const semanticChange = current === undefined || !sameSession(current, next);
    this.#sessions.set(key, next);
    if (semanticChange) this.#changed();
    return { accepted: true, revision: this.#revision };
  }

  leave(projectId: string, sessionId: string, actorId: string, sequence: number): { left: boolean; revision: number } {
    this.#sweep();
    const key = this.#key(projectId, sessionId);
    const current = this.#sessions.get(key);
    if (current === undefined) return { left: false, revision: this.#revision };
    if (current.actorId !== actorId) throw new ProjectPresenceError("presence_session_conflict", "Presence session belongs to another member.");
    if (sequence < current.sequence) return { left: false, revision: this.#revision };
    this.#sessions.delete(key);
    this.#changed();
    return { left: true, revision: this.#revision };
  }

  snapshot(projectId: string, boardId: string, selfActorId: string): ProjectPresenceSnapshot {
    this.#sweep();
    const grouped = new Map<string, PresenceSession[]>();
    for (const session of this.#sessions.values()) {
      if (session.projectId !== projectId || session.boardId !== boardId) continue;
      const sessions = grouped.get(session.actorId) ?? [];
      sessions.push(session);
      grouped.set(session.actorId, sessions);
    }
    const members = [...grouped.values()].map((sessions): ProjectMemberPresence => {
      sessions.sort((left, right) => {
        const activity = Number(right.activity === "active") - Number(left.activity === "active");
        return activity || right.updatedAtMs - left.updatedAtMs || left.sessionId.localeCompare(right.sessionId);
      });
      const current = sessions[0]!;
      return {
        actorId: current.actorId,
        displayName: current.displayName,
        role: current.role,
        activity: sessions.some((session) => session.activity === "active") ? "active" : "idle",
        ...(current.cursor === undefined ? {} : { cursor: { ...current.cursor } }),
        selection: cloneSelection(current.selection),
        viewport: { ...current.viewport },
        updatedAt: new Date(Math.max(...sessions.map((session) => session.updatedAtMs))).toISOString(),
        sessionCount: sessions.length,
      };
    }).sort((left, right) => {
      const activity = Number(right.activity === "active") - Number(left.activity === "active");
      return activity || right.updatedAt.localeCompare(left.updatedAt) || left.actorId.localeCompare(right.actorId);
    });
    return { revision: this.#revision, selfActorId, members };
  }

  async waitForRevision(after: number, waitMs: number): Promise<void> {
    this.#sweep();
    if (this.#revision > after || waitMs === 0) return;
    await new Promise<void>((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.#listeners.delete(finish);
        resolve();
      };
      const nextExpiry = [...this.#sessions.values()].reduce(
        (minimum, session) => Math.min(minimum, session.updatedAtMs + this.#ttlMs - this.#now()),
        waitMs,
      );
      const timer = setTimeout(finish, Math.max(0, Math.min(waitMs, nextExpiry)));
      this.#listeners.add(finish);
    });
    this.#sweep();
  }
}

export function isProjectPresenceRequest(raw: unknown): boolean {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return false;
  const path = (raw as Record<string, unknown>)["path"];
  if (typeof path !== "string") return false;
  const pathname = path.split("?", 1)[0] ?? "";
  return MEMBER_PRESENCE_PATH.test(pathname) || UPSERT_SESSION_PATH.test(pathname) || LEAVE_SESSION_PATH.test(pathname);
}

export function createProjectPresenceHandler(
  coordinator: ProjectPresenceCoordinator,
  config: { projectId: string; boardId: string },
) {
  return async (raw: unknown, identity: ProductRequestIdentity, access: ProjectAccess): Promise<HandlerResponse> => {
    try {
      const input = request(raw);
      const url = query(input.path);
      const listMatch = MEMBER_PRESENCE_PATH.exec(url.pathname);
      if (input.method === "GET" && listMatch !== null) {
        const projectId = listMatch[1]!;
        if (projectId !== config.projectId || access.projectId !== projectId) return { statusCode: 404, body: { rejection: { code: "resource_not_found", message: "Resource not found." } }, headers: NO_STORE };
        const boardId = text(url.searchParams.get("boardId"), "$.path.boardId");
        if (boardId !== config.boardId) return { statusCode: 404, body: { rejection: { code: "resource_not_found", message: "Resource not found." } }, headers: NO_STORE };
        const after = queryInteger(url, "after", Number.MAX_SAFE_INTEGER);
        const waitMs = queryInteger(url, "waitMs", MAX_WAIT_MS) ?? 0;
        if (after !== undefined) await coordinator.waitForRevision(after, waitMs);
        return { statusCode: 200, body: { presence: coordinator.snapshot(projectId, boardId, identity.actorId) }, headers: NO_STORE };
      }

      const upsertMatch = UPSERT_SESSION_PATH.exec(url.pathname);
      if (input.method === "POST" && upsertMatch !== null) {
        const projectId = upsertMatch[1]!;
        if (projectId !== config.projectId || access.projectId !== projectId) return { statusCode: 404, body: { rejection: { code: "resource_not_found", message: "Resource not found." } }, headers: NO_STORE };
        const update = updateBody(input.body, projectId);
        if (update.boardId !== config.boardId) return { statusCode: 404, body: { rejection: { code: "resource_not_found", message: "Resource not found." } }, headers: NO_STORE };
        return { statusCode: 200, body: { presence: coordinator.upsert(update, identity, access) }, headers: NO_STORE };
      }

      const leaveMatch = LEAVE_SESSION_PATH.exec(url.pathname);
      if (input.method === "POST" && leaveMatch !== null) {
        const projectId = leaveMatch[1]!;
        const sessionId = pathSegment(leaveMatch[2]!, "$.path.sessionId");
        if (projectId !== config.projectId || access.projectId !== projectId) return { statusCode: 404, body: { rejection: { code: "resource_not_found", message: "Resource not found." } }, headers: NO_STORE };
        const body = record(input.body, "$.body");
        closed(body, ["sequence"], "$.body");
        const sequence = safeInteger(body["sequence"], "$.body.sequence");
        return { statusCode: 200, body: { presence: coordinator.leave(projectId, sessionId, identity.actorId, sequence) }, headers: NO_STORE };
      }
      return { statusCode: 400, body: { rejection: { code: "invalid_request", message: "Unsupported Project presence route." } }, headers: NO_STORE };
    } catch (error: unknown) {
      if (error instanceof ProjectPresenceError) {
        return {
          statusCode: error.code === "presence_session_conflict" ? 409 : 400,
          body: { rejection: { code: error.code, message: error.message, ...(error.path === undefined ? {} : { detail: { path: error.path } }) } },
          headers: NO_STORE,
        };
      }
      throw error;
    }
  };
}
