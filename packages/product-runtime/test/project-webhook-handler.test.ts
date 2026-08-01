import assert from "node:assert/strict";
import test from "node:test";

import type {
  CreateProjectWebhookSubscriptionInput,
  ProjectWebhookDelivery,
  ProjectWebhookSubscription,
} from "@societas/persistence-postgres";

import {
  createProjectWebhookHandler,
  deriveProjectWebhookSecret,
  type ProductRequestIdentity,
  type ProjectAccess,
} from "../src/index.js";

const OWNER: ProductRequestIdentity = {
  actorId: "owner-1",
  email: "owner@example.com",
  displayName: "Owner",
  authMethod: "google",
};
const ACCESS: ProjectAccess = {
  projectId: "project-1",
  actor: { actorId: "owner-1", email: "owner@example.com", displayName: "Owner" },
  role: "owner",
  capabilities: {
    read: true,
    comment: true,
    edit: true,
    manageMembers: true,
  },
};

function subscription(input: CreateProjectWebhookSubscriptionInput): ProjectWebhookSubscription {
  return {
    tenantId: input.tenantId,
    projectId: input.projectId,
    subscriptionId: input.subscriptionId,
    name: input.name,
    endpointUrl: input.endpointUrl,
    eventTypes: input.eventTypes,
    status: "active",
    cursorSequence: 0,
    createdBy: input.actorId,
    createdAt: input.createdAt,
  };
}

test("creates a closed signed webhook and returns its derived secret only in the mutation response", async () => {
  let createdInput: CreateProjectWebhookSubscriptionInput | undefined;
  const key = Buffer.alloc(32, 7);
  const handler = createProjectWebhookHandler({
    async listSubscriptions() { return createdInput === undefined ? [] : [subscription(createdInput)]; },
    async createSubscription(input) {
      createdInput = input;
      return { created: true, subscription: subscription(input) };
    },
    async disableSubscription() { throw new Error("not used"); },
    async listDeliveries() { return []; },
  }, {
    tenantId: "tenant-1",
    projectId: "project-1",
    production: true,
    signingKey: key,
  }, {
    now: () => "2026-08-02T00:00:00.000Z",
    newId: () => "webhook-1",
  });

  const created = await handler({
    method: "POST",
    path: "/api/projects/project-1/webhooks",
    body: {
      name: "Run completion",
      endpointUrl: "https://hooks.example/canvas",
      eventTypes: ["workflow.run.succeeded.v1"],
      idempotencyKey: "create-1",
    },
  }, OWNER, ACCESS);
  assert.equal(created.statusCode, 201);
  assert.equal((created.body as { secret: string }).secret, deriveProjectWebhookSecret(key, "tenant-1", "project-1", "webhook-1"));

  const listed = await handler({ method: "GET", path: "/api/projects/project-1/webhooks" }, OWNER, ACCESS);
  assert.equal(listed.statusCode, 200);
  assert.equal(JSON.stringify(listed.body).includes("whsec_"), false);
  assert.deepEqual(createdInput?.eventTypes, ["workflow.run.succeeded.v1"]);
});

test("restricts webhook management to owners and production HTTPS endpoints", async () => {
  const handler = createProjectWebhookHandler({
    async listSubscriptions() { return []; },
    async createSubscription(input) { return { created: true, subscription: subscription(input) }; },
    async disableSubscription() { throw new Error("not used"); },
    async listDeliveries() { return []; },
  }, {
    tenantId: "tenant-1",
    projectId: "project-1",
    production: true,
    signingKey: Buffer.alloc(32, 1),
  });
  const viewer = await handler({ method: "GET", path: "/api/projects/project-1/webhooks" }, OWNER, {
    ...ACCESS,
    role: "viewer",
    capabilities: { read: true, comment: false, edit: false, manageMembers: false },
  });
  assert.equal(viewer.statusCode, 403);
  const unsafe = await handler({
    method: "POST",
    path: "/api/projects/project-1/webhooks",
    body: { name: "Unsafe", endpointUrl: "http://127.0.0.1/hook", eventTypes: ["workflow.run.succeeded.v1"], idempotencyKey: "unsafe" },
  }, OWNER, ACCESS);
  assert.equal(unsafe.statusCode, 400);
});

test("lists bounded delivery metadata without exposing signed payloads", async () => {
  const delivery: ProjectWebhookDelivery = {
    tenantId: "tenant-1",
    projectId: "project-1",
    subscriptionId: "webhook-1",
    deliveryId: "delivery-1",
    eventId: "event-1",
    eventSequence: 1,
    eventType: "workflow.run.succeeded.v1",
    endpointUrl: "https://hooks.example/canvas",
    payload: { secretData: "not listed" },
    status: "delivered",
    attemptCount: 1,
    nextAttemptAt: "2026-08-02T00:00:00.000Z",
    createdAt: "2026-08-02T00:00:00.000Z",
    lastAttemptAt: "2026-08-02T00:00:01.000Z",
    deliveredAt: "2026-08-02T00:00:01.000Z",
    lastStatusCode: 204,
  };
  const handler = createProjectWebhookHandler({
    async listSubscriptions() { return []; },
    async createSubscription(input) { return { created: true, subscription: subscription(input) }; },
    async disableSubscription() { throw new Error("not used"); },
    async listDeliveries() { return [delivery]; },
  }, { tenantId: "tenant-1", projectId: "project-1", production: false });
  const response = await handler({ method: "GET", path: "/api/projects/project-1/webhooks/webhook-1/deliveries" }, OWNER, ACCESS);
  assert.equal(response.statusCode, 200);
  assert.equal(JSON.stringify(response.body).includes("secretData"), false);
});
