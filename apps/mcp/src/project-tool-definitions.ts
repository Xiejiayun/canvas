import type { CanvasWebhookEventType } from "@societas/canvas-sdk";
import { STARTER_DOCUMENT_KINDS } from "./starter-documents.js";
import {
  createAnnotations, idempotencySchema, mutateAnnotations, objectSchema,
  readAnnotations, renderOptions, segmentSchema, type McpToolDefinition,
} from "./tool-support.js";

export const webhookEvents: CanvasWebhookEventType[] = [
  "workflow.run.created.v1", "workflow.run.started.v1", "workflow.run.cancel_requested.v1", "workflow.run.succeeded.v1", "workflow.run.failed.v1", "workflow.run.cancelled.v1",
  "workflow.block.started.v1", "workflow.block.succeeded.v1", "workflow.block.failed.v1", "agent.task.queued.v1", "agent.attempt.completed.v1", "agent.attempt.terminal.v1", "board.transaction.accepted.v1",
];

const schedule = objectSchema({ scheduleId: segmentSchema }, ["scheduleId"]);
const job = objectSchema({ exportId: segmentSchema }, ["exportId"]);
const positive = { type: "integer", minimum: 1, maximum: 1000 };
const change = { ...mutateAnnotations, idempotentHint: false };
const timestamp = { type: "string", format: "date-time", description: "UTC ISO timestamp; reuse verbatim on retry." };
const bounds = {
  x: { type: "number" },
  y: { type: "number" },
  width: { type: "number", exclusiveMinimum: 0 },
  height: { type: "number", exclusiveMinimum: 0 },
};

export const projectTools: readonly McpToolDefinition[] = [
  {
    name: "create_document",
    title: "Create starter document on Canvas",
    description: "Create a valid starter html, ui, diagram, blank, poster or scene document and place it on the specified project Canvas without a model call. Reuse mutationId and clientTimestamp on retry. Edit later via get_resource_revision and mutate_artifact save.",
    inputSchema: objectSchema({
      boardId: segmentSchema,
      kind: { enum: [...STARTER_DOCUMENT_KINDS] },
      name: segmentSchema,
      artifactId: segmentSchema,
      placementId: segmentSchema,
      parentId: segmentSchema,
      ...bounds,
      mutationId: idempotencySchema,
      clientTimestamp: timestamp,
    }, ["boardId", "kind", "name", "mutationId", "clientTimestamp"]),
    annotations: createAnnotations,
  },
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
