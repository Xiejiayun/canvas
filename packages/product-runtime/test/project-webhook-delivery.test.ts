import assert from "node:assert/strict";
import test from "node:test";

import type { ClaimedProjectWebhookDelivery } from "@societas/persistence-postgres";

import {
  deriveProjectWebhookSecret,
  ProjectWebhookWorker,
  SafeProjectWebhookDeliveryClient,
  verifyProjectWebhookSignature,
} from "../src/index.js";

function claimed(attemptNumber = 1): ClaimedProjectWebhookDelivery {
  return {
    tenantId: "tenant-1",
    projectId: "project-1",
    subscriptionId: "webhook-1",
    deliveryId: "delivery-1",
    eventId: "event-1",
    eventSequence: 1,
    eventType: "workflow.run.succeeded.v1",
    endpointUrl: "https://hooks.example/canvas",
    payload: { type: "workflow.run.succeeded.v1", schemaVersion: 1, data: { runId: "run-1" } },
    status: attemptNumber === 1 ? "pending" : "retrying",
    attemptCount: attemptNumber,
    nextAttemptAt: "2026-08-02T00:00:00.000Z",
    createdAt: "2026-08-02T00:00:00.000Z",
    attemptNumber,
    leaseToken: `lease-${attemptNumber}`,
    leaseUntil: "2026-08-02T00:01:00.000Z",
  };
}

test("pins a public endpoint and signs the exact canonical request body", async () => {
  const key = Buffer.alloc(32, 9);
  const secret = deriveProjectWebhookSecret(key, "tenant-1", "project-1", "webhook-1");
  const signedAt = 1_785_629_600;
  let verified = false;
  const client = new SafeProjectWebhookDeliveryClient({
    production: true,
    timeoutMs: 1_000,
    resolve: async () => [{ address: "93.184.216.34", family: 4 }],
    request: async (request) => {
      verified = verifyProjectWebhookSignature(
        secret,
        signedAt,
        request.body,
        request.headers["x-canvas-webhook-signature"]!,
      );
      assert.equal(request.headers["x-canvas-event-id"], "event-1");
      assert.equal(request.address.address, "93.184.216.34");
      return { statusCode: 204, headers: {} };
    },
  });
  assert.deepEqual(await client.deliver(claimed(), secret, signedAt), { delivered: true, statusCode: 204 });
  assert.equal(verified, true);
});

test("rejects private production destinations before sending", async () => {
  let sent = false;
  const client = new SafeProjectWebhookDeliveryClient({
    production: true,
    timeoutMs: 1_000,
    resolve: async () => [{ address: "10.0.0.5", family: 4 }],
    request: async () => {
      sent = true;
      return { statusCode: 200, headers: {} };
    },
  });
  const result = await client.deliver(claimed(), deriveProjectWebhookSecret(Buffer.alloc(32, 2), "tenant-1", "project-1", "webhook-1"), 1);
  assert.deepEqual(result, { delivered: false, errorCode: "forbidden_address", retryable: false });
  assert.equal(sent, false);
});

test("persists retry scheduling and closes the eighth failure", async () => {
  for (const attemptNumber of [1, 8]) {
    const records: unknown[] = [];
    let claim: ClaimedProjectWebhookDelivery | undefined = claimed(attemptNumber);
    const worker = new ProjectWebhookWorker({
      store: {
        async enqueueProjectEvents() { return 1; },
        async claimDueDelivery() {
          const current = claim;
          claim = undefined;
          return current;
        },
        async recordDeliveryAttempt(input) {
          records.push(input);
          return claimed(attemptNumber);
        },
      },
      client: { async deliver() { return { delivered: false, errorCode: "http_503", statusCode: 503 }; } },
      tenantId: "tenant-1",
      projectId: "project-1",
      signingKey: Buffer.alloc(32, 3),
      owner: "worker-1",
      pollMs: 1_000,
      leaseMs: 15_000,
      now: () => "2026-08-02T00:00:00.000Z",
      newId: () => "id-1",
    });
    assert.equal(await worker.runOnce(), 1);
    const record = records[0] as { outcome: string; nextAttemptAt?: string };
    assert.equal(record.outcome, attemptNumber === 8 ? "failed" : "retrying");
    assert.equal(record.nextAttemptAt !== undefined, attemptNumber !== 8);
  }
});

test("fails an oversized payload without network transmission or futile retries", async () => {
  let sent = false;
  const client = new SafeProjectWebhookDeliveryClient({
    production: true,
    timeoutMs: 1_000,
    resolve: async () => [{ address: "93.184.216.34", family: 4 }],
    request: async () => {
      sent = true;
      return { statusCode: 204, headers: {} };
    },
  });
  const oversized = claimed();
  oversized.payload = { value: "x".repeat(512 * 1_024) };
  assert.deepEqual(
    await client.deliver(oversized, deriveProjectWebhookSecret(Buffer.alloc(32, 5), "tenant-1", "project-1", "webhook-1"), 1),
    { delivered: false, errorCode: "payload_too_large", retryable: false },
  );
  assert.equal(sent, false);
});
