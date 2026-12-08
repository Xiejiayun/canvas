// Closed runtime schema validation for element creation (DESIGN.md §6.3, §7.1,
// invariant §20.9). Untrusted client JSON must not reach canonical state: a
// createElement payload is validated as a discriminated, closed shape — required
// fields present and well-typed, base fields (including transform) valid, and no
// keys outside the type's schema. Unknown/future types are only admitted through
// the explicit opaque `unknown` envelope, never by an arbitrary `type` string.

import { reject } from "./errors.js";
import { validateFieldValue } from "./field-values.js";

type FieldSpec = { required: boolean; check: (v: unknown) => boolean };

const num = (v: unknown): boolean => typeof v === "number" && Number.isFinite(v);
const nonNeg = (v: unknown): boolean => num(v) && (v as number) >= 0;
const str = (v: unknown): boolean => typeof v === "string";
const bool = (v: unknown): boolean => typeof v === "boolean";
const unit = (v: unknown): boolean => num(v) && (v as number) >= 0 && (v as number) <= 1;

function isTransform(v: unknown): boolean {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return false;
  const t = v as Record<string, unknown>;
  let count = 0;
  for (const key in t) {
    if (Object.hasOwn(t, key)) count++;
  }
  if (count !== 5) return false;
  return num(t["x"]) && num(t["y"]) && num(t["scaleX"]) && num(t["scaleY"]) && num(t["rotation"]);
}

// Base fields present on every element variant. `id`/`type` are handled by the
// caller (id existence + discriminant). elementRevision/createdBy/updatedBy are
// server-owned and MUST NOT appear in client input.
const BASE_SPEC: Record<string, FieldSpec> = {
  id: { required: true, check: str },
  type: { required: true, check: str },
  schemaVersion: { required: true, check: (v) => num(v) && Number.isInteger(v) },
  parentId: { required: false, check: str },
  transform: { required: true, check: isTransform },
  opacity: { required: true, check: unit },
  visible: { required: true, check: bool },
  locked: { required: true, check: bool },
  bookmarked: { required: false, check: bool },
};

// Type-specific field specs (in addition to BASE_SPEC).
const TYPE_SPEC: Record<string, Record<string, FieldSpec>> = {
  shape: {
    shape: { required: true, check: (v) => v === "rectangle" || v === "ellipse" || v === "line" },
    fill: { required: false, check: str },
    stroke: { required: false, check: str },
    strokeWidth: { required: false, check: nonNeg },
    width: { required: true, check: nonNeg },
    height: { required: true, check: nonNeg },
  },
  text: {
    text: { required: true, check: str },
    fontFamily: { required: false, check: str },
    fontSize: { required: false, check: nonNeg },
    color: { required: false, check: str },
    width: { required: true, check: nonNeg },
    height: { required: true, check: nonNeg },
  },
  image: {
    artifactId: { required: true, check: str },
    artifactRevisionId: { required: true, check: str },
    width: { required: true, check: nonNeg },
    height: { required: true, check: nonNeg },
  },
  frame: {
    name: { required: false, check: str },
    width: { required: true, check: nonNeg },
    height: { required: true, check: nonNeg },
    clipContent: { required: true, check: bool },
    collapsed: { required: false, check: bool },
  },
  group: {},
  diagram: {
    artifactId: { required: true, check: str },
    artifactRevisionId: { required: true, check: str },
    width: { required: true, check: nonNeg },
    height: { required: true, check: nonNeg },
  },
  ui: {
    artifactId: { required: true, check: str },
    artifactRevisionId: { required: true, check: str },
    width: { required: true, check: nonNeg },
    height: { required: true, check: nonNeg },
  },
  video: {
    artifactId: { required: true, check: str },
    artifactRevisionId: { required: true, check: str },
    width: { required: true, check: nonNeg },
    height: { required: true, check: nonNeg },
  },
  model3d: {
    artifactId: { required: true, check: str },
    artifactRevisionId: { required: true, check: str },
    width: { required: true, check: nonNeg },
    height: { required: true, check: nonNeg },
  },
  poster: {
    artifactId: { required: true, check: str },
    artifactRevisionId: { required: true, check: str },
    width: { required: true, check: nonNeg },
    height: { required: true, check: nonNeg },
  },
};

// Precomputed merged schemas per known element type to avoid per-call object spread allocations.
const MERGED_TYPE_SPEC: Record<string, Record<string, FieldSpec>> = {};
const MERGED_TYPE_ENTRIES: Record<string, readonly [string, FieldSpec][]> = {};
for (const [typeName, typeSpec] of Object.entries(TYPE_SPEC)) {
  const merged = { ...BASE_SPEC, ...typeSpec };
  MERGED_TYPE_SPEC[typeName] = merged;
  MERGED_TYPE_ENTRIES[typeName] = Object.entries(merged);
}

const UNKNOWN_ENVELOPE_SPEC: Record<string, FieldSpec> = {
  ...BASE_SPEC,
  unknownType: { required: true, check: str },
  raw: {
    required: true,
    check: (v) => typeof v === "object" && v !== null && !Array.isArray(v),
  },
};
const UNKNOWN_ENVELOPE_ENTRIES: readonly [string, FieldSpec][] = Object.entries(UNKNOWN_ENVELOPE_SPEC);

// Known discriminants. An input `type` outside this set is NOT silently accepted:
// forward-compatible payloads must arrive as the explicit `unknown` envelope.
const KNOWN_TYPES = new Set([...Object.keys(TYPE_SPEC), "unknown"]);

function fail(elementId: unknown, reason: string, detail: Record<string, unknown>): never {
  reject("invalid_field_value", reason, { elementId, ...detail });
}

// Validate a createElement payload as a closed discriminated shape. Runs before
// the element enters canonical state. `parentId` here reflects the resolved value
// the reducer will store (op.parentId ?? input.parentId).
export function validateNewElement(input: Record<string, unknown>): void {
  const id = input["id"];
  const type = input["type"];
  if (!str(id)) fail(id, "element id must be a string", { field: "id" });
  if (!str(type)) fail(id, "element type must be a string", { field: "type" });

  if (!KNOWN_TYPES.has(type as string)) {
    // Arbitrary future type must not auto-pass: it can only enter via the
    // explicit `unknown` opaque envelope (§20.9).
    fail(id, "unknown type must use the explicit 'unknown' envelope", {
      field: "type",
      type,
    });
  }

  if (type === "unknown") {
    validateUnknownEnvelope(id, input);
    return;
  }

  const spec = MERGED_TYPE_SPEC[type as string]!;
  const entries = MERGED_TYPE_ENTRIES[type as string]!;

  // Reject any key outside the closed schema (no smuggled artifactId, etc.).
  for (const key in input) {
    if (Object.hasOwn(input, key) && spec[key] === undefined) {
      fail(id, "field not in element schema", { field: key, type });
    }
  }
  // Required present + every present value well-typed.
  for (let i = 0; i < entries.length; i++) {
    const [field, fieldSpec] = entries[i]!;
    const value = input[field];
    if (value === undefined) {
      if (fieldSpec.required) {
        fail(id, "missing required field", { field, type });
      }
      continue;
    }
    if (!fieldSpec.check(value)) {
      fail(id, "field value fails type schema", { field, type });
    }
    // Keep parity with the update path's value contract where they overlap.
    validateFieldValue(type as string, field, value, id as string);
  }
}

// The opaque envelope: fixed set of structural fields; `raw` carries the
// original foreign payload verbatim and is intentionally not key-restricted.
function validateUnknownEnvelope(id: unknown, input: Record<string, unknown>): void {
  for (const key in input) {
    if (Object.hasOwn(input, key) && UNKNOWN_ENVELOPE_SPEC[key] === undefined) {
      fail(id, "field not in unknown envelope schema", { field: key });
    }
  }
  for (let i = 0; i < UNKNOWN_ENVELOPE_ENTRIES.length; i++) {
    const [field, fieldSpec] = UNKNOWN_ENVELOPE_ENTRIES[i]!;
    const value = input[field];
    if (value === undefined) {
      if (fieldSpec.required) fail(id, "missing required envelope field", { field });
      continue;
    }
    if (!fieldSpec.check(value)) {
      fail(id, "envelope field fails schema", { field });
    }
  }
}

// Validate a Transform2D value supplied by transformElements. Exposed for the
// reducer's transform path. Enforces 5 finite numbers; scale must be non-zero to
// avoid degenerate/non-invertible transforms.
export function validateTransform(elementId: string, transform: unknown): void {
  if (!isTransform(transform)) {
    reject("invalid_field_value", "transform must have finite x/y/scaleX/scaleY/rotation", {
      elementId,
      field: "transform",
    });
  }
  const t = transform as Record<string, number>;
  if (t["scaleX"] === 0 || t["scaleY"] === 0) {
    reject("invalid_field_value", "transform scale must be non-zero", {
      elementId,
      field: "transform",
    });
  }
}
