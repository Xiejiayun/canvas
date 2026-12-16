import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { deflateSync } from "node:zlib";
import { createEmptyDocument, createDeskDocument, importNative, exportSceneStl } from "@societas/scene-core";
import { initialPosterScene, importNativePoster } from "@societas/poster-core";
import { nativeExportHash, type NativeExportSource } from "@societas/persistence-postgres";
import type { NativeExportJob } from "@societas/editable-artifact-contracts";
import { CompositeNativeExportRenderer, HttpNativeExportRenderer, NativeExportRenderError } from "../src/native-export-renderer.js";

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==", "base64");
const hash = (bytes: Uint8Array) => `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
const now = "2026-10-30T00:00:00.000Z";
function solidPng(width: number, height: number): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]), output = Buffer.alloc(body.length + 8); output.writeUInt32BE(data.length); body.copy(output, 4);
    let crc = 0xffffffff;
    for (const byte of body) { crc ^= byte; for (let bit = 0; bit < 8; bit++) crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1; }
    output.writeUInt32BE((crc ^ 0xffffffff) >>> 0, output.length - 4); return output;
  };
  const header = Buffer.alloc(13); header.writeUInt32BE(width); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 6;
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]), chunk("IHDR", header), chunk("IDAT", deflateSync(Buffer.alloc((width * 4 + 1) * height))), chunk("IEND", Buffer.alloc(0))]);
}
const base = { schemaVersion: 1 as const, exportId: "export-1", projectId: "project-1", artifactId: "artifact-1", revisionId: "revision-1", status: "running" as const, createdAt: now, updatedAt: now };
test("native renderer client verifies provenance, actual file dimensions, byte digest, and bounded errors", async () => {
  const scene = initialPosterScene(), pageId = scene.pageOrder[0]!;
  scene.pages[pageId]!.size = { width: 64, height: 96 }; const renderedPng = solidPng(64, 96);
  const source: NativeExportSource = { document: { schemaVersion: 1, kind: "poster", prototypeId: "artifact-1", name: "Poster", createdAt: now, updatedAt: now, content: { format: "canvas-poster/1", scene, resources: {} } }, resources: [] };
  const selection = { kind: "poster" as const, format: "png" as const, options: { pageId, scale: 1 } };
  const job: NativeExportJob = { ...base, ...selection, sourceContentHash: nativeExportHash(source.document), resourceManifestHash: nativeExportHash([]), optionsHash: nativeExportHash(selection) };
  const response = { schemaVersion: 1, renderId: job.exportId, kind: job.kind, format: job.format, sourceContentHash: job.sourceContentHash, resourceManifestHash: job.resourceManifestHash,
    optionsHash: job.optionsHash, rendererVersion: "test-renderer/1", fontSetHash: hash(new Uint8Array()), mediaType: "image/png", bytes: renderedPng.length, sha256: hash(renderedPng), base64: renderedPng.toString("base64"), pageCount: 1, widthPx: 64, heightPx: 96 };
  const render = (body: unknown, status = 200, headers?: Record<string, string>, selectedJob = job, inspectContent?: true) => new HttpNativeExportRenderer({ baseUrl: "http://runner.invalid", tokenFile: "unused", timeoutMs: 1000, readToken: async () => "a".repeat(32),
    fetchImpl: (async (url, init) => { assert.equal(url, "http://runner.invalid/v1/native-renders"); assert.equal(init!.redirect, "error"); assert.equal(JSON.parse(String(init!.body)).document.kind, "poster"); return new Response(JSON.stringify(body), { status, ...(headers ? { headers } : {}) }); }) as typeof fetch,
  }).render({ job: selectedJob, source, signal: new AbortController().signal, ...(inspectContent === undefined ? {} : { inspectContent }) });
  assert.deepEqual((await render(response)).bytes, renderedPng);
  const contentInspection = { visiblePixels: 100, totalPixels: 64 * 96 };
  assert.deepEqual((await render({ ...response, contentInspection }, 200, undefined, job, true)).contentInspection, contentInspection);
  await assert.rejects(render(response, 200, undefined, job, true), /inspection does not match/);
  await assert.rejects(render({ ...response, contentInspection }), /inspection does not match/);
  for (const patch of [{ sourceContentHash: hash(Buffer.from("other")) }, { renderId: "wrong" }, { optionsHash: hash(Buffer.from("other")) }, { resourceManifestHash: hash(Buffer.from("other")) }, { sha256: hash(Buffer.from("other")) }, { widthPx: 2 }, { pageCount: 2 }]) await assert.rejects(render({ ...response, ...patch }));
  await assert.rejects(render({ error: { code: "needs_batches", message: "Split the pages." } }, 422), error => error instanceof Error && "code" in error && error.code === "needs_batches");
  const details = { findings: [{ pageId, elementId: "headline", code: "text-overflow", requiredHeight: 120 }] };
  await assert.rejects(render({ error: { code: "poster_text_invalid", message: "Text needs repair.", details } }, 422), error => {
    assert.ok(error instanceof NativeExportRenderError); assert.deepEqual(error.details, details); return true;
  });
  await assert.rejects(render(response, 200, { "content-length": "999999999" }), /byte budget/);
  await assert.rejects(render({ ...response, widthPx: 1, heightPx: 1, base64: png.toString("base64"), bytes: png.length, sha256: hash(png) }), /pinned Poster page and scale/);
  const larger = solidPng(128, 192), largerResponse = { ...response, widthPx: 128, heightPx: 192, base64: larger.toString("base64"), bytes: larger.length, sha256: hash(larger) };
  await assert.rejects(render(largerResponse), /pinned Poster page and scale/);
  const doubled = { ...selection, options: { pageId, scale: 2 } }, doubledJob: NativeExportJob = { ...job, ...doubled, optionsHash: nativeExportHash(doubled) };
  assert.deepEqual((await render({ ...largerResponse, optionsHash: doubledJob.optionsHash }, 200, undefined, doubledJob)).bytes, larger);
  let requests = 0;
  const server = createServer((_request, reply) => { requests++; reply.writeHead(307, { location: "/sink" }); reply.end(); });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address(); assert.ok(address && typeof address !== "string");
    const client = new HttpNativeExportRenderer({ baseUrl: `http://127.0.0.1:${address.port}`, tokenFile: "unused", readToken: async () => "a".repeat(32), timeoutMs: 2000 });
    await assert.rejects(client.render({ job, source, signal: new AbortController().signal }), /fetch failed/);
    assert.equal(requests, 1, "private documents and runner credentials must not follow redirects");
  } finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
});

test("native source archives reopen with exact Poster bytes and Scene document", async () => {
  const renderer = new CompositeNativeExportRenderer(), signal = new AbortController().signal;
  const scene = initialPosterScene(); scene.assets["photo"] = { byteLength: png.length, mediaType: "image/png", width: 1, height: 1 };
  const ref = { kind: "canvas-resource" as const, hash: hash(png), sizeBytes: png.length, mediaType: "image/png" };
  const poster: NativeExportSource = { document: { schemaVersion: 1, kind: "poster", prototypeId: "artifact-1", name: "Poster", createdAt: now, updatedAt: now, content: { format: "canvas-poster/1", scene, resources: { photo: ref } } }, resources: [{ resource: ref, bytes: png }] };
  const posterSelection = { kind: "poster" as const, format: "poster" as const, options: {} };
  const posterJob: NativeExportJob = { ...base, ...posterSelection, sourceContentHash: nativeExportHash(poster.document), resourceManifestHash: nativeExportHash([ref]), optionsHash: nativeExportHash(posterSelection) };
  const exported = await renderer.render({ job: posterJob, source: poster, signal });
  assert.equal(exported.result.contentHash, hash(exported.bytes)); assert.equal(exported.result.mediaType, "application/json");
  assert.match(exported.result.filename, /^poster-export-1\.poster$/);
  const reopened = await importNativePoster(exported.bytes); assert.deepEqual(reopened.scene, scene); assert.deepEqual(reopened.assets["photo"], new Uint8Array(png));
  const content = createEmptyDocument(), sceneSource: NativeExportSource = { document: { schemaVersion: 1, kind: "scene", prototypeId: "artifact-1", name: "Modern Loft Scene", createdAt: now, updatedAt: now, content }, resources: [] };
  const selection = { kind: "scene" as const, format: "scene" as const, options: {} };
  const sceneJob: NativeExportJob = { ...base, ...selection, sourceContentHash: nativeExportHash(sceneSource.document), resourceManifestHash: nativeExportHash([]), optionsHash: nativeExportHash(selection) };
  const sceneRendered = await renderer.render({ job: sceneJob, source: sceneSource, signal });
  assert.equal(sceneRendered.result.filename, "modern-loft-scene-export-1.scene.zip");
  assert.deepEqual((await importNative(sceneRendered.bytes)).document, content);
});
test("fixed-revision STL exports return real binary meshes and audit metadata without a browser", async () => {
  const content = createDeskDocument(), source: NativeExportSource = { document: { schemaVersion: 1, kind: "scene", prototypeId: "artifact-1", name: "Desk", createdAt: now, updatedAt: now, content }, resources: [] };
  const first = Object.entries(content.scene.nodes).find(([, node]) => node.kind === "primitive")!;
  content.scene.nodes = { [first[0]]: { ...first[1], parentId: null } };
  const selection = { kind: "scene" as const, format: "stl" as const, options: {} };
  const job: NativeExportJob = { ...base, ...selection, sourceContentHash: nativeExportHash(source.document), resourceManifestHash: nativeExportHash([]), optionsHash: nativeExportHash(selection) };
  const exported = await new CompositeNativeExportRenderer().render({ job, source, signal: new AbortController().signal });
  const expected = exportSceneStl(content);
  assert.deepEqual(exported.bytes, expected.bytes); assert.deepEqual(exported.result.report, expected.report);
  assert.equal(exported.result.mediaType, "model/stl"); assert.equal(exported.result.contentHash, hash(exported.bytes));
  assert.ok(expected.report.triangles > 0);
  const binary = Buffer.from(exported.bytes); assert.equal(binary.length, 84 + 50 * binary.readUInt32LE(80));
  const aborted = AbortSignal.abort();
  await assert.rejects(new CompositeNativeExportRenderer().render({ job, source, signal: aborted }));
});
