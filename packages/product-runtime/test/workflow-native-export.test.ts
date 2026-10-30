import assert from "node:assert/strict";
import test from "node:test";
import { createEmptyDocument } from "@societas/scene-core";
import { initialPosterScene } from "@societas/poster-core";
import type { NativeArtifactDocument, NativeExportJob } from "@societas/editable-artifact-contracts";
import { WorkflowBlockExecutionError, type WorkflowBlockExecutionInput } from "@societas/workflow-graph";
import { executeNativeWorkflowExport, type NativeWorkflowExportPorts } from "../src/workflow-native-export.js";

const now = "2026-10-30T00:00:00.000Z", hash = `sha256:${"a".repeat(64)}`;
function input(format: "poster" | "png" = "poster"): WorkflowBlockExecutionInput {
  const block = { blockId: "export", kind: "export" as const, label: "Export", position: { x: 0, y: 0 }, config: { format } };
  return { runId: "run-1", maxParallelism: 1, attemptNumber: 1, block, inputs: [], signal: new AbortController().signal,
    graph: { graphId: "graph-1", projectId: "project-1", boardId: "board-1", version: 1, blocks: [block], edges: [], createdBy: "owner", updatedBy: "owner", createdAt: now, updatedAt: now } };
}
const poster: NativeArtifactDocument = { schemaVersion: 1, kind: "poster", prototypeId: "artifact", name: "Poster", createdAt: now, updatedAt: now, content: { format: "canvas-poster/1", scene: initialPosterScene(), resources: {} } };
const reference = { artifactId: "artifact", revisionId: "revision" };
const done: NativeExportJob = { schemaVersion: 1, exportId: "export-1", kind: "poster", format: "poster", options: {}, projectId: "project-1", ...reference,
  status: "succeeded", sourceContentHash: hash, resourceManifestHash: hash, optionsHash: hash, createdAt: now, updatedAt: now,
  downloadUrl: "/api/v1/projects/project-1/artifact-exports/export-1/download", result: { filename: "poster.poster", mediaType: "application/json", contentHash: hash, sizeBytes: 123, rendererVersion: "native-archive/1" } };
test("Workflow export keys survive attempts and outputs contain pinned download metadata", async () => {
  const requests: Record<string, unknown>[] = [];
  const ports: NativeWorkflowExportPorts = { create: async (artifact, revision, request) => { assert.equal(artifact, reference.artifactId); assert.equal(revision, reference.revisionId); requests.push(request as Record<string, unknown>); return done; }, get: async () => done, assertExecution: async () => {}, cancelIfWorkflowCancelled: async () => { throw new Error("Not cancelled"); } };
  const execution = input();
  const result = await executeNativeWorkflowExport(execution, reference, poster, ports);
  await executeNativeWorkflowExport({ ...execution, attemptNumber: 2 }, reference, poster, ports);
  await executeNativeWorkflowExport({ ...execution, fanoutItemId: "item-2" }, reference, poster, ports);
  assert.equal(requests[0]!["idempotencyKey"], requests[1]!["idempotencyKey"]); assert.notEqual(requests[0]!["idempotencyKey"], requests[2]!["idempotencyKey"]);
  const value = result[0]!.context.value as Record<string, unknown>; assert.equal(value["downloadUrl"], done.downloadUrl); assert.equal(value["sourceContentHash"], hash); assert.equal(value["base64"], undefined);
});
test("Workflow native errors preserve review codes and cancellation reaches its persisted-job hook", async () => {
  const failed: NativeExportJob = { ...done, status: "failed", failure: { code: "needs_confirmation", message: "Review text before PDF export." } };
  const ports: NativeWorkflowExportPorts = { create: async () => failed, get: async () => failed, assertExecution: async () => {}, cancelIfWorkflowCancelled: async () => {} };
  await assert.rejects(executeNativeWorkflowExport(input(), reference, poster, ports), error => error instanceof WorkflowBlockExecutionError && error.code === "needs_confirmation" && !error.retryable);
  const controller = new AbortController(); let cancelled = "";
  await assert.rejects(executeNativeWorkflowExport({ ...input(), signal: controller.signal }, reference, poster, { ...ports,
    create: async () => { controller.abort(); return { ...done, status: "running" }; }, cancelIfWorkflowCancelled: async id => { cancelled = id; },
  }));
  assert.equal(cancelled, done.exportId);
});
test("Workflow Scene default export options come from the pinned document", async () => {
  const source: NativeArtifactDocument = { schemaVersion: 1, kind: "scene", prototypeId: "artifact", name: "Scene", createdAt: now, updatedAt: now, content: createEmptyDocument() };
  source.content.scene.views["a-front"] = { ...source.content.scene.views["default"]!, name: "Another saved view" };
  let request: Record<string, unknown> | undefined;
  await executeNativeWorkflowExport(input("png"), reference, source, { create: async (_artifact, _revision, body) => { request = body as Record<string, unknown>; return done; }, get: async () => done, assertExecution: async () => {}, cancelIfWorkflowCancelled: async () => {} });
  assert.deepEqual(request!["options"], { viewId: "default", width: 1200, height: 900 });
});
