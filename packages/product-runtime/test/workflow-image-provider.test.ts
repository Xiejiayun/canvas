import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { test } from "node:test";

import {
  AerialWorkflowImageProvider,
  deterministicWorkflowImageProvider,
  ensureRasterWorkflowImage,
  inspectImageBytes,
  materializeLocalImageRecipe,
  type WorkflowImageBinary,
} from "../src/index.js";

function png(width = 1, height = 1): Uint8Array {
  const bytes = new Uint8Array(24);
  bytes.set([137, 80, 78, 71, 13, 10, 26, 10], 0);
  bytes.set(new TextEncoder().encode("IHDR"), 12);
  new DataView(bytes.buffer).setUint32(16, width);
  new DataView(bytes.buffer).setUint32(20, height);
  return bytes;
}

const SIGNAL = new AbortController().signal;

test("Image byte inspection and deterministic generation are bounded and reproducible", async () => {
  assert.deepEqual(inspectImageBytes(png(32, 24), "image/png"), {
    bytes: png(32, 24),
    mediaType: "image/png",
    width: 32,
    height: 24,
  });
  assert.throws(() => inspectImageBytes(png(), "image/jpeg"), /does not match/u);

  const input = { prompt: "Editorial operations workspace", size: "1024x1024" as const, quality: "medium" as const, format: "png" as const, signal: SIGNAL };
  const first = await deterministicWorkflowImageProvider.generate(input);
  const second = await deterministicWorkflowImageProvider.generate(input);
  assert.equal(first.mediaType, "image/svg+xml");
  assert.equal(first.width, 1024);
  assert.deepEqual(first.bytes, second.bytes);
  assert.match(new TextDecoder().decode(first.bytes), /SIMULATED IMAGE/u);
});

test("local Image recipes materialize crop, filters, and edge expansion without a model", () => {
  const source = inspectImageBytes(png(100, 80), "image/png");
  const materialized = materializeLocalImageRecipe(source, {
    mode: "edit",
    prompt: "",
    sourceRevisionId: "source-1",
    maskRevisionId: "",
    size: "1024x1024",
    quality: "medium",
    format: "png",
    crop: { enabled: true, x: 10, y: 5, width: 70, height: 60 },
    adjustments: { brightness: .1, contrast: 0, saturation: -.2, blur: 0 },
    expand: { enabled: true, top: 2, right: 4, bottom: 6, left: 8, fillMode: "edge", prompt: "" },
  });
  assert.equal(materialized.image.mediaType, "image/svg+xml");
  assert.equal(materialized.image.width, 82);
  assert.equal(materialized.image.height, 68);
  assert.deepEqual(materialized.steps.map((step) => step.type), ["crop", "filter", "filter", "expand"]);

  const generatedExpansion = materializeLocalImageRecipe(source, {
    mode: "edit",
    prompt: "Generate the missing scene",
    sourceRevisionId: "source-1",
    maskRevisionId: "",
    size: "1024x1024",
    quality: "medium",
    format: "png",
    crop: { enabled: true, x: 10, y: 5, width: 70, height: 60 },
    adjustments: { brightness: 0, contrast: 0, saturation: 0, blur: 0 },
    expand: { enabled: true, top: 20, right: 20, bottom: 20, left: 20, fillMode: "generate", prompt: "Continue the scene" },
  });
  assert.equal(generatedExpansion.image.width, 70);
  assert.equal(generatedExpansion.image.height, 60);
});

test("live Image generation and editing use the Image API request shapes", async () => {
  const requests: Array<{ url: string; init?: RequestInit }> = [];
  const responseBody = { data: [{ b64_json: Buffer.from(png(16, 12)).toString("base64"), revised_prompt: "Revised editorial image" }] };
  const provider = new AerialWorkflowImageProvider({
    baseUrl: "https://image.example.test/v1",
    apiKeyFile: "image.key",
    model: "image-model-1",
    timeoutMs: 5_000,
    readApiKey: async () => "secret-key",
    fetchImpl: async (input, init) => {
      requests.push({ url: String(input), ...(init === undefined ? {} : { init }) });
      return new Response(JSON.stringify(responseBody), { status: 200, headers: { "content-type": "application/json", "x-request-id": "request-1" } });
    },
  });

  const generated = await provider.generate({ prompt: "Editorial workspace", size: "1024x1024", quality: "high", format: "png", signal: SIGNAL });
  assert.equal(generated.requestId, "request-1");
  assert.equal(generated.revisedPrompt, "Revised editorial image");
  assert.equal(requests[0]?.url, "https://image.example.test/v1/images/generations");
  assert.deepEqual(JSON.parse(String(requests[0]?.init?.body)), {
    model: "image-model-1",
    prompt: "Editorial workspace",
    n: 1,
    size: "1024x1024",
    quality: "high",
    output_format: "png",
  });
  assert.equal(new Headers(requests[0]?.init?.headers).get("authorization"), "Bearer secret-key");

  await provider.edit({
    prompt: "Replace the background",
    size: "1024x1024",
    quality: "medium",
    format: "png",
    signal: SIGNAL,
    source: inspectImageBytes(png(16, 12), "image/png"),
    mask: inspectImageBytes(png(16, 12), "image/png"),
  });
  assert.equal(requests[1]?.url, "https://image.example.test/v1/images/edits");
  assert.ok(requests[1]?.init?.body instanceof FormData);
  const form = requests[1]!.init!.body as FormData;
  assert.equal(form.get("model"), "image-model-1");
  assert.equal(form.get("prompt"), "Replace the background");
  assert.ok(form.get("image") instanceof Blob);
  assert.ok(form.get("mask") instanceof Blob);
});

test("chained SVG workflow images avoid nested base64 bloat and rasterize cleanly for live providers", async () => {
  const input = { prompt: "Step one concept", size: "1024x1024" as const, quality: "medium" as const, format: "png" as const, signal: SIGNAL };
  let current: WorkflowImageBinary = await deterministicWorkflowImageProvider.generate(input);
  for (let i = 0; i < 4; i++) {
    const edited = materializeLocalImageRecipe(current, {
      mode: "edit",
      prompt: "",
      sourceRevisionId: `rev-${i}`,
      maskRevisionId: "",
      size: "1024x1024",
      quality: "medium",
      format: "png",
      crop: { enabled: false, x: 0, y: 0, width: current.width, height: current.height },
      adjustments: { brightness: 0.05, contrast: 0, saturation: 0, blur: 0 },
      expand: { enabled: false, top: 0, right: 0, bottom: 0, left: 0, fillMode: "edge", prompt: "" },
    });
    current = edited.image;
  }
  const svgText = new TextDecoder().decode(current.bytes);
  assert.doesNotMatch(svgText, /data:image\/svg\+xml;base64,/u, "chained SVG edits must not nest base64 SVG data URLs");
  assert.ok(current.bytes.byteLength < 10_000, "chained SVG size stays bounded");

  const raster = ensureRasterWorkflowImage(current);
  assert.equal(raster.mediaType, "image/png");
  assert.equal(raster.width, 1024);
  assert.equal(raster.height, 1024);
  assert.deepEqual(inspectImageBytes(raster.bytes, "image/png").width, 1024);
});
