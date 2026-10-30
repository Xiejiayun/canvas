import assert from "node:assert/strict";
import { test } from "node:test";

import { BlobStoreValidationError, validateArtifactResourceRef } from "../src/index.js";

const reference = () => ({
  kind: "canvas-resource",
  hash: `sha256:${"a".repeat(64)}`,
  mediaType: "model/gltf-binary",
  sizeBytes: 123,
});

test("resource references round trip through JSON without granting access", () => {
  const value: unknown = JSON.parse(JSON.stringify(reference()));
  validateArtifactResourceRef(value);
  assert.equal(value.hash, reference().hash);
  assert.deepEqual(Object.keys(value).sort(), ["hash", "kind", "mediaType", "sizeBytes"]);
  validateArtifactResourceRef({ ...reference(), sizeBytes: 0 });
  validateArtifactResourceRef({ ...reference(), mediaType: "image/svg+xml" });
});

test("resource references reject ambiguous hashes, sizes and transport fields", () => {
  const invalid = [
    null, [], "blob", { ...reference(), kind: "sblob" },
    { ...reference(), hash: "a".repeat(64) },
    { ...reference(), hash: `sha256:${"A".repeat(64)}` },
    ...[-1, -0, 0.5, Infinity, NaN, Number.MAX_SAFE_INTEGER + 1, "123"].map(sizeBytes => ({ ...reference(), sizeBytes })),
    ...["", "image/PNG", "image", "text/plain; charset=utf-8", "image/png\r\nX-Test: true", " image/png", "image/*"].map(mediaType => ({ ...reference(), mediaType })),
    { ...reference(), url: "https://example.test/private" },
    { ...reference(), token: "opaque" },
  ];
  for (const value of invalid) assert.throws(() => validateArtifactResourceRef(value), BlobStoreValidationError);
  for (const key of Object.keys(reference())) {
    const value: Record<string, unknown> = reference();
    delete value[key];
    assert.throws(() => validateArtifactResourceRef(value), BlobStoreValidationError);
  }
});

test("resource references reject instances and fields lost or executed during serialization", () => {
  const hidden = Object.defineProperty(reference(), "token", { value: "opaque", enumerable: false });
  const symbol = { ...reference(), [Symbol("token")]: "opaque" };
  let getterCalls = 0;
  const accessor = Object.defineProperty(reference(), "hash", { get() { getterCalls += 1; return reference().hash; }, enumerable: true });
  const inherited = Object.create(reference());
  for (const value of [hidden, symbol, accessor, inherited]) {
    assert.throws(() => validateArtifactResourceRef(value), BlobStoreValidationError);
  }
  assert.equal(getterCalls, 0);
});
