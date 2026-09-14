import { rejectAgentLifecycleTransport } from "./errors.js";
import type {
  CreateAgentTaskBody,
  DecodedAgentLifecycleRequest,
} from "./types.js";

const ENVELOPE_KEYS = new Set(["method", "path", "body"]);
const CREATE_KEYS = new Set([
  "capability",
  "structuredIntent",
  "rawPromptRef",
  "selectionProjection",
  "contextRevisionId",
  "designSystemRevisionId",
  "baseBoardRevision",
  "visibility",
  "idempotencyKey",
]);
const CREATE_REQUIRED_KEYS = [
  "capability",
  "structuredIntent",
  "selectionProjection",
  "contextRevisionId",
  "baseBoardRevision",
  "visibility",
  "idempotencyKey",
] as const;

const CREATE_PATH = /^\/api\/boards\/([^/]+)\/agent-tasks$/;
const TASK_PATH = /^\/api\/boards\/([^/]+)\/agent-tasks\/([^/]+)$/;
const EVENTS_PATH = /^\/api\/boards\/([^/]+)\/agent-tasks\/([^/]+)\/events$/;
const CANDIDATE_SETS_PATH =
  /^\/api\/boards\/([^/]+)\/agent-tasks\/([^/]+)\/candidate-sets$/;
const RETRY_PATH = /^\/api\/boards\/([^/]+)\/agent-tasks\/([^/]+)\/retry$/;
const CANCEL_PATH = /^\/api\/boards\/([^/]+)\/agent-tasks\/([^/]+)\/cancel$/;

type RecordValue = Record<string, unknown>;

function objectAt(value: unknown, path: string, name: string): RecordValue {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    rejectAgentLifecycleTransport(`${name} must be an object`, path);
  }
  return value as RecordValue;
}

function requireString(value: unknown, path: string): string {
  if (typeof value !== "string" || value.length === 0) {
    rejectAgentLifecycleTransport("field must be a non-empty string", path);
  }
  return value;
}

function routeSegment(value: string): string {
  try {
    const decoded = decodeURIComponent(value);
    if (decoded.length === 0 || decoded.includes("/")) throw new Error("invalid route segment");
    return decoded;
  } catch {
    rejectAgentLifecycleTransport("route segment must be valid percent-encoded text", "$.path");
  }
}

function routeIds(match: RegExpExecArray): { boardId: string; taskId: string } {
  return {
    boardId: routeSegment(requireString(match[1], "$.path")),
    taskId: routeSegment(requireString(match[2], "$.path")),
  };
}

function assertOnlyKeys(value: RecordValue, keys: Set<string>, path: string): void {
  for (const key of Object.keys(value)) {
    if (!keys.has(key)) {
      rejectAgentLifecycleTransport("field is not allowed", `${path}.${key}`);
    }
  }
}

function expectedVersionBody(value: unknown): number {
  const body = objectAt(value, "$.body", "body");
  assertOnlyKeys(body, new Set(["expectedVersion"]), "$.body");
  if (!("expectedVersion" in body)) {
    rejectAgentLifecycleTransport("field is required", "$.body.expectedVersion");
  }
  const expectedVersion = body["expectedVersion"];
  if (!Number.isSafeInteger(expectedVersion) || (expectedVersion as number) < 1) {
    rejectAgentLifecycleTransport(
      "expectedVersion must be a positive safe integer",
      "$.body.expectedVersion",
    );
  }
  return expectedVersion as number;
}

function createBody(value: unknown): CreateAgentTaskBody {
  const body = objectAt(value, "$.body", "body");
  assertOnlyKeys(body, CREATE_KEYS, "$.body");
  for (const key of CREATE_REQUIRED_KEYS) {
    if (!(key in body)) {
      rejectAgentLifecycleTransport("field is required", `$.body.${key}`);
    }
  }
  return body as unknown as CreateAgentTaskBody;
}

function parseAfterSequence(query: string): number | undefined {
  if (query.length === 0) return undefined;
  const pairs = query.split("&");
  if (pairs.length !== 1) {
    rejectAgentLifecycleTransport(
      "events route accepts only afterSequence",
      "$.path",
    );
  }
  const [key, rawValue] = pairs[0]!.split("=", 2);
  if (key !== "afterSequence" || rawValue === undefined || rawValue.length === 0) {
    rejectAgentLifecycleTransport(
      "events query must be afterSequence={non-negative integer}",
      "$.path",
    );
  }
  const value = Number(rawValue);
  if (!Number.isSafeInteger(value) || value < 0) {
    rejectAgentLifecycleTransport(
      "afterSequence must be a non-negative safe integer",
      "$.path",
    );
  }
  return value;
}

export function decodeAgentLifecycleRequest(
  raw: unknown,
): DecodedAgentLifecycleRequest {
  const envelope = objectAt(raw, "$", "request envelope");
  assertOnlyKeys(envelope, ENVELOPE_KEYS, "$");
  const method = requireString(envelope["method"], "$.method");
  const rawPath = requireString(envelope["path"], "$.path");
  const separator = rawPath.indexOf("?");
  const path = separator === -1 ? rawPath : rawPath.slice(0, separator);
  const query = separator === -1 ? "" : rawPath.slice(separator + 1);

  const create = CREATE_PATH.exec(path);
  if (create !== null) {
    if (method !== "POST") {
      rejectAgentLifecycleTransport("create route requires POST", "$.method");
    }
    if (!("body" in envelope)) {
      rejectAgentLifecycleTransport("field is required", "$.body");
    }
    if (query.length > 0) {
      rejectAgentLifecycleTransport("create route does not accept a query", "$.path");
    }
    return {
      kind: "create",
      boardId: routeSegment(requireString(create[1], "$.path")),
      body: createBody(envelope["body"]),
    };
  }

  const events = EVENTS_PATH.exec(path);
  if (events !== null) {
    if (method !== "GET") {
      rejectAgentLifecycleTransport("events route requires GET", "$.method");
    }
    if ("body" in envelope) {
      rejectAgentLifecycleTransport("GET routes do not accept a body", "$.body");
    }
    const ids = routeIds(events);
    const afterSequence = parseAfterSequence(query);
    return {
      kind: "events",
      ...ids,
      ...(afterSequence === undefined ? {} : { afterSequence }),
    };
  }

  const candidateSets = CANDIDATE_SETS_PATH.exec(path);
  if (candidateSets !== null) {
    if (method !== "GET") {
      rejectAgentLifecycleTransport("candidate-sets route requires GET", "$.method");
    }
    if ("body" in envelope) {
      rejectAgentLifecycleTransport("GET routes do not accept a body", "$.body");
    }
    if (query.length > 0) {
      rejectAgentLifecycleTransport(
        "candidate-sets route does not accept a query",
        "$.path",
      );
    }
    return { kind: "candidateSets", ...routeIds(candidateSets) };
  }

  const retry = RETRY_PATH.exec(path);
  if (retry !== null) {
    if (method !== "POST") {
      rejectAgentLifecycleTransport("retry route requires POST", "$.method");
    }
    if (!("body" in envelope)) {
      rejectAgentLifecycleTransport("field is required", "$.body");
    }
    if (query.length > 0) {
      rejectAgentLifecycleTransport("retry route does not accept a query", "$.path");
    }
    return {
      kind: "retry",
      ...routeIds(retry),
      expectedVersion: expectedVersionBody(envelope["body"]),
    };
  }

  const cancel = CANCEL_PATH.exec(path);
  if (cancel !== null) {
    if (method !== "POST") {
      rejectAgentLifecycleTransport("cancel route requires POST", "$.method");
    }
    if (!("body" in envelope)) {
      rejectAgentLifecycleTransport("field is required", "$.body");
    }
    if (query.length > 0) {
      rejectAgentLifecycleTransport("cancel route does not accept a query", "$.path");
    }
    return {
      kind: "cancel",
      ...routeIds(cancel),
      expectedVersion: expectedVersionBody(envelope["body"]),
    };
  }

  const read = TASK_PATH.exec(path);
  if (read !== null) {
    if (method !== "GET") {
      rejectAgentLifecycleTransport("task read route requires GET", "$.method");
    }
    if ("body" in envelope) {
      rejectAgentLifecycleTransport("GET routes do not accept a body", "$.body");
    }
    if (query.length > 0) {
      rejectAgentLifecycleTransport("task read route does not accept a query", "$.path");
    }
    return { kind: "read", ...routeIds(read) };
  }

  rejectAgentLifecycleTransport("path does not match a lifecycle route", "$.path");
}
