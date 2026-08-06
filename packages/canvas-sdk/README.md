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
