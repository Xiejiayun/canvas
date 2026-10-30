import { randomUUID } from "node:crypto";

import {
  WorkflowScheduleStoreError,
  type ChangeWorkflowScheduleStatusInput,
  type CreateWorkflowScheduleInput,
  type WorkflowSchedule,
  type WorkflowScheduleCadence,
  type WorkflowSchedulePolicy,
  type WorkflowScheduleTrigger,
} from "@societas/persistence-postgres";
import {
  assertWorkflowGraphRunnable,
  type WorkflowGraphDocument,
} from "@societas/workflow-graph";

import type { ProductRequestIdentity } from "./google-auth-store.js";
import type { ProjectAccess } from "./project-access.js";
import { nextWorkflowScheduleOccurrence } from "./workflow-schedule-recurrence.js";

const COLLECTION_PATH = /^\/api\/projects\/([^/]+)\/workflow-schedules$/u;
const CREATE_PATH = /^\/api\/projects\/([^/]+)\/workflows\/([^/]+)\/schedules$/u;
const SCHEDULE_PATH = /^\/api\/projects\/([^/]+)\/workflow-schedules\/([^/]+)(\/pause|\/resume|\/triggers)?$/u;
const NO_STORE = { "cache-control": "no-store" } as const;

export interface WorkflowScheduleHandlerPort {
  schedules: {
    getSchedule(tenantId: string, projectId: string, scheduleId: string): Promise<WorkflowSchedule | undefined>;
    listSchedules(tenantId: string, projectId: string, graphId?: string): Promise<WorkflowSchedule[]>;
    listTriggers(tenantId: string, projectId: string, scheduleId: string): Promise<WorkflowScheduleTrigger[]>;
    createSchedule(input: CreateWorkflowScheduleInput): Promise<{ created: boolean; schedule: WorkflowSchedule }>;
    pauseSchedule(input: ChangeWorkflowScheduleStatusInput): Promise<WorkflowSchedule>;
    resumeSchedule(input: ChangeWorkflowScheduleStatusInput): Promise<WorkflowSchedule>;
  };
  graphs: {
    getCurrentGraph(projectId: string, graphId: string): Promise<WorkflowGraphDocument | undefined>;
  };
}

interface RequestEnvelope {
  method: string;
  path: string;
  body?: unknown;
}

interface HandlerResponse {
  statusCode: number;
  body: unknown;
  headers: Record<string, string>;
}

type ScheduleRoute =
  | { kind: "collection"; projectId: string; graphId?: string }
  | { kind: "create"; projectId: string; graphId: string }
  | { kind: "schedule" | "pause" | "resume" | "triggers"; projectId: string; scheduleId: string };

function rejection(statusCode: number, code: string, message: string, detail?: Record<string, unknown>): HandlerResponse {
  return {
    statusCode,
    body: { rejection: { code, message, ...(detail === undefined ? {} : { detail }) } },
    headers: NO_STORE,
  };
}

function envelope(raw: unknown): RequestEnvelope | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
  const input = raw as Record<string, unknown>;
  if (Reflect.ownKeys(input).some((key) => typeof key !== "string" || !["method", "path", "body"].includes(key))) return undefined;
  if (typeof input["method"] !== "string" || typeof input["path"] !== "string") return undefined;
  return {
    method: input["method"].toUpperCase(),
    path: input["path"],
    ...(input["body"] === undefined ? {} : { body: input["body"] }),
  };
}

function decoded(value: string): string | undefined {
  try {
    const result = decodeURIComponent(value);
    return result.length > 0 && result.length <= 240 && !result.includes("/") ? result : undefined;
  } catch {
    return undefined;
  }
}

function route(path: string): ScheduleRoute | undefined {
  let parsed: URL;
  try {
    parsed = new URL(path, "http://canvas.local");
  } catch {
    return undefined;
  }
  const collection = COLLECTION_PATH.exec(parsed.pathname);
  if (collection !== null) {
    const projectId = decoded(collection[1]!);
    const graphIds = parsed.searchParams.getAll("graphId");
    if (projectId === undefined || [...parsed.searchParams.keys()].some((key) => key !== "graphId") || graphIds.length > 1) return undefined;
    const graphId = graphIds[0] === undefined ? undefined : decoded(graphIds[0]);
    if (graphIds[0] !== undefined && graphId === undefined) return undefined;
    return { kind: "collection", projectId, ...(graphId === undefined ? {} : { graphId }) };
  }
  if (parsed.search !== "") return undefined;
  const create = CREATE_PATH.exec(parsed.pathname);
  if (create !== null) {
    const projectId = decoded(create[1]!);
    const graphId = decoded(create[2]!);
    return projectId === undefined || graphId === undefined ? undefined : { kind: "create", projectId, graphId };
  }
  const schedule = SCHEDULE_PATH.exec(parsed.pathname);
  if (schedule === null) return undefined;
  const projectId = decoded(schedule[1]!);
  const scheduleId = decoded(schedule[2]!);
  if (projectId === undefined || scheduleId === undefined) return undefined;
  const action = schedule[3];
  const kind = action === "/pause" ? "pause" : action === "/resume" ? "resume" : action === "/triggers" ? "triggers" : "schedule";
  return { kind, projectId, scheduleId };
}

export function isWorkflowScheduleRequest(raw: unknown): boolean {
  const request = envelope(raw);
  if (request === undefined) return false;
  if (route(request.path) !== undefined) return true;
  return /^\/api\/projects\/[^/]+\/(?:workflow-schedules|workflows\/[^/]+\/schedules)(?:\/|$)/u.test(request.path.split("?", 1)[0] ?? "");
}

function body(raw: unknown, allowed: readonly string[]): Record<string, unknown> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new TypeError("Request body must be an object.");
  const input = raw as Record<string, unknown>;
  if (Reflect.ownKeys(input).some((key) => typeof key !== "string" || !allowed.includes(key))) {
    throw new TypeError("Request body contains an unsupported field.");
  }
  return input;
}

function text(value: unknown, field: string, maximum = 240): string {
  if (typeof value !== "string" || value.trim().length === 0 || value.length > maximum) {
    throw new TypeError(`${field} must be a bounded non-empty string.`);
  }
  return value.trim();
}

function integer(value: unknown, field: string, minimum: number, maximum: number): number {
  if (!Number.isSafeInteger(value) || (value as number) < minimum || (value as number) > maximum) {
    throw new TypeError(`${field} must be an integer from ${minimum} through ${maximum}.`);
  }
  return value as number;
}

function timestamp(value: unknown, field: string): string {
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) throw new TypeError(`${field} must be an ISO timestamp.`);
  return new Date(value).toISOString();
}

function cadence(value: unknown): WorkflowScheduleCadence {
  const input = body(value, ["kind", "timeOfDay", "timeZone", "daysOfWeek", "intervalMinutes", "startsAt"]);
  if (input["kind"] === "daily") {
    const daily = body(value, ["kind", "timeOfDay", "timeZone"]);
    return {
      kind: "daily",
      timeOfDay: text(daily["timeOfDay"], "cadence.timeOfDay", 5),
      timeZone: text(daily["timeZone"], "cadence.timeZone", 120),
    };
  }
  if (input["kind"] === "weekly") {
    const weekly = body(value, ["kind", "daysOfWeek", "timeOfDay", "timeZone"]);
    if (!Array.isArray(weekly["daysOfWeek"]) || weekly["daysOfWeek"].length < 1 || weekly["daysOfWeek"].length > 7) {
      throw new TypeError("cadence.daysOfWeek must contain 1 through 7 ISO weekdays.");
    }
    const daysOfWeek = weekly["daysOfWeek"].map((day) => integer(day, "cadence.daysOfWeek[]", 1, 7));
    if (new Set(daysOfWeek).size !== daysOfWeek.length) throw new TypeError("cadence.daysOfWeek must not contain duplicates.");
    return {
      kind: "weekly",
      daysOfWeek: daysOfWeek.sort((left, right) => left - right),
      timeOfDay: text(weekly["timeOfDay"], "cadence.timeOfDay", 5),
      timeZone: text(weekly["timeZone"], "cadence.timeZone", 120),
    };
  }
  if (input["kind"] === "custom") {
    const custom = body(value, ["kind", "intervalMinutes", "startsAt"]);
    return {
      kind: "custom",
      intervalMinutes: integer(custom["intervalMinutes"], "cadence.intervalMinutes", 60, 43_200),
      startsAt: timestamp(custom["startsAt"], "cadence.startsAt"),
    };
  }
  throw new TypeError("cadence.kind must be daily, weekly, or custom.");
}

function policy(value: unknown): WorkflowSchedulePolicy {
  if (value === undefined) return { maxParallelism: 4, maxAttemptsPerBlock: 2 };
  const input = body(value, ["maxParallelism", "maxAttemptsPerBlock"]);
  return {
    maxParallelism: integer(input["maxParallelism"], "policy.maxParallelism", 1, 32),
    maxAttemptsPerBlock: integer(input["maxAttemptsPerBlock"], "policy.maxAttemptsPerBlock", 1, 5),
  };
}

function scheduleView(value: WorkflowSchedule) {
  const { tenantId: _tenantId, ...schedule } = value;
  void _tenantId;
  return structuredClone(schedule);
}

function triggerView(value: WorkflowScheduleTrigger) {
  const { tenantId: _tenantId, ...trigger } = value;
  void _tenantId;
  return structuredClone(trigger);
}

function storeError(error: WorkflowScheduleStoreError): HandlerResponse {
  switch (error.code) {
    case "invalid_record": return rejection(400, "invalid_schedule_request", error.message);
    case "missing_record":
    case "missing_creator":
    case "missing_graph": return rejection(404, "resource_not_found", "Resource not found.");
    case "quota_exceeded": return rejection(409, "workflow_schedule_quota_exceeded", error.message);
    case "stale_lease": return rejection(409, "workflow_schedule_busy", error.message);
    case "conflicting_record": return rejection(409, "workflow_schedule_conflict", error.message);
  }
}

export function createWorkflowScheduleHandler(
  port: WorkflowScheduleHandlerPort,
  config: { tenantId: string; projectId: string; boardId?: string },
  identitySource: { now(): string; newId(): string } = { now: () => new Date().toISOString(), newId: randomUUID },
) {
  return async (raw: unknown, identity: ProductRequestIdentity, access: ProjectAccess): Promise<HandlerResponse> => {
    const request = envelope(raw);
    const target = request === undefined ? undefined : route(request.path);
    if (request === undefined) return rejection(400, "invalid_schedule_request", "Request must be a closed HTTP envelope.");
    if (target === undefined || target.projectId !== config.projectId || access.projectId !== target.projectId) {
      return rejection(404, "resource_not_found", "Resource not found.");
    }
    if (identity.authMethod === "service") return rejection(404, "resource_not_found", "Resource not found.");
    const mutation = target.kind === "create" || target.kind === "pause" || target.kind === "resume";
    if (mutation && !access.capabilities.edit) {
      return rejection(403, "insufficient_project_role", "Only a Project owner or editor can manage schedules.", {
        actualRole: access.role,
        requiredRoles: ["owner", "editor"],
      });
    }
    try {
      if (config.boardId !== undefined && "scheduleId" in target) {
        const schedule = await port.schedules.getSchedule(config.tenantId, config.projectId, target.scheduleId);
        const graph = schedule === undefined ? undefined : await port.graphs.getCurrentGraph(config.projectId, schedule.graphId);
        if (graph?.boardId !== config.boardId) return rejection(404, "resource_not_found", "Resource not found.");
      }
      if (target.kind === "collection" && request.method === "GET") {
        const schedules = await port.schedules.listSchedules(config.tenantId, config.projectId, target.graphId);
        const visible = config.boardId === undefined ? schedules : (await Promise.all(schedules.map(async (schedule) =>
          (await port.graphs.getCurrentGraph(config.projectId, schedule.graphId))?.boardId === config.boardId ? schedule : undefined,
        ))).filter((schedule): schedule is WorkflowSchedule => schedule !== undefined);
        return {
          statusCode: 200,
          body: {
            schemaVersion: 1,
            schedules: visible.map(scheduleView),
          },
          headers: NO_STORE,
        };
      }
      if (target.kind === "create" && request.method === "POST") {
        const input = body(request.body, ["name", "cadence", "policy", "idempotencyKey"]);
        const graph = await port.graphs.getCurrentGraph(config.projectId, target.graphId);
        if (graph === undefined || (config.boardId !== undefined && graph.boardId !== config.boardId)) return rejection(404, "resource_not_found", "Resource not found.");
        try {
          assertWorkflowGraphRunnable(graph);
        } catch (error) {
          return rejection(422, "workflow_graph_not_runnable", "Workflow graph is incomplete or invalid.", {
            reason: error instanceof Error ? error.message : String(error),
          });
        }
        const createdAt = identitySource.now();
        const parsedCadence = cadence(input["cadence"]);
        const created = await port.schedules.createSchedule({
          tenantId: config.tenantId,
          projectId: config.projectId,
          scheduleId: identitySource.newId(),
          graphId: target.graphId,
          name: text(input["name"], "name", 80),
          cadence: parsedCadence,
          policy: policy(input["policy"]),
          nextRunAt: nextWorkflowScheduleOccurrence(parsedCadence, createdAt),
          actorId: identity.actorId,
          idempotencyKey: text(input["idempotencyKey"], "idempotencyKey", 512),
          createdAt,
        });
        return {
          statusCode: created.created ? 201 : 200,
          body: { schemaVersion: 1, schedule: scheduleView(created.schedule) },
          headers: NO_STORE,
        };
      }
      if (target.kind === "schedule" && request.method === "GET") {
        const schedule = await port.schedules.getSchedule(config.tenantId, config.projectId, target.scheduleId);
        return schedule === undefined
          ? rejection(404, "resource_not_found", "Resource not found.")
          : { statusCode: 200, body: { schemaVersion: 1, schedule: scheduleView(schedule) }, headers: NO_STORE };
      }
      if (target.kind === "triggers" && request.method === "GET") {
        const schedule = await port.schedules.getSchedule(config.tenantId, config.projectId, target.scheduleId);
        if (schedule === undefined) return rejection(404, "resource_not_found", "Resource not found.");
        return {
          statusCode: 200,
          body: {
            schemaVersion: 1,
            schedule: scheduleView(schedule),
            triggers: (await port.schedules.listTriggers(config.tenantId, config.projectId, target.scheduleId)).map(triggerView),
          },
          headers: NO_STORE,
        };
      }
      if ((target.kind === "pause" || target.kind === "resume") && request.method === "POST") {
        body(request.body, []);
        const changedAt = identitySource.now();
        let schedule: WorkflowSchedule;
        if (target.kind === "pause") {
          schedule = await port.schedules.pauseSchedule({
            tenantId: config.tenantId,
            projectId: config.projectId,
            scheduleId: target.scheduleId,
            actorId: identity.actorId,
            changedAt,
          });
        } else {
          const current = await port.schedules.getSchedule(config.tenantId, config.projectId, target.scheduleId);
          if (current === undefined) return rejection(404, "resource_not_found", "Resource not found.");
          schedule = await port.schedules.resumeSchedule({
            tenantId: config.tenantId,
            projectId: config.projectId,
            scheduleId: target.scheduleId,
            actorId: identity.actorId,
            changedAt,
            nextRunAt: nextWorkflowScheduleOccurrence(current.cadence, changedAt),
          });
        }
        return { statusCode: 200, body: { schemaVersion: 1, schedule: scheduleView(schedule) }, headers: NO_STORE };
      }
      return rejection(405, "method_not_allowed", "Method not allowed.");
    } catch (error) {
      if (error instanceof WorkflowScheduleStoreError) return storeError(error);
      if (error instanceof TypeError || error instanceof RangeError) return rejection(400, "invalid_schedule_request", error.message);
      throw error;
    }
  };
}
