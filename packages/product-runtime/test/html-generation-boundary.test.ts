import assert from "node:assert/strict";
import test from "node:test";
import { generateDemoPrototype } from "@societas/prototype-artifacts";
import { inspectedHtmlGenerationProvider } from "../src/html-generation-boundary.js";
import { htmlInspectorFixture } from "./fixtures/html-inspector.js";
import { completedCheckpointResult, type PrototypeGenerationCheckpoint, type PrototypeGenerationInput } from "../src/prototype-generation-provider.js";
import { htmlAppDocument } from "./fixtures/html-app.js";

test("publishing hosts continue native HTML generation with an honest warning when inspection is unavailable", async () => {
  const calls: PrototypeGenerationInput[] = [];
  const provider = { id: "test", async generate(input: PrototypeGenerationInput) { calls.push(input); return { document: generateDemoPrototype(input), providerId: "test" }; } };
  const guarded = inspectedHtmlGenerationProvider(provider, undefined);
  const input = { kind: "web" as const, prototypeId: "app", intent: "Create pages", now: "2026-09-14" };
  for (const purpose of [undefined, "design", "prototype"] as const) {
    const result = await guarded.generate({ ...input, ...(purpose === undefined ? {} : { purpose }) });
    assert.equal(result.progress?.warnings?.[0]?.code, "generation_visual_review_unavailable");
    assert.match(result.progress!.warnings![0]!.message, /has not passed rendered review/);
  }
  const html = { schemaVersion: 1 as const, kind: "html" as const, prototypeId: "app", name: "Legacy App", preset: "web" as const, entrypoint: "index.html", files: [{ path: "index.html", content: "<h1>Legacy</h1>" }], defaultViewport: { width: 1280, height: 800 }, createdAt: input.now, updatedAt: input.now };
  assert.equal((await guarded.generate({ ...input, artifactEdit: { document: html, scope: "prototype", semanticObjectIds: [] } })).progress?.warnings?.[0]?.code, "generation_visual_review_unavailable");
  assert.equal(calls.length, 4);
  assert.equal((await guarded.generate({ ...input, kind: "diagram" })).progress, undefined);
  const ui = generateDemoPrototype(input);
  await guarded.generate({ ...input, artifactEdit: { document: ui, scope: "prototype", semanticObjectIds: [] } });
  await inspectedHtmlGenerationProvider(provider, htmlInspectorFixture()).generate({ ...input, purpose: "design" });
  assert.equal(calls.length, 7);
});

test("replaying an already reviewed checkpoint does not invent an unavailable-review warning", async () => {
  const document = htmlAppDocument();
  const checkpoint: PrototypeGenerationCheckpoint = {
    version: 1, providerId: "test", prototypeId: document.prototypeId, tasks: [], document, completedDocument: document,
    progress: { steps: [{ id: "review", label: "Review the App", status: "complete" }], sources: [] },
  };
  const provider = inspectedHtmlGenerationProvider({ id: "test", async generate(input) { return completedCheckpointResult(input.resumeCheckpoint)!; } }, undefined);
  const result = await provider.generate({ kind: "web", prototypeId: document.prototypeId, intent: "Replay the completed generation", now: document.createdAt, resumeCheckpoint: checkpoint });
  assert.deepEqual(result.document, document);
  assert.deepEqual(result.progress, checkpoint.progress);
  assert.equal(result.progress?.warnings, undefined);
});
