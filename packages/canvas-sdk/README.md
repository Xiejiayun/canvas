# `@societas/canvas-sdk`

TypeScript client for the authenticated Societas Canvas `/api/v1` surface. It
supports Node.js 18+ and modern browsers with native `fetch`.

```ts
import { CanvasClient } from "@societas/canvas-sdk";

const canvas = new CanvasClient({
  baseUrl: process.env.CANVAS_BASE_URL!,
  token: process.env.CANVAS_API_TOKEN!,
});

const { snapshot } = await canvas.startRun("project-1", "graph-1", {
  idempotencyKey: crypto.randomUUID(),
});
const completed = await canvas.waitForRun("project-1", snapshot.run.runId);
```

The client keeps credentials in memory only, refuses redirects, verifies
`x-canvas-api-version: 1`, bounds JSON/download sizes, and maps server failures
to `CanvasApiError` without including credentials in error text.

Available groups cover Project Webhooks and delivery history, Workflow Graphs,
scheduled or immediate Runs, schedule pause/resume and trigger history, Agent
Tasks, candidate preview and atomic apply, Artifact revision history, and binary
or inline exports. See
[`examples/run-workflow.ts`](./examples/run-workflow.ts) for a complete Run.

Use `listCanvases(projectId)` or `createCanvas(projectId, { canvasId, title,
intent })` to find or create a canvas. Supply a fresh UUID and reuse the same
input on retry. Pass `canvasId` as `boardId` to `getCanvas(projectId, boardId)`
for the board snapshot, then `organizeCanvas(projectId, boardId, change)` for
frames, moves and bookmarks. Include the current `expectedBoardRevision`,
`clientTimestamp` and `idempotencyKey` in the change. Refresh after a conflict.
`deleteCanvas(projectId, canvasId)` deletes the canvas, not a placement; ask
for confirmation first. Product checks current project access and token scope
on every request. These methods require the matching Product `/api/v1` routes.

Resource workbench methods (`listResources`, `listResourceRevisions`,
`getResourceRevision`, `mutateArtifact`, `uploadArtifactResource`,
`readArtifactResource`, `listBoardHistory`, `mutateBoardHistory`) use the native
artifact protocol and declare its document capabilities. Legacy methods retain
their original capability behavior. `CanvasArtifactMutation` distinguishes a
placement from its resource and immutable revision; save requires both placement
and head CAS, plus an exact resource manifest. Retry the same mutation body with
the same `mutationId`; a changed request needs a new id. Historical edits must
fork. A resource hash alone is insufficient to download bytes: supply a revision,
private upload, or private draft context. Library reads preserve unsupported
future documents without making them writable.

Fixed-revision native exports use `createNativeExport(projectId, artifactId,
revisionId, request)`, then `getNativeExport` until the durable job succeeds or
fails. Keep the same `idempotencyKey` and request after a lost response. Use
`cancelNativeExport` or `retryNativeExport` for the original job, and
`downloadNativeExport` after success. Downloads reconstruct the authenticated
project/job path and are limited to 16 MiB. Job receipts include the source,
manifest and normalized-option hashes plus renderer/output identity.

```ts
const job = await canvas.createNativeExport("project-1", "scene-1", "revision-3", {
  schemaVersion: 1, idempotencyKey: crypto.randomUUID(), format: "glb", options: {},
});
const current = await canvas.getNativeExport("project-1", job.exportId);
if (current.status === "succeeded") {
  const file = await canvas.downloadNativeExport("project-1", current.exportId);
  // Save file.bytes using file.filename and file.mediaType.
}
```

Poster supports PNG/JPEG (saved `pageId`, scale 1 or 2), SVG, PDF (ordered
`pageIds`, screen settings), and `.poster`. Scene supports PNG (saved `viewId`,
64–2048 pixel dimensions), GLB, certified solid STL, and `.scene.zip`. The legacy export methods retain
their existing format set. Creating jobs requires write scope; reading and
downloading requires current project membership.
