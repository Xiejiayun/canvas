import type {
  ArtifactResourceRef,
  BlobCapability,
  BlobClass,
  BlobDescriptor,
  BlobGcRequest,
  BlobPutRequest,
  BlobReadRequest,
  BlobRetention,
  BlobRetentionUpdateRequest,
  BlobScope,
  TrustedBlobAccessContext,
} from "./contracts.js";

export type BlobStoreValidationCode =
  | "invalid_type"
  | "missing_field"
  | "unexpected_field"
  | "invalid_value"
  | "authorization_mismatch"
  | "invariant_violation";

export class BlobStoreValidationError extends Error {
  readonly code: BlobStoreValidationCode;
  readonly path: string;

  constructor(code: BlobStoreValidationCode, path: string, message: string) {
    super(`${path}: ${message}`);
    this.name = "BlobStoreValidationError";
    this.code = code;
    this.path = path;
  }
}

function fail(code: BlobStoreValidationCode, path: string, message: string): never {
  throw new BlobStoreValidationError(code, path, message);
}

function object(input: unknown, path: string): Record<string, unknown> {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    fail("invalid_type", path, "must be an object");
  }
  return input as Record<string, unknown>;
}

function closed(value: Record<string, unknown>, keys: readonly string[], path: string): void {
  const allowed = new Set(keys);
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) fail("unexpected_field", `${path}.${key}`, "is not allowed");
  }
}

function requiredString(value: Record<string, unknown>, key: string, path: string): string {
  const field = value[key];
  if (field === undefined) fail("missing_field", `${path}.${key}`, "is required");
  if (typeof field !== "string" || field.length === 0) {
    fail("invalid_type", `${path}.${key}`, "must be a non-empty string");
  }
  return field;
}

function optionalString(value: Record<string, unknown>, key: string, path: string): string | undefined {
  const field = value[key];
  if (field === undefined) return undefined;
  if (typeof field !== "string" || field.length === 0) {
    fail("invalid_type", `${path}.${key}`, "must be a non-empty string");
  }
  return field;
}

function isoDateValue(input: unknown, path: string): string {
  if (typeof input !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(input) || Number.isNaN(Date.parse(input))) {
    fail("invalid_value", path, "must be an ISO UTC timestamp");
  }
  return input;
}

function hash(input: unknown, path: string): string {
  if (typeof input !== "string" || !/^sha256:[a-f0-9]{64}$/.test(input)) {
    fail("invalid_value", path, "must be a lowercase sha256 digest");
  }
  return input;
}

/** Checks a serializable reference only; callers still verify bytes and access. */
export function validateArtifactResourceRef(input: unknown): asserts input is ArtifactResourceRef {
  const value = object(input, "$");
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    fail("invalid_type", "$", "must be a plain JSON object");
  }
  const keys = ["kind", "hash", "mediaType", "sizeBytes"];
  // Non-enumerable fields, symbols and accessors do not survive a JSON round trip.
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== "string" || !keys.includes(key)) {
      fail("unexpected_field", "$", "must contain only resource reference fields");
    }
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor === undefined || !descriptor.enumerable || !("value" in descriptor)) {
      fail("invalid_type", `$.${key}`, "must be an enumerable data field");
    }
  }
  for (const key of keys) {
    if (!Object.hasOwn(value, key)) fail("missing_field", `$.${key}`, "is required");
  }
  if (value["kind"] !== "canvas-resource") fail("invalid_value", "$.kind", "must be canvas-resource");
  hash(value["hash"], "$.hash");
  const mediaType = value["mediaType"];
  // Store a normalized essence. HTTP parameters (charset, boundary, etc.) belong
  // to the transport, not content-addressed resource identity.
  if (typeof mediaType !== "string" || mediaType.length > 255
    || !/^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/.test(mediaType)) {
    fail("invalid_value", "$.mediaType", "must be a lowercase media type without parameters");
  }
  const sizeBytes = value["sizeBytes"];
  if (typeof sizeBytes !== "number" || !Number.isSafeInteger(sizeBytes) || sizeBytes < 0 || Object.is(sizeBytes, -0)) {
    fail("invalid_value", "$.sizeBytes", "must be a non-negative safe integer");
  }
}

function blobClass(input: unknown, path: string): BlobClass {
  if (input !== "source" && input !== "derived" && input !== "evidence") {
    fail("invalid_value", path, "is not a supported blob class");
  }
  return input;
}

function validateAccess(
  input: unknown,
  path: string,
  requiredCapability: BlobCapability,
): asserts input is TrustedBlobAccessContext {
  const value = object(input, path);
  closed(value, ["actorId", "projectId", "capabilities"], path);
  requiredString(value, "actorId", path);
  requiredString(value, "projectId", path);
  if (!Array.isArray(value["capabilities"])) fail("invalid_type", `${path}.capabilities`, "must be an array");
  const capabilities = value["capabilities"].map((item, index) => {
    if (item !== "read" && item !== "write" && item !== "retain" && item !== "gc") {
      fail("invalid_value", `${path}.capabilities[${index}]`, "is unsupported");
    }
    return item;
  });
  if (new Set(capabilities).size !== capabilities.length) {
    fail("invariant_violation", `${path}.capabilities`, "must not contain duplicates");
  }
  if (!capabilities.includes(requiredCapability)) {
    fail("authorization_mismatch", `${path}.capabilities`, `requires ${requiredCapability}`);
  }
}

export function validateBlobScope(input: unknown): asserts input is BlobScope {
  validateBlobScopeAt(input, "$", undefined);
}

function validateBlobScopeAt(input: unknown, path: string, expectedClass: BlobClass | undefined): BlobScope {
  const value = object(input, path);
  const scopeClass = blobClass(value["class"], `${path}.class`);
  if (expectedClass !== undefined && scopeClass !== expectedClass) {
    fail("invariant_violation", `${path}.class`, "must match the enclosing blob class");
  }
  if (scopeClass === "source") {
    closed(value, ["class", "ownerKind", "ownerRevisionId"], path);
    const ownerKind = requiredString(value, "ownerKind", path);
    if (
      ownerKind !== "candidate_revision"
      && ownerKind !== "code_project_revision"
      && ownerKind !== "research_source_revision"
      && ownerKind !== "image_revision"
      && ownerKind !== "artifact_upload"
      && ownerKind !== "artifact_revision"
      && ownerKind !== "artifact_draft"
    ) {
      fail("invalid_value", `${path}.ownerKind`, "is unsupported");
    }
    requiredString(value, "ownerRevisionId", path);
  }
  if (scopeClass === "derived") {
    closed(value, ["class", "revisionId", "attemptId", "outputKind"], path);
    requiredString(value, "revisionId", path);
    const attemptId = optionalString(value, "attemptId", path);
    const outputKind = requiredString(value, "outputKind", path);
    if (!(["bundle", "source_index", "selection_handle", "diagnostic", "capture", "zip", "prototype_document", "native_document", "agent_node_output"] as const).includes(outputKind as never)) {
      fail("invalid_value", `${path}.outputKind`, "is unsupported");
    }
    if (outputKind === "agent_node_output" && attemptId === undefined) {
      fail("missing_field", `${path}.attemptId`, "is required for Agent node output");
    }
  }
  if (scopeClass === "evidence") {
    closed(value, ["class", "subjectRevisionId", "attemptId", "policyDigest", "evidenceKind"], path);
    requiredString(value, "subjectRevisionId", path);
    optionalString(value, "attemptId", path);
    hash(value["policyDigest"], `${path}.policyDigest`);
    const evidenceKind = requiredString(value, "evidenceKind", path);
    if (!(["build", "test", "runtime", "responsive", "accessibility", "security", "visual", "acceptance"] as const).includes(evidenceKind as never)) {
      fail("invalid_value", `${path}.evidenceKind`, "is unsupported");
    }
  }
  return value as unknown as BlobScope;
}

export function validateBlobRetention(
  input: unknown,
  expectedClass?: BlobClass,
): asserts input is BlobRetention {
  validateBlobRetentionAt(input, "$", expectedClass);
}

function validateBlobRetentionAt(
  input: unknown,
  path: string,
  expectedClass: BlobClass | undefined,
): BlobRetention {
  const value = object(input, path);
  const kind = requiredString(value, "kind", path);
  if (kind === "staged") {
    closed(value, ["kind", "gcEligibleAfter"], path);
    isoDateValue(value["gcEligibleAfter"], `${path}.gcEligibleAfter`);
    if (expectedClass !== undefined && expectedClass !== "source") {
      fail("invariant_violation", path, "staged retention is source-only");
    }
  } else if (kind === "referenced") {
    closed(value, ["kind"], path);
    if (expectedClass === "evidence") fail("invariant_violation", path, "evidence requires audit retention");
  } else if (kind === "preview_cache") {
    closed(value, ["kind", "expiresAt"], path);
    isoDateValue(value["expiresAt"], `${path}.expiresAt`);
    if (expectedClass !== undefined && expectedClass !== "derived") {
      fail("invariant_violation", path, "preview cache retention is derived-only");
    }
  } else if (kind === "audit") {
    closed(value, ["kind", "retainUntil", "legalHold"], path);
    isoDateValue(value["retainUntil"], `${path}.retainUntil`);
    if (typeof value["legalHold"] !== "boolean") fail("invalid_type", `${path}.legalHold`, "must be boolean");
    if (expectedClass !== undefined && expectedClass !== "evidence") {
      fail("invariant_violation", path, "audit retention is evidence-only");
    }
  } else {
    fail("invalid_value", `${path}.kind`, "is unsupported");
  }
  return value as unknown as BlobRetention;
}

export function validateBlobDescriptor(input: unknown): asserts input is BlobDescriptor {
  const path = "$";
  const value = object(input, path);
  closed(value, ["hash", "class", "projectId", "scope", "mediaType", "sizeBytes", "retention", "createdAt"], path);
  hash(value["hash"], "$.hash");
  const descriptorClass = blobClass(value["class"], "$.class");
  requiredString(value, "projectId", path);
  validateBlobScopeAt(value["scope"], "$.scope", descriptorClass);
  requiredString(value, "mediaType", path);
  const sizeBytes = value["sizeBytes"];
  if (typeof sizeBytes !== "number" || !Number.isSafeInteger(sizeBytes) || sizeBytes < 0) {
    fail("invalid_value", "$.sizeBytes", "must be a non-negative safe integer");
  }
  validateBlobRetentionAt(value["retention"], "$.retention", descriptorClass);
  isoDateValue(value["createdAt"], "$.createdAt");
}

export function validateBlobPutRequest(input: unknown): asserts input is BlobPutRequest {
  const path = "$";
  const value = object(input, path);
  closed(value, ["access", "expectedHash", "class", "scope", "mediaType", "retention", "bytes"], path);
  validateAccess(value["access"], "$.access", "write");
  const access = value["access"] as TrustedBlobAccessContext;
  hash(value["expectedHash"], "$.expectedHash");
  const requestClass = blobClass(value["class"], "$.class");
  validateBlobScopeAt(value["scope"], "$.scope", requestClass);
  requiredString(value, "mediaType", path);
  validateBlobRetentionAt(value["retention"], "$.retention", requestClass);
  if (!(value["bytes"] instanceof Uint8Array)) fail("invalid_type", "$.bytes", "must be Uint8Array");
  if (access.projectId.length === 0) fail("authorization_mismatch", "$.access.projectId", "must identify a Project");
}

export function validateBlobReadRequest(input: unknown): asserts input is BlobReadRequest {
  const path = "$";
  const value = object(input, path);
  closed(
    value,
    ["access", "hash", "expectedClass", "expectedScope", "expectedMediaType", "maxSizeBytes", "readAt"],
    path,
  );
  validateAccess(value["access"], "$.access", "read");
  hash(value["hash"], "$.hash");
  const expectedClass = blobClass(value["expectedClass"], "$.expectedClass");
  validateBlobScopeAt(value["expectedScope"], "$.expectedScope", expectedClass);
  optionalString(value, "expectedMediaType", path);
  const maxSizeBytes = value["maxSizeBytes"];
  if (typeof maxSizeBytes !== "number" || !Number.isSafeInteger(maxSizeBytes) || maxSizeBytes < 0) {
    fail("invalid_value", "$.maxSizeBytes", "must be a non-negative safe integer");
  }
  isoDateValue(value["readAt"], "$.readAt");
}

export function validateBlobRetentionUpdateRequest(
  input: unknown,
): asserts input is BlobRetentionUpdateRequest {
  const path = "$";
  const value = object(input, path);
  closed(value, ["access", "hash", "expectedClass", "expectedScope", "retention"], path);
  validateAccess(value["access"], "$.access", "retain");
  hash(value["hash"], "$.hash");
  const expectedClass = blobClass(value["expectedClass"], "$.expectedClass");
  validateBlobScopeAt(value["expectedScope"], "$.expectedScope", expectedClass);
  validateBlobRetentionAt(value["retention"], "$.retention", expectedClass);
}

export function validateBlobGcRequest(input: unknown): asserts input is BlobGcRequest {
  const path = "$";
  const value = object(input, path);
  closed(value, ["access", "hash", "expectedClass", "expectedScope", "observedAt"], path);
  validateAccess(value["access"], "$.access", "gc");
  hash(value["hash"], "$.hash");
  const expectedClass = blobClass(value["expectedClass"], "$.expectedClass");
  validateBlobScopeAt(value["expectedScope"], "$.expectedScope", expectedClass);
  isoDateValue(value["observedAt"], "$.observedAt");
}

function sameScope(left: BlobScope, right: BlobScope): boolean {
  if (left.class !== right.class) return false;
  if (left.class === "source" && right.class === "source") {
    return left.ownerKind === right.ownerKind && left.ownerRevisionId === right.ownerRevisionId;
  }
  if (left.class === "derived" && right.class === "derived") {
    return (
      left.revisionId === right.revisionId &&
      left.attemptId === right.attemptId &&
      left.outputKind === right.outputKind
    );
  }
  if (left.class === "evidence" && right.class === "evidence") {
    return (
      left.subjectRevisionId === right.subjectRevisionId &&
      left.attemptId === right.attemptId &&
      left.policyDigest === right.policyDigest &&
      left.evidenceKind === right.evidenceKind
    );
  }
  return false;
}

export function assertBlobReadResult(
  request: BlobReadRequest,
  result: { descriptor: BlobDescriptor; bytes: Uint8Array; verifiedHash: string },
): void {
  validateBlobReadRequest(request);
  const { descriptor, bytes, verifiedHash } = result;
  validateBlobDescriptor(descriptor);
  if (descriptor.projectId !== request.access.projectId) {
    fail("authorization_mismatch", "$.descriptor.projectId", "must match authorized Project");
  }
  if (descriptor.hash !== request.hash) fail("invariant_violation", "$.descriptor.hash", "must match requested hash");
  if (descriptor.class !== request.expectedClass) {
    fail("invariant_violation", "$.descriptor.class", "must match requested class");
  }
  if (!sameScope(descriptor.scope, request.expectedScope)) {
    fail("invariant_violation", "$.descriptor.scope", "must match requested scope");
  }
  if (request.expectedMediaType !== undefined && descriptor.mediaType !== request.expectedMediaType) {
    fail("invariant_violation", "$.descriptor.mediaType", "must match requested media type");
  }
  if (descriptor.sizeBytes > request.maxSizeBytes || bytes.byteLength !== descriptor.sizeBytes) {
    fail("invariant_violation", "$.descriptor.sizeBytes", "must match bytes and read bound");
  }
  if (verifiedHash !== descriptor.hash) {
    fail("invariant_violation", "$.verifiedHash", "adapter must verify the returned bytes against the descriptor hash");
  }
  const readAt = Date.parse(request.readAt);
  if (descriptor.retention.kind === "preview_cache" && readAt >= Date.parse(descriptor.retention.expiresAt)) {
    fail("invariant_violation", "$.descriptor.retention", "expired preview cache is not readable");
  }
}

export function assertBlobRetentionTransition(
  descriptor: BlobDescriptor,
  nextRetention: BlobRetention,
): void {
  validateBlobDescriptor(descriptor);
  validateBlobRetentionAt(nextRetention, "$.nextRetention", descriptor.class);
  const current = descriptor.retention;
  if (current.kind === "referenced" && nextRetention.kind !== "referenced") {
    fail("invariant_violation", "$.nextRetention", "durably referenced blobs cannot be downgraded");
  }
  if (current.kind === "audit") {
    if (nextRetention.kind !== "audit") {
      fail("invariant_violation", "$.nextRetention", "evidence cannot leave audit retention");
    }
    if (Date.parse(nextRetention.retainUntil) < Date.parse(current.retainUntil)) {
      fail("invariant_violation", "$.nextRetention.retainUntil", "audit retention cannot be shortened");
    }
    if (current.legalHold && !nextRetention.legalHold) {
      fail("invariant_violation", "$.nextRetention.legalHold", "a legal hold cannot be cleared by retention update");
    }
  }
  if (
    current.kind === "preview_cache" &&
    nextRetention.kind === "preview_cache" &&
    Date.parse(nextRetention.expiresAt) < Date.parse(current.expiresAt)
  ) {
    fail("invariant_violation", "$.nextRetention.expiresAt", "preview retention cannot be shortened");
  }
  if (
    current.kind === "staged" &&
    nextRetention.kind === "staged" &&
    Date.parse(nextRetention.gcEligibleAfter) < Date.parse(current.gcEligibleAfter)
  ) {
    fail("invariant_violation", "$.nextRetention.gcEligibleAfter", "staging grace cannot be shortened");
  }
}

export function isBlobGcEligible(
  descriptor: BlobDescriptor,
  hasDurableReference: boolean,
  observedAt: string,
): boolean {
  validateBlobDescriptor(descriptor);
  const observed = Date.parse(isoDateValue(observedAt, "$.observedAt"));
  if (hasDurableReference || descriptor.retention.kind === "referenced") return false;
  if (descriptor.retention.kind === "staged") {
    return observed >= Date.parse(descriptor.retention.gcEligibleAfter);
  }
  if (descriptor.retention.kind === "preview_cache") {
    return observed >= Date.parse(descriptor.retention.expiresAt);
  }
  if (descriptor.retention.kind === "audit") {
    return !descriptor.retention.legalHold && observed >= Date.parse(descriptor.retention.retainUntil);
  }
  return false;
}
