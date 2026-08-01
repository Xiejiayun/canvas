# Project Webhooks

Canvas Project webhooks deliver versioned durable events from the same PostgreSQL
Outbox that backs internal projections. A subscription starts at the current Outbox
sequence, so creation never replays historical Project activity.

## Configure signing

Generate 32 random bytes, encode them as canonical base64url (43 characters), and
mount the value as a read-only secret file:

```text
WEBHOOK_SIGNING_KEY_FILE=/run/secrets/canvas-webhook-signing-key
WEBHOOK_POLL_MS=1000
WEBHOOK_TIMEOUT_MS=10000
```

`WEBHOOK_SIGNING_KEY_FILE` is mandatory in production. Canvas derives a separate
`whsec_...` HMAC key for each subscription. The derived secret is returned on the
idempotent create response and never appears in list or delivery responses.
Replacing the root key changes every derived secret; create replacement
subscriptions and update receivers before rotating the mounted key.

## API

Project Owners can manage subscriptions with a write-scoped Project API token:

```text
GET  /api/v1/projects/{projectId}/webhooks
POST /api/v1/projects/{projectId}/webhooks
POST /api/v1/projects/{projectId}/webhooks/{subscriptionId}/disable
GET  /api/v1/projects/{projectId}/webhooks/{subscriptionId}/deliveries
GET  /api/v1/projects/{projectId}/webhook-deliveries
```

Create body:

```json
{
  "name": "Workflow completion",
  "endpointUrl": "https://hooks.example.com/canvas",
  "eventTypes": ["workflow.run.succeeded.v1", "workflow.run.failed.v1"],
  "idempotencyKey": "create-production-hook-1"
}
```

The list response advertises the complete supported event-type set. Current events
cover Workflow Run and block lifecycle, Agent task/attempt lifecycle, and accepted
Board transactions. Every delivered body includes `schemaVersion`, event `id` and
`type`, tenant/Project/Board scope, actor, correlation and causation IDs, occurrence
time, and a bounded event-specific `data` object.

## Verify a delivery

Canvas sends:

```text
X-Canvas-Webhook-Timestamp: <unix-seconds>
X-Canvas-Webhook-Signature: v1=<hex-hmac-sha256>
X-Canvas-Delivery-Id: <stable-delivery-id>
X-Canvas-Event-Id: <durable-outbox-event-id>
```

Compute HMAC-SHA256 with the `whsec_...` secret over the exact bytes:

```text
<timestamp>.<request-body>
```

Compare the complete `v1=<hex>` value in constant time and reject timestamps outside
the receiver's replay window. Store `X-Canvas-Delivery-Id` or
`X-Canvas-Event-Id` to make receiver processing idempotent.

## Delivery behavior

- Any `2xx` response marks the delivery complete.
- Other HTTP responses, DNS/network failures, and timeouts retry durably up to eight
  attempts with bounded exponential delays; every attempt is append-only audit data.
- Delivery claims use expiring leases and `SKIP LOCKED`, so replicas do not send the
  same active attempt concurrently and a crashed worker can recover it.
- Disabling a subscription stops new and pending delivery claims without deleting
  prior delivery history.
- A Project may retain at most 100 subscriptions, of which at most 25 may be active;
  list responses and delivery history are bounded to the 100 most recent records.
- Production endpoints must use HTTPS on the standard port, follow no redirects, and
  must resolve only to public Internet addresses. DNS is resolved and the selected
  address is pinned for the request to prevent SSRF rebinding.
- Canonical request bodies are limited to 512 KiB and responses are drained only up
  to 64 KiB; unsafe destinations and oversized bodies fail permanently instead of
  consuming all retry attempts.
