import assert from "node:assert/strict";
import { test } from "node:test";

import {
  BlobStoreValidationError,
  assertBlobReadResult,
  assertBlobRetentionTransition,
  isBlobGcEligible,
  validateBlobDescriptor,
  validateBlobGcRequest,
  validateBlobPutRequest,
  validateBlobReadRequest,
  validateBlobRetentionUpdateRequest,
  validateBlobScope,
} from "../src/index.js";

const digest = (character: string): string => `sha256:${character.repeat(64)}`;

function access(capability: "read" | "write" | "retain" | "gc"): Record<string, unknown> {
  return { actorId: "actor-1", projectId: "project-1", capabilities: [capability] };
}

function sourceScope(): Record<string, unknown> {
  return { class: "source", ownerKind: "candidate_revision", ownerRevisionId: "candidate-1" };
}

function descriptor(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    hash: digest("a"),
    class: "source",
    projectId: "project-1",
    scope: sourceScope(),
    mediaType: "text/typescript",
    sizeBytes: 3,
    retention: { kind: "staged", gcEligibleAfter: "2026-07-19T00:00:00Z" },
    createdAt: "2026-07-18T05:00:00Z",
    ...overrides,
  };
}

function invalid(fn: () => unknown, code?: BlobStoreValidationError["code"]): void {
  assert.throws(fn, (error: unknown) => {
    assert.ok(error instanceof BlobStoreValidationError);
    if (code !== undefined) assert.equal(error.code, code);
    return true;
  });
}

test("descriptor closes source, derived, and evidence class-specific scope and retention", () => {
  assert.doesNotThrow(() => validateBlobDescriptor(descriptor()));
  assert.doesNotThrow(() =>
    validateBlobDescriptor(
      descriptor({
        class: "derived",
        scope: { class: "derived", revisionId: "code-1", attemptId: "attempt-1", outputKind: "agent_node_output" },
        retention: { kind: "preview_cache", expiresAt: "2026-07-19T00:00:00Z" },
      }),
    ),
  );
  invalid(() => validateBlobDescriptor(descriptor({
    class: "derived",
    scope: { class: "derived", revisionId: "code-1", outputKind: "agent_node_output" },
    retention: { kind: "referenced" },
  })), "missing_field");
  assert.doesNotThrow(() =>
    validateBlobDescriptor(
      descriptor({
        class: "evidence",
        scope: {
          class: "evidence",
          subjectRevisionId: "code-1",
          attemptId: "attempt-1",
          policyDigest: digest("b"),
          evidenceKind: "visual",
        },
        retention: { kind: "audit", retainUntil: "2027-07-18T00:00:00Z", legalHold: false },
      }),
    ),
  );
  invalid(() => validateBlobDescriptor(descriptor({ class: "evidence" })), "invariant_violation");
  invalid(() => validateBlobDescriptor(descriptor({ retention: { kind: "preview_cache", expiresAt: "2026-07-19T00:00:00Z" } })), "invariant_violation");
});

test("research and Image revisions own Project-scoped source blobs", () => {
  assert.doesNotThrow(() => validateBlobScope({
    class: "source",
    ownerKind: "research_source_revision",
    ownerRevisionId: "research-revision-1",
  }));
  assert.doesNotThrow(() => validateBlobScope({
    class: "source",
    ownerKind: "image_revision",
    ownerRevisionId: "image-revision-1",
  }));
});

test("put requires trusted write capability and exact class-scoped bytes metadata", () => {
  const request = {
    access: access("write"),
    expectedHash: digest("a"),
    class: "source",
    scope: sourceScope(),
    mediaType: "text/typescript",
    retention: { kind: "staged", gcEligibleAfter: "2026-07-19T00:00:00Z" },
    bytes: new Uint8Array([1, 2, 3]),
  };
  assert.doesNotThrow(() => validateBlobPutRequest(request));
  invalid(() => validateBlobPutRequest({ ...request, access: access("read") }), "authorization_mismatch");
  invalid(() => validateBlobPutRequest({ ...request, class: "derived" }), "invariant_violation");
  invalid(() => validateBlobPutRequest({ ...request, localPath: "C:/tmp/blob" }), "unexpected_field");
});

test("read is project-authorized and verifies class, scope, media type, size, and expiry", () => {
  const request = {
    access: access("read"),
    hash: digest("a"),
    expectedClass: "source",
    expectedScope: sourceScope(),
    expectedMediaType: "text/typescript",
    maxSizeBytes: 3,
    readAt: "2026-07-18T06:00:00Z",
  };
  assert.doesNotThrow(() => validateBlobReadRequest(request));
  assert.doesNotThrow(() =>
    assertBlobReadResult(request as never, {
      descriptor: descriptor() as never,
      bytes: new Uint8Array([1, 2, 3]),
      verifiedHash: digest("a"),
    }),
  );
  invalid(
    () =>
      assertBlobReadResult(request as never, {
        descriptor: descriptor({ projectId: "project-2" }) as never,
        bytes: new Uint8Array([1, 2, 3]),
        verifiedHash: digest("a"),
      }),
    "authorization_mismatch",
  );
  invalid(
    () =>
      assertBlobReadResult(request as never, {
        descriptor: descriptor({ sizeBytes: 4 }) as never,
        bytes: new Uint8Array([1, 2, 3]),
        verifiedHash: digest("a"),
      }),
    "invariant_violation",
  );
  invalid(
    () =>
      assertBlobReadResult(request as never, {
        descriptor: descriptor() as never,
        bytes: new Uint8Array([1, 2, 3]),
        verifiedHash: digest("b"),
      }),
    "invariant_violation",
  );
});

test("retention and GC ports require dedicated trusted capabilities", () => {
  const retain = {
    access: access("retain"),
    hash: digest("a"),
    expectedClass: "source",
    expectedScope: sourceScope(),
    retention: { kind: "referenced" },
  };
  const gc = {
    access: access("gc"),
    hash: digest("a"),
    expectedClass: "source",
    expectedScope: sourceScope(),
    observedAt: "2026-07-20T00:00:00Z",
  };
  assert.doesNotThrow(() => validateBlobRetentionUpdateRequest(retain));
  assert.doesNotThrow(() => validateBlobGcRequest(gc));
  invalid(() => validateBlobGcRequest({ ...gc, access: access("write") }), "authorization_mismatch");
});

test("GC never removes durable references or evidence before audit retention", () => {
  const source = descriptor() as never;
  assert.equal(isBlobGcEligible(source, false, "2026-07-18T23:59:59Z"), false);
  assert.equal(isBlobGcEligible(source, false, "2026-07-19T00:00:00Z"), true);
  assert.equal(isBlobGcEligible(source, true, "2026-07-20T00:00:00Z"), false);
  const evidence = descriptor({
    class: "evidence",
    scope: {
      class: "evidence",
      subjectRevisionId: "code-1",
      policyDigest: digest("b"),
      evidenceKind: "acceptance",
    },
    retention: { kind: "audit", retainUntil: "2027-07-18T00:00:00Z", legalHold: false },
  }) as never;
  assert.equal(isBlobGcEligible(evidence, false, "2027-07-17T23:59:59Z"), false);
  assert.equal(isBlobGcEligible(evidence, false, "2027-07-18T00:00:00Z"), true);
  const held = descriptor({
    class: "evidence",
    scope: {
      class: "evidence",
      subjectRevisionId: "code-1",
      policyDigest: digest("b"),
      evidenceKind: "acceptance",
    },
    retention: { kind: "audit", retainUntil: "2027-07-18T00:00:00Z", legalHold: true },
  }) as never;
  assert.equal(isBlobGcEligible(held, false, "2028-07-18T00:00:00Z"), false);
});

test("retention transitions never shorten durable or audit protection", () => {
  const staged = descriptor() as never;
  assert.doesNotThrow(() => assertBlobRetentionTransition(staged, { kind: "referenced" }));
  invalid(
    () =>
      assertBlobRetentionTransition(staged, {
        kind: "staged",
        gcEligibleAfter: "2026-07-18T23:59:59Z",
      }),
    "invariant_violation",
  );
  const evidence = descriptor({
    class: "evidence",
    scope: {
      class: "evidence",
      subjectRevisionId: "code-1",
      policyDigest: digest("b"),
      evidenceKind: "acceptance",
    },
    retention: { kind: "audit", retainUntil: "2027-07-18T00:00:00Z", legalHold: true },
  }) as never;
  invalid(
    () =>
      assertBlobRetentionTransition(evidence, {
        kind: "audit",
        retainUntil: "2027-07-17T00:00:00Z",
        legalHold: true,
      }),
    "invariant_violation",
  );
  invalid(
    () =>
      assertBlobRetentionTransition(evidence, {
        kind: "audit",
        retainUntil: "2028-07-18T00:00:00Z",
        legalHold: false,
      }),
    "invariant_violation",
  );
});
