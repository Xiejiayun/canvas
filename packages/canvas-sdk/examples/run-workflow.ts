import { CanvasClient } from "../src/index.js";

const baseUrl = process.env["CANVAS_BASE_URL"];
const token = process.env["CANVAS_API_TOKEN"];
const projectId = process.env["CANVAS_PROJECT_ID"];
const graphId = process.env["CANVAS_GRAPH_ID"];

if (baseUrl === undefined || token === undefined || projectId === undefined || graphId === undefined) {
  throw new Error("Set CANVAS_BASE_URL, CANVAS_API_TOKEN, CANVAS_PROJECT_ID, and CANVAS_GRAPH_ID.");
}

const canvas = new CanvasClient({ baseUrl, token });
const started = await canvas.startRun(projectId, graphId, {
  idempotencyKey: `example-${crypto.randomUUID()}`,
});
const completed = await canvas.waitForRun(projectId, started.snapshot.run.runId);

console.log(JSON.stringify({ runId: completed.run.runId, status: completed.status }, null, 2));
