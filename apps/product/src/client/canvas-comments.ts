import { withBoardScope } from "./canvas-sessions";

export type CanvasCommentStatus = "open" | "resolved";

export type CanvasCommentAnchor =
  | { kind: "element"; elementId: string; localPoint?: { x: number; y: number } }
  | { kind: "coordinate"; x: number; y: number };

export interface CanvasCommentAuthor {
  actorId: string;
  displayName: string;
}

export interface CanvasCommentMessage {
  messageId: string;
  author: CanvasCommentAuthor;
  body: string;
  createdAt: string;
}

export interface CanvasCommentThread {
  threadId: string;
  anchor: CanvasCommentAnchor;
  status: CanvasCommentStatus;
  orphaned: boolean;
  createdBy: CanvasCommentAuthor;
  createdAt: string;
  updatedAt: string;
  resolvedBy?: CanvasCommentAuthor;
  resolvedAt?: string;
  messages: CanvasCommentMessage[];
}

// A full list can arrive after one or more writes. Keep the freshest version
// of each discussion, including other users' updates in that list.
export function mergeCommentThreads(threads: CanvasCommentThread[], saved: Iterable<CanvasCommentThread>): CanvasCommentThread[] {
  const byId = new Map(threads.map(thread => [thread.threadId, thread]));
  for (const thread of saved) {
    const listed = byId.get(thread.threadId);
    if (listed === undefined || thread.updatedAt >= listed.updatedAt) byId.set(thread.threadId, thread);
  }
  return [...byId.values()].sort((left, right) => {
    if (left.status !== right.status) return left.status === "open" ? -1 : 1;
    return right.updatedAt.localeCompare(left.updatedAt) || left.threadId.localeCompare(right.threadId);
  });
}

function object(value: unknown, path: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error(`${path} is invalid`);
  return value as Record<string, unknown>;
}

function closedObject(value: unknown, path: string, allowed: readonly string[]): Record<string, unknown> {
  const result = object(value, path);
  if (Reflect.ownKeys(result).some((key) => typeof key !== "string" || !allowed.includes(key))) throw new Error(`${path} is not closed`);
  return result;
}

function text(value: unknown, path: string): string {
  if (typeof value !== "string" || value.length === 0) throw new Error(`${path} is invalid`);
  return value;
}

function number(value: unknown, path: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) throw new Error(`${path} is invalid`);
  return value;
}

function author(value: unknown, path: string): CanvasCommentAuthor {
  const item = closedObject(value, path, ["actorId", "displayName"]);
  return { actorId: text(item["actorId"], `${path}.actorId`), displayName: text(item["displayName"], `${path}.displayName`) };
}

function anchor(value: unknown, path: string): CanvasCommentAnchor {
  const item = object(value, path);
  if (item["kind"] === "coordinate") {
    const closed = closedObject(item, path, ["kind", "x", "y"]);
    return { kind: "coordinate", x: number(closed["x"], `${path}.x`), y: number(closed["y"], `${path}.y`) };
  }
  if (item["kind"] !== "element") throw new Error(`${path}.kind is invalid`);
  const closed = closedObject(item, path, ["kind", "elementId", "localPoint"]);
  const localPoint = closed["localPoint"];
  return {
    kind: "element",
    elementId: text(closed["elementId"], `${path}.elementId`),
    ...(localPoint === undefined ? {} : {
      localPoint: (() => {
        const point = closedObject(localPoint, `${path}.localPoint`, ["x", "y"]);
        return { x: number(point["x"], `${path}.localPoint.x`), y: number(point["y"], `${path}.localPoint.y`) };
      })(),
    }),
  };
}

function message(value: unknown, path: string): CanvasCommentMessage {
  const item = closedObject(value, path, ["messageId", "author", "body", "createdAt"]);
  return {
    messageId: text(item["messageId"], `${path}.messageId`),
    author: author(item["author"], `${path}.author`),
    body: text(item["body"], `${path}.body`),
    createdAt: text(item["createdAt"], `${path}.createdAt`),
  };
}

function thread(value: unknown, path: string): CanvasCommentThread {
  const item = closedObject(value, path, ["threadId", "anchor", "status", "orphaned", "createdBy", "createdAt", "updatedAt", "resolvedBy", "resolvedAt", "messages"]);
  if (item["status"] !== "open" && item["status"] !== "resolved") throw new Error(`${path}.status is invalid`);
  if (typeof item["orphaned"] !== "boolean") throw new Error(`${path}.orphaned is invalid`);
  if (!Array.isArray(item["messages"]) || item["messages"].length === 0) throw new Error(`${path}.messages is invalid`);
  const resolvedBy = item["resolvedBy"] === undefined ? undefined : author(item["resolvedBy"], `${path}.resolvedBy`);
  const resolvedAt = item["resolvedAt"] === undefined ? undefined : text(item["resolvedAt"], `${path}.resolvedAt`);
  if ((item["status"] === "resolved") !== (resolvedBy !== undefined && resolvedAt !== undefined)) throw new Error(`${path} resolution is incoherent`);
  if (item["orphaned"] && (item["status"] !== "resolved" || object(item["anchor"], `${path}.anchor`)["kind"] !== "element")) throw new Error(`${path} orphan state is incoherent`);
  return {
    threadId: text(item["threadId"], `${path}.threadId`),
    anchor: anchor(item["anchor"], `${path}.anchor`),
    status: item["status"],
    orphaned: item["orphaned"],
    createdBy: author(item["createdBy"], `${path}.createdBy`),
    createdAt: text(item["createdAt"], `${path}.createdAt`),
    updatedAt: text(item["updatedAt"], `${path}.updatedAt`),
    ...(resolvedBy === undefined ? {} : { resolvedBy }),
    ...(resolvedAt === undefined ? {} : { resolvedAt }),
    messages: item["messages"].map((entry, index) => message(entry, `${path}.messages[${index}]`)),
  };
}

export function parseCanvasComments(value: unknown): CanvasCommentThread[] {
  const body = closedObject(value, "comments response", ["comments"]);
  if (!Array.isArray(body["comments"])) throw new Error("comments response.comments is invalid");
  return body["comments"].map((entry, index) => thread(entry, `comments response.comments[${index}]`));
}

function parseCommentMutation(value: unknown): CanvasCommentThread {
  const body = closedObject(value, "comment mutation response", ["comment", "replayed"]);
  if (typeof body["replayed"] !== "boolean") throw new Error("comment mutation response.replayed is invalid");
  return thread(body["comment"], "comment mutation response.comment");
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
    throw new Error(typeof message === "string" ? message : "Canvas comment request failed.");
  }
  return body;
}

export async function loadCanvasComments(projectId: string, boardId?: string): Promise<CanvasCommentThread[]> {
  return parseCanvasComments(await requestJson(withBoardScope(`/api/projects/${encodeURIComponent(projectId)}/comments`, boardId)));
}

export async function createCanvasComment(
  projectId: string,
  input: { anchor: CanvasCommentAnchor; body: string; idempotencyKey: string },
  boardId?: string,
): Promise<CanvasCommentThread> {
  return parseCommentMutation(await requestJson(withBoardScope(`/api/projects/${encodeURIComponent(projectId)}/comments`, boardId), {
    method: "POST",
    body: JSON.stringify(input),
  }));
}

export async function replyToCanvasComment(
  projectId: string,
  threadId: string,
  body: string,
  idempotencyKey: string,
  boardId?: string,
): Promise<CanvasCommentThread> {
  return parseCommentMutation(await requestJson(withBoardScope(`/api/projects/${encodeURIComponent(projectId)}/comments/${encodeURIComponent(threadId)}/replies`, boardId), {
    method: "POST",
    body: JSON.stringify({ body, expectedStatus: "open", idempotencyKey }),
  }));
}

export async function changeCanvasCommentStatus(
  projectId: string,
  threadId: string,
  expectedStatus: CanvasCommentStatus,
  status: CanvasCommentStatus,
  idempotencyKey: string,
  boardId?: string,
): Promise<CanvasCommentThread> {
  return parseCommentMutation(await requestJson(withBoardScope(`/api/projects/${encodeURIComponent(projectId)}/comments/${encodeURIComponent(threadId)}/status`, boardId), {
    method: "POST",
    body: JSON.stringify({ expectedStatus, status, idempotencyKey }),
  }));
}
