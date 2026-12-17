import { createHash } from "node:crypto";
import type { CanvasArtifactMutation, CanvasNativeExportRequest, CanvasWebhookEventType, CanvasWorkflowScheduleCadence } from "@societas/canvas-sdk";
import { NativeExportValidationError, parseNativeExportRequest } from "@societas/editable-artifact-contracts/native-exports";
import { projectTools, webhookEvents } from "./project-tool-definitions.js";
import { defaultDocumentSize, STARTER_DOCUMENT_KINDS, starterDocument, type StarterDocumentKind } from "./starter-documents.js";
import {
  binaryResult, integer, McpInvalidParamsError, plainObject, result, segment, stringArray, text,
  type McpToolDefinition, type McpToolResult,
} from "./tool-support.js";
import type { CanvasMcpToolContext } from "./tools.js";

export { projectTools };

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

function createDocumentMutation(input: Record<string, unknown>, boardId: string): CanvasArtifactMutation {
  const rawKind = text(input.kind, "kind");
  if (!(STARTER_DOCUMENT_KINDS as readonly string[]).includes(rawKind)) {
    throw new McpInvalidParamsError("kind must be html, ui, diagram, blank, poster or scene.");
  }
  const kind = rawKind as StarterDocumentKind;
  const name = text(input.name, "name").trim();
  if (!name) throw new McpInvalidParamsError("name must be a non-empty string.");
  const mutationId = text(input.mutationId, "mutationId");
  const clientTimestamp = text(input.clientTimestamp, "clientTimestamp");
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/u.test(clientTimestamp) || !Number.isFinite(Date.parse(clientTimestamp))) {
    throw new McpInvalidParamsError("clientTimestamp must be an ISO UTC timestamp.");
  }
  const canonicalTimestamp = new Date(clientTimestamp).toISOString();
  const key = createHash("sha256").update(JSON.stringify([boardId, mutationId])).digest("hex").slice(0, 32);
  const artifactId = input.artifactId === undefined ? `${kind}-${key}` : segment(input.artifactId, "artifactId");
  const placementId = input.placementId === undefined ? `doc-${key}` : segment(input.placementId, "placementId");
  const parentId = input.parentId === undefined ? undefined : segment(input.parentId, "parentId");
  const defaults = defaultDocumentSize(kind);
  const coord = (field: "x" | "y" | "width" | "height", fallback: number): number => {
    const value = input[field] === undefined ? fallback : input[field];
    if (typeof value !== "number" || !Number.isFinite(value) || ((field === "width" || field === "height") && value <= 0)) {
      throw new McpInvalidParamsError(`Invalid ${field}.`);
    }
    return value;
  };
  const document = starterDocument(kind, name, artifactId, canonicalTimestamp);
  return {
    operation: "create",
    mutationId,
    clientTimestamp,
    resources: [],
    placement: {
      placementId,
      x: coord("x", 0),
      y: coord("y", 0),
      width: coord("width", defaults.width),
      height: coord("height", defaults.height),
      ...(parentId === undefined ? {} : { parentId }),
    },
    document: document as unknown as CanvasArtifactMutation extends { document: infer D } ? D : never,
  } as CanvasArtifactMutation;
}

export async function callProjectTool(definition: McpToolDefinition, args: unknown, context: Extract<CanvasMcpToolContext, { mode?: "project" }>): Promise<McpToolResult> {
  const input = plainObject(args, "arguments", Object.keys(definition.inputSchema.properties as object));
  const { client, projectId } = context;
  const opts = context.signal ? { signal: context.signal } : {};
  const id = (key: string) => segment(input[key], key);
  const optional = (key: string) => input[key] === undefined ? undefined : id(key);
  switch (definition.name) {
    case "create_document": {
      const boardId = id("boardId");
      return result(await client.mutateArtifact(projectId, boardId, createDocumentMutation(input, boardId), opts));
    }
    case "create_native_export": {
      const artifactId = id("artifactId");
      const revisionId = id("revisionId");
      const options = input.options;
      const optionsObj = options !== null && typeof options === "object" && !Array.isArray(options)
        ? options as Record<string, unknown>
        : undefined;
      const request = { schemaVersion: 1, format: input.format, options, idempotencyKey: text(input.idempotencyKey, "idempotencyKey") };
      const scene = ["scene", "glb", "stl"].includes(String(input.format))
        || (input.format === "png" && optionsObj !== undefined && (
          Object.hasOwn(optionsObj, "viewId")
          || Object.hasOwn(optionsObj, "width")
          || Object.hasOwn(optionsObj, "height")
        ));
      try { parseNativeExportRequest(request, scene ? "scene" : "poster"); }
      catch (error) {
        if (error instanceof NativeExportValidationError) throw new McpInvalidParamsError(error.message);
        throw error;
      }
      return result(await client.createNativeExport(projectId, artifactId, revisionId, request as CanvasNativeExportRequest, opts));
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
