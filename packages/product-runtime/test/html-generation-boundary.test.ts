import assert from "node:assert/strict";
import test from "node:test";
import { generateDemoPrototype } from "@societas/prototype-artifacts";
import { GenerationFailure } from "../src/generation-failure.js";
import { inspectedHtmlGenerationProvider } from "../src/html-generation-boundary.js";
import { htmlInspectorFixture } from "./fixtures/html-inspector.js";
import type { PrototypeGenerationInput } from "../src/prototype-generation-provider.js";

test("publishing hosts require an inspector for native HTML while allowing diagrams and legacy UI edits", async () => {
  const calls: PrototypeGenerationInput[] = [];
  const provider = { id: "test", async generate(input: PrototypeGenerationInput) { calls.push(input); return { document: generateDemoPrototype(input), providerId: "test" }; } };
  const guarded = inspectedHtmlGenerationProvider(provider, undefined);
  const input = { kind: "web" as const, prototypeId: "app", intent: "Create pages", now: "2026-09-14" };
  for (const purpose of [undefined, "design", "prototype"] as const) await assert.rejects(guarded.generate({ ...input, ...(purpose === undefined ? {} : { purpose }) }), error => error instanceof GenerationFailure && error.code === "generation_visual_review_unavailable");
  const html = { schemaVersion: 1 as const, kind: "html" as const, prototypeId: "app", name: "Legacy App", preset: "web" as const, entrypoint: "index.html", files: [{ path: "index.html", content: "<h1>Legacy</h1>" }], defaultViewport: { width: 1280, height: 800 }, createdAt: input.now, updatedAt: input.now };
  await assert.rejects(guarded.generate({ ...input, artifactEdit: { document: html, scope: "prototype", semanticObjectIds: [] } }), error => error instanceof GenerationFailure && error.code === "generation_visual_review_unavailable");
  assert.equal(calls.length, 0);
  await guarded.generate({ ...input, kind: "diagram" });
  const ui = generateDemoPrototype(input);
  await guarded.generate({ ...input, artifactEdit: { document: ui, scope: "prototype", semanticObjectIds: [] } });
  await inspectedHtmlGenerationProvider(provider, htmlInspectorFixture()).generate({ ...input, purpose: "design" });
  assert.equal(calls.length, 3);
});
