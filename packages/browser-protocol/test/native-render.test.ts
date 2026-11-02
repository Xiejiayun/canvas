import assert from "node:assert/strict";
import test from "node:test";
import { parseNativeRenderRequest, parseNativeRenderResponse } from "../src/native-render.js";

const digest = `sha256:${"a".repeat(64)}`;
const request = { schemaVersion: 1, renderId: "render-1", kind: "scene", format: "png",
  document: { kind: "scene", schemaVersion: 1 }, sourceContentHash: digest, resourceManifestHash: digest, optionsHash: digest,
  resources: [], options: { viewId: "v1", width: 1600, height: 1200 }, maxOutputBytes: 16 * 1024 * 1024 };

test("native renderer transport rejects URL capabilities, repeated hashes and oversized payloads", () => {
  assert.deepEqual(parseNativeRenderRequest(request), request);
  for (const extra of [{ urls: ["https://example.com"] }, { sourceContentHash: "a".repeat(64) }, { optionsHash: null }]) assert.throws(() => parseNativeRenderRequest({ ...request, ...extra }));
  const resource = { reference: { kind: "canvas-resource", hash: digest, mediaType: "model/gltf-binary", sizeBytes: 1 }, base64: "YQ==" };
  assert.throws(() => parseNativeRenderRequest({ ...request, resources: [resource, resource] }), /duplicates/);
  assert.throws(() => parseNativeRenderRequest({ ...request, resources: [{ ...resource, url: "https://example.com" }] }), /unexpected/);
  assert.throws(() => parseNativeRenderRequest({ ...request, resources: [{ ...resource, base64: "YQ=A" }] }));
  assert.throws(() => parseNativeRenderRequest({ ...request, document: { kind: "scene", text: "a".repeat(1024 * 1024) } }), /document byte budget/);
  assert.throws(() => parseNativeRenderRequest({ ...request, maxOutputBytes: 16 * 1024 * 1024 + 1 }));
});

test("transport handles an admitted 8 MiB GLB without regex stack exhaustion", () => {
  const bytes = Buffer.alloc(8 * 1024 * 1024, 1);
  const parsed = parseNativeRenderRequest({ ...request, resources: [{ reference: { kind: "canvas-resource", hash: digest, mediaType: "model/gltf-binary", sizeBytes: bytes.length }, base64: bytes.toString("base64") }] });
  assert.equal(parsed.resources[0]?.reference.sizeBytes, bytes.length);
});

test("native renderer result must carry format, raster dimensions and Poster font identity", () => {
  const response = { schemaVersion: 1, renderId: "render-1", kind: "poster", format: "png", sourceContentHash: digest, resourceManifestHash: digest, optionsHash: digest,
    rendererVersion: "poster-1", fontSetHash: digest, mediaType: "image/png", sha256: digest, bytes: 1, base64: "YQ==", pageCount: 1, widthPx: 640, heightPx: 480 };
  assert.deepEqual(parseNativeRenderResponse(response), response);
  for (const key of ["fontSetHash", "pageCount", "widthPx", "optionsHash"]) {
    const changed: Record<string, unknown> = { ...response }; delete changed[key];
    assert.throws(() => parseNativeRenderResponse(changed));
  }
  assert.throws(() => parseNativeRenderResponse({ ...response, mediaType: "image/jpeg" }));
  assert.throws(() => parseNativeRenderResponse({ ...response, bytes: 2 }));
  const inspected = { ...response, contentInspection: { visiblePixels: 100, totalPixels: 640 * 480 } };
  assert.deepEqual(parseNativeRenderResponse(inspected), inspected);
  for (const contentInspection of [{ visiblePixels: -1, totalPixels: 640 * 480 }, { visiblePixels: 400000, totalPixels: 640 * 480 }, { visiblePixels: 1, totalPixels: 1 }, { visiblePixels: 0.1, totalPixels: 640 * 480 }]) assert.throws(() => parseNativeRenderResponse({ ...response, contentInspection }));
  assert.equal(parseNativeRenderRequest({ ...request, inspectContent: true }).inspectContent, true);
  assert.throws(() => parseNativeRenderRequest({ ...request, inspectContent: false }));
  assert.throws(() => parseNativeRenderRequest({ ...request, format: "glb", options: {}, inspectContent: true }));
});
