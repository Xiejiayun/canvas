import {
  PROJECT_WEBHOOK_EVENT_TYPES,
  ProjectWebhookStoreError,
  type CreateProjectWebhookSubscriptionInput,
  type ProjectWebhookDelivery,
  type ProjectWebhookEventType,
  type ProjectWebhookSubscription,
} from "@societas/persistence-postgres";
import { randomUUID } from "node:crypto";
import { isIP } from "node:net";

import type { ProductRequestIdentity } from "./google-auth-store.js";
import type { ProjectAccess } from "./project-access.js";
import { deriveProjectWebhookSecret } from "./project-webhook.js";
import { isPublicResearchAddress } from "./research-url-importer.js";

const COLLECTION_PATH = /^\/api\/projects\/([^/]+)\/webhooks$/u;
const DISABLE_PATH = /^\/api\/projects\/([^/]+)\/webhooks\/([^/]+)\/disable$/u;
const DELIVERIES_PATH = /^\/api\/projects\/([^/]+)\/webhooks\/([^/]+)\/deliveries$/u;
const ALL_DELIVERIES_PATH = /^\/api\/projects\/([^/]+)\/webhook-deliveries$/u;
const NO_STORE = { "cache-control": "no-store" } as const;

export interface ProjectWebhookHandlerPort {
  listSubscriptions(tenantId: string, projectId: string): Promise<ProjectWebhookSubscription[]>;
  createSubscription(input: CreateProjectWebhookSubscriptionInput): Promise<{ created: boolean; subscription: ProjectWebhookSubscription }>;
  disableSubscription(input: { tenantId: string; projectId: string; subscriptionId: string; disabledBy: string; disabledAt: string }): Promise<ProjectWebhookSubscription>;
  listDeliveries(tenantId: string, projectId: string, subscriptionId?: string): Promise<ProjectWebhookDelivery[]>;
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

type Route =
  | { kind: "collection"; projectId: string }
  | { kind: "disable"; projectId: string; subscriptionId: string }
  | { kind: "deliveries"; projectId: string; subscriptionId?: string };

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

function route(path: string): Route | undefined {
  const pathname = path.split("?", 1)[0] ?? "";
  const collection = COLLECTION_PATH.exec(pathname);
  if (collection !== null) {
    const projectId = decoded(collection[1]!);
    return projectId === undefined ? undefined : { kind: "collection", projectId };
  }
  const allDeliveries = ALL_DELIVERIES_PATH.exec(pathname);
  if (allDeliveries !== null) {
    const projectId = decoded(allDeliveries[1]!);
    return projectId === undefined ? undefined : { kind: "deliveries", projectId };
  }
  const deliveries = DELIVERIES_PATH.exec(pathname);
  if (deliveries !== null) {
    const projectId = decoded(deliveries[1]!);
    const subscriptionId = decoded(deliveries[2]!);
    return projectId === undefined || subscriptionId === undefined
      ? undefined
      : { kind: "deliveries", projectId, subscriptionId };
  }
  const disable = DISABLE_PATH.exec(pathname);
  if (disable !== null) {
    const projectId = decoded(disable[1]!);
    const subscriptionId = decoded(disable[2]!);
    return projectId === undefined || subscriptionId === undefined
      ? undefined
      : { kind: "disable", projectId, subscriptionId };
  }
  return undefined;
}

export function isProjectWebhookRequest(raw: unknown): boolean {
  const request = envelope(raw);
  if (request === undefined) return false;
  if (route(request.path) !== undefined) return true;
  return /^\/api\/projects\/[^/]+\/(?:webhooks|webhook-deliveries)(?:\/|$)/u.test(request.path.split("?", 1)[0] ?? "");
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

function endpointUrl(value: unknown, production: boolean): string {
  const raw = text(value, "endpointUrl", 2_048);
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new TypeError("endpointUrl must be an absolute URL.");
  }
  const loopbackHttp = !production
    && parsed.protocol === "http:"
    && (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost" || parsed.hostname === "[::1]");
  if (
    (parsed.protocol !== "https:" && !loopbackHttp)
    || parsed.username !== ""
    || parsed.password !== ""
    || parsed.hash !== ""
    || (production && parsed.port !== "")
  ) throw new TypeError("endpointUrl must use production HTTPS or development loopback HTTP without credentials or fragment.");
  const addressFamily = isIP(parsed.hostname.replace(/^\[|\]$/gu, ""));
  if (production && addressFamily !== 0 && !isPublicResearchAddress(parsed.hostname.replace(/^\[|\]$/gu, ""), addressFamily)) {
    throw new TypeError("endpointUrl must not use a private or reserved address.");
  }
  return parsed.toString();
}

function eventTypes(value: unknown): ProjectWebhookEventType[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 32) {
    throw new TypeError("eventTypes must contain 1 through 32 supported events.");
  }
  const result = value.map((item) => text(item, "eventTypes[]", 120) as ProjectWebhookEventType);
  if (new Set(result).size !== result.length || result.some((item) => !PROJECT_WEBHOOK_EVENT_TYPES.includes(item))) {
    throw new TypeError("eventTypes must contain unique supported events.");
  }
  return result.sort();
}

function subscriptionView(value: ProjectWebhookSubscription) {
  return {
    projectId: value.projectId,
    subscriptionId: value.subscriptionId,
    name: value.name,
    endpointUrl: value.endpointUrl,
    eventTypes: value.eventTypes,
    status: value.status,
    createdBy: value.createdBy,
    createdAt: value.createdAt,
    ...(value.disabledBy === undefined ? {} : { disabledBy: value.disabledBy }),
    ...(value.disabledAt === undefined ? {} : { disabledAt: value.disabledAt }),
  };
}

function deliveryView(value: ProjectWebhookDelivery) {
  return {
    projectId: value.projectId,
    subscriptionId: value.subscriptionId,
    deliveryId: value.deliveryId,
    eventId: value.eventId,
    eventType: value.eventType,
    status: value.status,
    attemptCount: value.attemptCount,
    createdAt: value.createdAt,
    nextAttemptAt: value.nextAttemptAt,
    ...(value.lastAttemptAt === undefined ? {} : { lastAttemptAt: value.lastAttemptAt }),
    ...(value.deliveredAt === undefined ? {} : { deliveredAt: value.deliveredAt }),
    ...(value.lastStatusCode === undefined ? {} : { lastStatusCode: value.lastStatusCode }),
    ...(value.lastErrorCode === undefined ? {} : { lastErrorCode: value.lastErrorCode }),
  };
}

function storeError(error: ProjectWebhookStoreError): HandlerResponse {
  switch (error.code) {
    case "invalid_record": return rejection(400, "invalid_request", error.message);
    case "missing_record":
    case "missing_creator": return rejection(404, "resource_not_found", "Resource not found.");
    case "quota_exceeded": return rejection(409, "webhook_quota_exceeded", error.message);
    case "stale_status": return rejection(409, "webhook_status_conflict", error.message, error.detail);
    case "conflicting_record": return rejection(409, "webhook_conflict", error.message);
    case "stale_lease": return rejection(409, "webhook_delivery_conflict", error.message);
  }
}

export function createProjectWebhookHandler(
  port: ProjectWebhookHandlerPort,
  config: { tenantId: string; projectId: string; production: boolean; signingKey?: Uint8Array },
  identitySource: { now(): string; newId(): string } = { now: () => new Date().toISOString(), newId: randomUUID },
) {
  return async (raw: unknown, identity: ProductRequestIdentity, access: ProjectAccess): Promise<HandlerResponse> => {
    const request = envelope(raw);
    const target = request === undefined ? undefined : route(request.path);
    if (request === undefined) return rejection(400, "invalid_request", "Request must be a closed HTTP envelope.");
    if (target === undefined || target.projectId !== config.projectId || access.projectId !== target.projectId) {
      return rejection(404, "resource_not_found", "Resource not found.");
    }
    if (identity.authMethod === "service") return rejection(404, "resource_not_found", "Resource not found.");
    if (access.role !== "owner") {
      return rejection(403, "insufficient_project_role", "Only a Project owner can manage webhooks.", {
        actualRole: access.role,
        requiredRoles: ["owner"],
      });
    }
    try {
      if (target.kind === "collection" && request.method === "GET") {
        return {
          statusCode: 200,
          body: {
            supportedEventTypes: PROJECT_WEBHOOK_EVENT_TYPES,
            webhooks: (await port.listSubscriptions(config.tenantId, config.projectId)).map(subscriptionView),
          },
          headers: NO_STORE,
        };
      }
      if (target.kind === "collection" && request.method === "POST") {
        if (config.signingKey === undefined) {
          return rejection(503, "webhook_signing_unavailable", "Webhook signing is not configured.");
        }
        const input = body(request.body, ["name", "endpointUrl", "eventTypes", "idempotencyKey"]);
        const subscriptionId = identitySource.newId();
        const created = await port.createSubscription({
          tenantId: config.tenantId,
          projectId: config.projectId,
          subscriptionId,
          name: text(input["name"], "name", 80),
          endpointUrl: endpointUrl(input["endpointUrl"], config.production),
          eventTypes: eventTypes(input["eventTypes"]),
          actorId: identity.actorId,
          idempotencyKey: text(input["idempotencyKey"], "idempotencyKey"),
          createdAt: identitySource.now(),
        });
        const secret = deriveProjectWebhookSecret(
          config.signingKey,
          config.tenantId,
          config.projectId,
          created.subscription.subscriptionId,
        );
        return {
          statusCode: created.created ? 201 : 200,
          body: { webhook: subscriptionView(created.subscription), secret },
          headers: NO_STORE,
        };
      }
      if (target.kind === "disable" && request.method === "POST") {
        const input = body(request.body, ["expectedStatus"]);
        if (input["expectedStatus"] !== "active") throw new TypeError("expectedStatus must be active.");
        const disabled = await port.disableSubscription({
          tenantId: config.tenantId,
          projectId: config.projectId,
          subscriptionId: target.subscriptionId,
          disabledBy: identity.actorId,
          disabledAt: identitySource.now(),
        });
        return { statusCode: 200, body: { webhook: subscriptionView(disabled) }, headers: NO_STORE };
      }
      if (target.kind === "deliveries" && request.method === "GET") {
        return {
          statusCode: 200,
          body: {
            deliveries: (await port.listDeliveries(
              config.tenantId,
              config.projectId,
              target.subscriptionId,
            )).map(deliveryView),
          },
          headers: NO_STORE,
        };
      }
      return rejection(405, "method_not_allowed", "Method not allowed.");
    } catch (error) {
      if (error instanceof ProjectWebhookStoreError) return storeError(error);
      if (error instanceof TypeError) return rejection(400, "invalid_request", error.message);
      throw error;
    }
  };
}
