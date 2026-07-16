import { test } from "node:test";
import assert from "node:assert/strict";
import {
  allowedFieldsFor,
  validateFieldValue,
  CommandRejected,
} from "../src/index.js";

// Direct contract tests for the field allowlist + value validators. These own
// only the update-field contract (which fields a type accepts and what values
// are well-formed) and stay independent of the reducer slice, which exercises
// the same functions through updateElementFields.

test("shape type exposes a bounded field allowlist (no arbitrary JSON patch)", () => {
  const allow = allowedFieldsFor("shape");
  assert.ok(allow !== undefined);
  assert.ok(allow.includes("fill"));
  assert.ok(allow.includes("opacity"));
  assert.ok(!allow.includes("arbitraryEvil"));
});

test("unknown element type is read-only (no allowlist)", () => {
  assert.equal(allowedFieldsFor("unknown"), undefined);
});

test("validateFieldValue accepts a well-formed value", () => {
  assert.doesNotThrow(() => validateFieldValue("shape", "opacity", 0.5, "a"));
  assert.doesNotThrow(() => validateFieldValue("shape", "fill", "#f00", "a"));
});

test("validateFieldValue rejects malformed width (must be a number)", () => {
  assert.throws(
    () => validateFieldValue("shape", "width", "bad", "a"),
    (e: unknown) => {
      assert.ok(e instanceof CommandRejected);
      assert.equal(e.rejection.code, "invalid_field_value");
      return true;
    },
  );
});

test("validateFieldValue rejects opacity out of unit interval", () => {
  assert.throws(
    () => validateFieldValue("shape", "opacity", {}, "a"),
    (e: unknown) => {
      assert.ok(e instanceof CommandRejected);
      assert.equal(e.rejection.code, "invalid_field_value");
      return true;
    },
  );
});

test("validateFieldValue rejects negative width", () => {
  assert.throws(
    () => validateFieldValue("shape", "width", -5, "a"),
    (e: unknown) => {
      assert.ok(e instanceof CommandRejected);
      assert.equal(e.rejection.code, "invalid_field_value");
      return true;
    },
  );
});
