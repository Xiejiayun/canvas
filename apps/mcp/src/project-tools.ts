import type { CanvasNativeExportRequest, CanvasWebhookEventType, CanvasWorkflowScheduleCadence } from "@societas/canvas-sdk";
import { NativeExportValidationError, parseNativeExportRequest } from "@societas/editable-artifact-contracts/native-exports";
import {
  binaryResult, createAnnotations, idempotencySchema, integer, McpInvalidParamsError, mutateAnnotations,
  objectSchema, plainObject, readAnnotations, renderOptions, result, segment, segmentSchema, stringArray, text,
  type McpToolDefinition, type McpToolResult,
} from "./tool-support.js";
import type { CanvasMcpToolContext } from "./tools.js";

const webhookEvents: CanvasWebhookEventType[] = [
  "workflow.run.created.v1", "workflow.run.started.v1", "workflow.run.cancel_requested.v1", "workflow.run.succeeded.v1", "workflow.run.failed.v1", "workflow.run.cancelled.v1",
  "workflow.block.started.v1", "workflow.block.succeeded.v1", "workflow.block.failed.v1", "agent.task.queued.v1", "agent.attempt.completed.v1", "agent.attempt.terminal.v1", "board.transaction.accepted.v1",
];
const schedule = objectSchema({ scheduleId: segmentSchema }, ["scheduleId"]);
const job = objectSchema({ exportId: segmentSchema }, ["exportId"]);
const positive = { type: "integer", minimum: 1, maximum: 1000 };
const change = { ...mutateAnnotations, idempotentHint: false };
export const projectTools: readonly McpToolDefinition[] = [
  {
    name: "create_native_export", title: "Start native export", description: "Queue a pinned Poster (pageId for PNG/JPEG/SVG; ordered pageIds for PDF) or Scene (viewId, width, height for PNG) export. Use options {} for native files, GLB and certified STL. Poll get_native_export.",
    inputSchema: objectSchema({ artifactId: segmentSchema, revisionId: segmentSchema, idempotencyKey: idempotencySchema,
      format: { enum: ["png", "jpeg", "svg", "pdf", "poster", "scene", "glb", "stl"] }, options: renderOptions,
    }, ["artifactId", "revisionId", "format", "options", "idempotencyKey"]), annotations: createAnnotations,
  },
  { name: "get_native_export", title: "Inspect native export", description: "Read a durable export job and its renderer result or failure.", inputSchema: job, annotations: readAnnotations },
  { name: "cancel_native_export", title: "Cancel native export", description: "Cancel a pending export job.", inputSchema: job, annotations: change },
  { name: "retry_native_export", title: "Retry native export", description: "Retry an eligible export using the same pinned request.", inputSchema: job, annotations: change },
  { name: "download_native_export", title: "Download native export", description: "Download a successful export as bounded base64 by ID, not by URL.", inputSchema: job, annotations: readAnnotations },
  { name: "list_schedules", title: "List schedules", description: "List project schedules, optionally filtered by graph.", inputSchema: objectSchema({ graphId: segmentSchema }), annotations: readAnnotations },
  { name: "get_schedule", title: "Inspect schedule", description: "Read schedule status, policy, and next run.", inputSchema: schedule, annotations: readAnnotations },
  { name: "list_schedule_triggers", title: "List schedule triggers", description: "Read trigger history and the associated run IDs.", inputSchema: schedule, annotations: readAnnotations },
  {
    name: "create_schedule", title: "Schedule a workflow", description: "Schedule recurring runs only on explicit request. Daily/weekly use HH:mm and IANA time zone, weekdays 1–7. Custom uses intervalMinutes and ISO startsAt.",
    inputSchema: objectSchema({ graphId: segmentSchema, name: segmentSchema, idempotencyKey: idempotencySchema,
      cadence: objectSchema({ kind: { enum: ["daily", "weekly", "custom"] }, timeOfDay: segmentSchema, timeZone: segmentSchema,
        daysOfWeek: { type: "array", items: { type: "integer", minimum: 1, maximum: 7 }, minItems: 1, maxItems: 7, uniqueItems: true },
        intervalMinutes: { type: "integer", minimum: 60, maximum: 43200 }, startsAt: segmentSchema,
      }, ["kind"]), policy: objectSchema({ maxParallelism: positive, maxAttemptsPerBlock: positive }, ["maxParallelism", "maxAttemptsPerBlock"]),
    }, ["graphId", "name", "cadence", "idempotencyKey"]), annotations: { ...createAnnotations, openWorldHint: true },
  },
  { name: "pause_schedule", title: "Pause schedule", description: "Pause future triggers without deleting history.", inputSchema: schedule, annotations: change },
  { name: "resume_schedule", title: "Resume schedule", description: "Resume future workflow triggers.", inputSchema: schedule, annotations: { ...change, openWorldHint: true } },
  { name: "list_webhooks", title: "List webhooks", description: "List project webhook subscriptions (owner only).", inputSchema: objectSchema({}), annotations: readAnnotations },
  { name: "list_webhook_deliveries", title: "List webhook deliveries", description: "Read delivery status, optionally filtered by subscription.", inputSchema: objectSchema({ subscriptionId: segmentSchema }), annotations: readAnnotations },
  { name: "disable_webhook", title: "Disable webhook", description: "Disable an active webhook (owner only).", inputSchema: objectSchema({ subscriptionId: segmentSchema }, ["subscriptionId"]), annotations: change },
  {
    name: "create_webhook", title: "Create webhook", description: "Owner only. Send selected events to an explicitly approved HTTPS endpoint. The signing key is shown only in the App, not in model content.",
    inputSchema: objectSchema({ name: segmentSchema, endpointUrl: { type: "string", format: "uri" }, idempotencyKey: idempotencySchema,
      eventTypes: { type: "array", minItems: 1, uniqueItems: true, items: { enum: webhookEvents } },
    }, ["name", "endpointUrl", "eventTypes", "idempotencyKey"]), annotations: { ...createAnnotations, openWorldHint: true }, _meta: { ui: { visibility: ["app"] } },
  },
];

function cadence(value: unknown): CanvasWorkflowScheduleCadence {
  const input = plainObject(value, "cadence", ["kind", "daysOfWeek", "timeOfDay", "timeZone", "startsAt", "intervalMinutes"]);
  const kind = input.kind;
  if (kind === "custom" && Object.keys(input).length === 3) {
    const startsAt = text(input.startsAt, "startsAt");
    if (!Number.isFinite(Date.parse(startsAt))) throw new McpInvalidParamsError("Expected an ISO startsAt.");
    return { kind, intervalMinutes: integer(input.intervalMinutes, "intervalMinutes", 60, 43200), startsAt };
  }
  const timeOfDay = text(input.timeOfDay, "timeOfDay"), timeZone = text(input.timeZone, "timeZone");
  if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/u.test(timeOfDay)) throw new McpInvalidParamsError("Expected HH:mm.");
  if (kind === "daily" && Object.keys(input).length === 3) return { kind, timeOfDay, timeZone };
  if (kind === "weekly" && Object.keys(input).length === 4 && Array.isArray(input.daysOfWeek) && input.daysOfWeek.length && input.daysOfWeek.length <= 7 && new Set(input.daysOfWeek).size === input.daysOfWeek.length) {
    return { kind, timeOfDay, timeZone, daysOfWeek: input.daysOfWeek.map(day => integer(day, "weekday", 1, 7)) };
  }
  throw new McpInvalidParamsError("Invalid schedule cadence.");
}

export async function callProjectTool(definition: McpToolDefinition, args: unknown, context: Extract<CanvasMcpToolContext, { mode?: "project" }>): Promise<McpToolResult> {
  const input = plainObject(args, "arguments", Object.keys(definition.inputSchema.properties as object));
  const { client, projectId } = context;
  const opts = context.signal ? { signal: context.signal } : {};
  const id = (key: string) => segment(input[key], key);
  const optional = (key: string) => input[key] === undefined ? undefined : id(key);
  switch (definition.name) {
    case "create_native_export": {
      const request = { schemaVersion: 1, format: input.format, options: input.options, idempotencyKey: text(input.idempotencyKey, "idempotencyKey") };
      const scene = ["scene", "glb", "stl"].includes(String(input.format)) || (input.format === "png" && input.options && Object.hasOwn(input.options, "viewId"));
      try { parseNativeExportRequest(request, scene ? "scene" : "poster"); }
      catch (error) {
        if (error instanceof NativeExportValidationError) throw new McpInvalidParamsError(error.message);
        throw error;
      }
      return result(await client.createNativeExport(projectId, id("artifactId"), id("revisionId"), request as CanvasNativeExportRequest, opts));
    }
    case "get_native_export": return result(await client.getNativeExport(projectId, id("exportId"), opts));
    case "cancel_native_export": return result(await client.cancelNativeExport(projectId, id("exportId"), opts));
    case "retry_native_export": return result(await client.retryNativeExport(projectId, id("exportId"), opts));
    case "download_native_export": return binaryResult(await client.downloadNativeExport(projectId, id("exportId"), opts), context.maxExportBytes ?? 8 * 1024 * 1024);
    case "list_schedules": return result(await client.listSchedules(projectId, optional("graphId"), opts));
    case "get_schedule": return result(await client.getSchedule(projectId, id("scheduleId"), opts));
    case "list_schedule_triggers": return result(await client.listScheduleTriggers(projectId, id("scheduleId"), opts));
    case "pause_schedule": return result(await client.pauseSchedule(projectId, id("scheduleId"), opts));
    case "resume_schedule": return result(await client.resumeSchedule(projectId, id("scheduleId"), opts));
    case "create_schedule": {
      const policy = input.policy === undefined ? undefined : plainObject(input.policy, "policy", ["maxParallelism", "maxAttemptsPerBlock"]);
      return result(await client.createSchedule(projectId, id("graphId"), {
        name: text(input.name, "name"), cadence: cadence(input.cadence), idempotencyKey: text(input.idempotencyKey, "idempotencyKey"),
        ...(policy ? { policy: { maxParallelism: integer(policy.maxParallelism, "maxParallelism", 1, 1000), maxAttemptsPerBlock: integer(policy.maxAttemptsPerBlock, "maxAttemptsPerBlock", 1, 1000) } } : {}),
      }, opts));
    }
    case "list_webhooks": return result(await client.listWebhooks(projectId, opts));
    case "list_webhook_deliveries": return result(await client.listWebhookDeliveries(projectId, optional("subscriptionId"), opts));
    case "disable_webhook": return result(await client.disableWebhook(projectId, id("subscriptionId"), opts));
    case "create_webhook": {
      const eventTypes = stringArray(input.eventTypes, "eventTypes", webhookEvents.length) as CanvasWebhookEventType[];
      if (!eventTypes.length || new Set(eventTypes).size !== eventTypes.length || eventTypes.some(type => !webhookEvents.includes(type))) throw new McpInvalidParamsError("Select unique webhook event types.");
      const endpointUrl = text(input.endpointUrl, "endpointUrl", 2048);
      const endpoint = URL.canParse(endpointUrl) ? new URL(endpointUrl) : undefined;
      if (!endpoint || endpoint.protocol !== "https:" || endpoint.username || endpoint.password || endpoint.hash) throw new McpInvalidParamsError("Use an HTTPS endpoint without credentials or fragment.");
      const { webhook, secret } = await client.createWebhook(projectId, { name: text(input.name, "name"), endpointUrl, eventTypes, idempotencyKey: text(input.idempotencyKey, "idempotencyKey") }, opts);
      return { ...result({ webhook: webhook! }), _meta: { signingSecret: secret } };
    }
    default: throw new McpInvalidParamsError("Unknown project tool.");
  }
}
