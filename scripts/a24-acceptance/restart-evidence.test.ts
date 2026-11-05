import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { createRestartBaseline, readRestartBaseline, restartContext, workspaceContainsRevision, writeRestartBaseline } from "./restart-evidence.ts";

const settings = {
  A26_BASE_URL: "http://127.0.0.1:3300",
  A26_PROJECT_ID: "test-project",
  A26_ARTIFACT_ID: "artifact:test",
  A26_REVISION_ID: "revision:test:1",
  A26_RESTART_RUN_ID: "test-run",
};

const workspace = {
  projectId: settings.A26_PROJECT_ID,
  board: { elements: { selected: { artifactId: settings.A26_ARTIFACT_ID, artifactRevisionId: settings.A26_REVISION_ID } } },
};

test("workspace evidence requires the exact project and board revision, not an incidental ID string", () => {
  const context = restartContext(settings);
  assert.equal(workspaceContainsRevision(workspace, context), true);
  assert.equal(workspaceContainsRevision({ projectId: "another-project", board: workspace.board }, context), false);
  assert.equal(workspaceContainsRevision(workspace, { ...context, revisionId: "other-revision" }), false);
  assert.equal(workspaceContainsRevision({ projectId: settings.A26_PROJECT_ID, board: { elements: {} }, note: settings.A26_ARTIFACT_ID }, context), false);
});

test("restart evidence requires explicit identities and a safe run directory", () => {
  for (const name of Object.keys(settings)) {
    assert.throws(() => restartContext({ ...settings, [name]: undefined }), new RegExp(name));
  }
  for (const runId of ["../escape", "..", "C:\\outside", "nested/run", "CON", "lpt1", " padded "]) {
    assert.throws(() => restartContext({ ...settings, A26_RESTART_RUN_ID: runId }), /A26_RESTART_RUN_ID/);
  }
  for (const target of ["file:///private", "https://user:secret@example.com", "https://example.com/path", "https://example.com/?token=x"]) {
    assert.throws(() => restartContext({ ...settings, A26_BASE_URL: target }), /A26_BASE_URL/);
  }
  const context = restartContext(settings);
  assert.equal(context.config.projectId, settings.A26_PROJECT_ID);
  assert.equal(context.artifactId, settings.A26_ARTIFACT_ID);
  assert.equal(context.revisionId, settings.A26_REVISION_ID);
  assert.ok(context.baselinePath.endsWith(join("output", "a26-acceptance", "test-run", "restart-baseline.json")));
});

test("a baseline cannot be overwritten or used for another run, target or identity", async t => {
  const directory = await mkdtemp(join(tmpdir(), "canvas-restart-baseline-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const context = { ...restartContext(settings), directory, baselinePath: join(directory, "restart-baseline.json") };
  const baseline = createRestartBaseline(context, { privateWorkspaceContent: "must not be copied" }, { kind: "diagram", title: "private source" });
  await writeRestartBaseline(context, baseline);
  assert.deepEqual(await readRestartBaseline(context), baseline);
  assert.doesNotMatch(await readFile(context.baselinePath, "utf8"), /must not be copied|private source/);
  await assert.rejects(writeRestartBaseline(context, { ...baseline, frozenAt: new Date().toISOString() }), { code: "EEXIST" });
  assert.deepEqual(await readRestartBaseline(context), baseline);
  for (const change of [
    { runId: "another-run" },
    { artifactId: "another-artifact" },
    { revisionId: "another-revision" },
    { config: { ...context.config, baseUrl: "http://127.0.0.1:3301" } },
    { config: { ...context.config, projectId: "another-project" } },
  ]) await assert.rejects(readRestartBaseline({ ...context, ...change }), /does not match/);
  await writeFile(context.baselinePath, JSON.stringify({ ...baseline, schema: "a24-acceptance/restart-baseline@1" }));
  await assert.rejects(readRestartBaseline(context), /does not match/);
});

test("restart commands capture and compare a real HTTP fixture and reject changed state", { timeout: 30_000 }, async t => {
  let title = "before restart";
  let status = "draft";
  const server = createServer((request, response) => {
    response.setHeader("content-type", "application/json");
    if (request.url === "/health") response.end(JSON.stringify({ ok: true }));
    else if (request.url === "/api/projects/test-project/workspace") response.end(JSON.stringify(workspace));
    else if (request.url === "/api/projects/test-project/artifacts/artifact%3Atest/revisions/revision%3Atest%3A1") {
      response.end(JSON.stringify({ revision: { status, document: { kind: "diagram", title } } }));
    } else {
      response.statusCode = 404;
      response.end("{}");
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const env = { ...process.env, ...settings, A26_BASE_URL: `http://127.0.0.1:${address.port}`, A26_RESTART_RUN_ID: `test-${randomUUID()}` };
  const context = restartContext(env);
  t.after(() => rm(context.directory, { recursive: true, force: true }));
  const execute = promisify(execFile);
  // Use the workspace TypeScript runtime; Node 26 removed the transform-types flag.
  const run = (script: string) => execute(process.execPath, ["--import", import.meta.resolve("tsx"), fileURLToPath(new URL(script, import.meta.url))], { env, windowsHide: true });
  await assert.rejects(run("./freeze-restart-baseline.ts"), /selected kept diagram/);
  status = "kept";
  await run("./freeze-restart-baseline.ts");
  await assert.rejects(run("./freeze-restart-baseline.ts"), /EEXIST/);
  assert.match((await run("./run-restart-after.ts")).stdout, /6\/6 passed/);
  title = "unexpected change";
  await assert.rejects(run("./run-restart-after.ts"), error => {
    assert.ok(error instanceof Error && "stdout" in error);
    assert.match(String(error.stdout), /FAIL revision-document-hash-matches-baseline/);
    return true;
  });
});
