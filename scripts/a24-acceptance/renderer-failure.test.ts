import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { closeRendererResources, finalizeRendererCapture, writeRendererFailure } from "./renderer-failure.ts";

test("failed diagnostic capture retains its raw probe and already captured artifacts without a success verdict", async () => {
  const directory = await mkdtemp(join(tmpdir(), "canvas-performance-failure-"));
  try {
    const partial = JSON.stringify({ samples: [{ marker: "A:select:01", responseMs: [35] }] });
    await writeFile(join(directory, "partial-samples-A.json"), partial);
    const probe = { feedbackChanged: true, feedbackVerified: false, initialFeedback: false, finalFeedback: true, frameTimestampsMs: [101] };
    const error = Object.assign(new Error("No verified feedback"), { probe });
    await finalizeRendererCapture(error, async () => { throw new Error("Trace stream closed"); });
    await writeRendererFailure(directory, { runId: "test-run", phase: "canvas-perf:A-trace:select:01", gitSha: "test-sha" }, error);
    const record = JSON.parse(await readFile(join(directory, "failure.json"), "utf8"));
    assert.equal(record.verdict, "failed");
    assert.equal(record.complete, false);
    assert.equal(record.phase, "canvas-perf:A-trace:select:01");
    assert.deepEqual(record.error.probe, probe);
    assert.equal(record.error.message, "No verified feedback");
    assert.equal(record.error.traceFinalizationError, "Trace stream closed");
    assert.deepEqual(record.artifacts, [{ path: "partial-samples-A.json", bytes: Buffer.byteLength(partial) }]);
    assert.equal(await readFile(join(directory, "partial-samples-A.json"), "utf8"), partial);
    await assert.rejects(readFile(join(directory, "evidence.json")), { code: "ENOENT" });
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("a trace-finalization failure fails an otherwise successful capture", async () => {
  await assert.rejects(finalizeRendererCapture(undefined, async () => { throw new Error("Trace stream closed"); }), /Trace stream closed/);
});

test("browser shutdown failure still releases the preview listener and fails the run", async t => {
  const server = createServer();
  t.after(() => { if (server.listening) server.close(); });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const preview = {
    close: () => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())),
  };
  const browser = { async close() { throw new Error("Chromium did not exit"); } };
  await assert.rejects(closeRendererResources(browser, preview), /Chromium did not exit/);
  assert.equal(server.listening, false);
});

test("capture errors keep their diagnostics if both shutdown steps fail", async () => {
  const directory = await mkdtemp(join(tmpdir(), "canvas-performance-cleanup-"));
  try {
    const error = Object.assign(new Error("Missing feedback"), { probe: { changed: false } });
    await closeRendererResources(
      { async close() { throw new Error("Browser failed"); } },
      { async close() { throw new Error("Server failed"); } },
      error,
    );
    await writeRendererFailure(directory, { runId: "test-run", phase: "pan" }, error);
    const record = JSON.parse(await readFile(join(directory, "failure.json"), "utf8"));
    assert.equal(record.error.message, "Missing feedback");
    assert.deepEqual(record.error.probe, error.probe);
    assert.deepEqual(record.error.cleanupErrors, { browser: "Browser failed", preview: "Server failed" });
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("preview shutdown failures surface even without a browser", async () => {
  const preview = { async close() { throw new Error("Server failed"); } };
  await assert.rejects(closeRendererResources(undefined, preview), /Server failed/);
});

test("startup failures create uploadable diagnostics even before a browser or output directory exists", async () => {
  const directory = await mkdtemp(join(tmpdir(), "canvas-performance-failure-"));
  try {
    const output = join(directory, "new-run");
    await writeRendererFailure(output, { runId: "new-run", phase: "build" }, new Error("Renderer build failed"));
    const record = JSON.parse(await readFile(join(output, "failure.json"), "utf8"));
    assert.equal(record.error.message, "Renderer build failed");
    assert.equal(record.verdict, "failed");
    assert.deepEqual(record.artifacts, []);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
