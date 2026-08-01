import assert from "node:assert/strict";
import test from "node:test";

import {
  PostgresPersistenceAdapter,
  PostgresProjectMembershipStore,
  PostgresProjectWebhookStore,
  ProjectWebhookStoreError,
} from "../src/index.js";
import type { PostgresContractHarness } from "./harness.js";

const CREATED_AT = "2026-08-02T03:00:00.000Z";

export function registerProjectWebhookContracts(harness: PostgresContractHarness): void {
  test("[WH01] webhooks replay creation, fan out exact Project events, retry, deliver, and disable", async () => {
    await harness.withDatabase(async ({ client, pool }) => {
      await new PostgresProjectMembershipStore(client).bootstrapOwner({
        tenantId: "tenant-webhook",
        projectId: "project-webhook",
        actorId: "owner-webhook",
        email: "owner@example.test",
        displayName: "Webhook Owner",
        createdAt: CREATED_AT,
        mode: "configured-owner",
      });
      const store = new PostgresProjectWebhookStore(client);
      const created = await store.createSubscription({
        tenantId: "tenant-webhook",
        projectId: "project-webhook",
        subscriptionId: "webhook-1",
        name: "Run completion",
        endpointUrl: "https://hooks.example.test/canvas",
        eventTypes: ["workflow.run.succeeded.v1"],
        actorId: "owner-webhook",
        idempotencyKey: "create-1",
        createdAt: CREATED_AT,
      });
      assert.equal(created.created, true);
      const replay = await store.createSubscription({
        tenantId: "tenant-webhook",
        projectId: "project-webhook",
        subscriptionId: "ignored-on-replay",
        name: "Run completion",
        endpointUrl: "https://hooks.example.test/canvas",
        eventTypes: ["workflow.run.succeeded.v1"],
        actorId: "owner-webhook",
        idempotencyKey: "create-1",
        createdAt: CREATED_AT,
      });
      assert.equal(replay.created, false);
      assert.equal(replay.subscription.subscriptionId, "webhook-1");
      await assert.rejects(
        store.createSubscription({
          tenantId: "tenant-webhook",
          projectId: "project-webhook",
          subscriptionId: "conflict",
          name: "Different",
          endpointUrl: "https://hooks.example.test/canvas",
          eventTypes: ["workflow.run.succeeded.v1"],
          actorId: "owner-webhook",
          idempotencyKey: "create-1",
          createdAt: CREATED_AT,
        }),
        (error: unknown) => error instanceof ProjectWebhookStoreError && error.code === "conflicting_record",
      );

      const outbox = new PostgresPersistenceAdapter(client);
      await outbox.appendOutboxEvent({
        eventId: "event-run-succeeded",
        eventType: "workflow.run.succeeded.v1",
        tenantId: "tenant-webhook",
        projectId: "project-webhook",
        boardId: "board-webhook",
        actorId: "owner-webhook",
        correlationId: "run-1",
        causationId: "run-event-9",
        payload: { runId: "run-1", status: "succeeded" },
        createdAt: "2026-08-02T03:00:01.000Z",
      });
      assert.equal(await store.enqueueProjectEvents(
        "tenant-webhook",
        "project-webhook",
        "2026-08-02T03:00:02.000Z",
        () => "delivery-1",
      ), 1);
      assert.equal(await store.enqueueProjectEvents(
        "tenant-webhook",
        "project-webhook",
        "2026-08-02T03:00:03.000Z",
        () => "duplicate-delivery",
      ), 0);
      const pending = await store.listDeliveries("tenant-webhook", "project-webhook", "webhook-1");
      assert.equal(pending.length, 1);
      assert.deepEqual(pending[0]?.payload, {
        schemaVersion: 1,
        id: "event-run-succeeded",
        type: "workflow.run.succeeded.v1",
        createdAt: "2026-08-02T03:00:01.000Z",
        tenantId: "tenant-webhook",
        projectId: "project-webhook",
        boardId: "board-webhook",
        actorId: "owner-webhook",
        correlationId: "run-1",
        causationId: "run-event-9",
        data: { runId: "run-1", status: "succeeded" },
      });

      const first = await store.claimDueDelivery({
        tenantId: "tenant-webhook",
        projectId: "project-webhook",
        now: "2026-08-02T03:00:04.000Z",
        leaseToken: "lease-1",
        leaseUntil: "2026-08-02T03:01:04.000Z",
      });
      assert.equal(first?.attemptNumber, 1);
      await store.recordDeliveryAttempt({
        tenantId: "tenant-webhook",
        projectId: "project-webhook",
        deliveryId: "delivery-1",
        leaseToken: "lease-1",
        attemptNumber: 1,
        attemptedAt: "2026-08-02T03:00:05.000Z",
        signedAt: 1_785_636_005,
        outcome: "retrying",
        nextAttemptAt: "2026-08-02T03:01:05.000Z",
        statusCode: 503,
        errorCode: "http_503",
      });
      assert.equal(await store.claimDueDelivery({
        tenantId: "tenant-webhook",
        projectId: "project-webhook",
        now: "2026-08-02T03:01:00.000Z",
        leaseToken: "too-early",
        leaseUntil: "2026-08-02T03:02:00.000Z",
      }), undefined);
      const second = await store.claimDueDelivery({
        tenantId: "tenant-webhook",
        projectId: "project-webhook",
        now: "2026-08-02T03:01:05.000Z",
        leaseToken: "lease-2",
        leaseUntil: "2026-08-02T03:02:05.000Z",
      });
      assert.equal(second?.attemptNumber, 2);
      const delivered = await store.recordDeliveryAttempt({
        tenantId: "tenant-webhook",
        projectId: "project-webhook",
        deliveryId: "delivery-1",
        leaseToken: "lease-2",
        attemptNumber: 2,
        attemptedAt: "2026-08-02T03:01:06.000Z",
        signedAt: 1_785_636_066,
        outcome: "delivered",
        statusCode: 204,
      });
      assert.equal(delivered.status, "delivered");
      assert.equal(delivered.attemptCount, 2);
      assert.equal((await pool.query("SELECT COUNT(*)::int AS count FROM project_webhook_delivery_attempt")).rows[0]?.count, 2);

      const disabled = await store.disableSubscription({
        tenantId: "tenant-webhook",
        projectId: "project-webhook",
        subscriptionId: "webhook-1",
        disabledBy: "owner-webhook",
        disabledAt: "2026-08-02T03:02:00.000Z",
      });
      assert.equal(disabled.status, "disabled");
      assert.equal((await store.disableSubscription({
        tenantId: "tenant-webhook",
        projectId: "project-webhook",
        subscriptionId: "webhook-1",
        disabledBy: "owner-webhook",
        disabledAt: "2026-08-02T03:02:01.000Z",
      })).disabledAt, "2026-08-02T03:02:00.000Z");
    });
  });
}
