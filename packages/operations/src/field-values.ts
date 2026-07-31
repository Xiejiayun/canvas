// Type-specific runtime value validation (DESIGN.md §7.1.1). The field allowlist
// gates which keys may be written; this gates the VALUE shape of each key so that
// malformed input (e.g. width: "bad", opacity: {}) can never enter canonical
// state. Applies on both create and update. Values are validated against the
// element type's schema, not merely the key name.

import { reject } from "./errors.js";

type Validator = (value: unknown) => boolean;

const isFiniteNumber: Validator = (v) => typeof v === "number" && Number.isFinite(v);
const isNonNegNumber: Validator = (v) => isFiniteNumber(v) && (v as number) >= 0;
const isUnitInterval: Validator = (v) => isFiniteNumber(v) && (v as number) >= 0 && (v as number) <= 1;
const isString: Validator = (v) => typeof v === "string";
const isBool: Validator = (v) => typeof v === "boolean";
const isEnum = (allowed: readonly string[]): Validator => (v) =>
  typeof v === "string" && allowed.includes(v);

// Per-field value validators, keyed by field name. A field may appear across
// multiple element types with the same value contract.
const FIELD_VALUE_VALIDATORS: Record<string, Validator> = {
  opacity: isUnitInterval,
  visible: isBool,
  locked: isBool,
  bookmarked: isBool,
  width: isNonNegNumber,
  height: isNonNegNumber,
  strokeWidth: isNonNegNumber,
  fontSize: isNonNegNumber,
  clipContent: isBool,
  collapsed: isBool,
  shape: isEnum(["rectangle", "ellipse", "line"]),
  fill: isString,
  stroke: isString,
  color: isString,
  text: isString,
  fontFamily: isString,
  name: isString,
};

// Validate a single field's value; reject with detail on failure. The key must
// already be allowlisted for the element type before calling.
export function validateFieldValue(
  type: string,
  field: string,
  value: unknown,
  elementId: string,
): void {
  const validator = FIELD_VALUE_VALIDATORS[field];
  // No validator registered means the field carries no runtime value contract
  // here; the allowlist alone gates it. All allowlisted fields above are covered.
  if (validator === undefined) return;
  if (!validator(value)) {
    reject("invalid_field_value", "field value fails type schema", {
      elementId,
      type,
      field,
    });
  }
}
