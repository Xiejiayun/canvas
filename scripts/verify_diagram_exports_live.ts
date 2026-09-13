import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { DiagramPrototypeDocument } from "../packages/prototype-artifacts/src/index.js";
import { diagramToPng, diagramToSvg } from "../packages/product-runtime/src/diagram-export.js";
import { createCopilotLiveRenderer } from "./copilot-live-workspace.js";

const output = resolve(process.env.CANVAS_DIAGRAM_TEST_OUTPUT ?? "output/playwright/diagram-exports");
const document: DiagramPrototypeDocument = {
  schemaVersion: 1, kind: "diagram", prototypeId: "diagram-export-live", name: "图表导出验证", diagramType: "architecture",
  nodeOrder: ["browser", "api", "database"], nodes: {
    browser: { id: "browser", type: "client", label: "浏览器", x: -40, y: 80, width: 200, height: 100 },
    api: { id: "api", type: "decision", label: "允许访问？\nAccess granted?", x: 320, y: 80, width: 220, height: 140 },
    database: { id: "database", type: "database", label: "数据库\nSaved revision", x: 1100, y: 720, width: 230, height: 110 },
  },
  edgeOrder: ["request", "query"], edges: {
    request: { id: "request", sourceNodeId: "browser", targetNodeId: "api", kind: "flow", label: "HTTPS 请求" },
    query: { id: "query", sourceNodeId: "api", targetNodeId: "database", kind: "dependency", label: "SQL 查询" },
  }, createdAt: "2026-09-13T00:00:00.000Z", updatedAt: "2026-09-13T00:00:00.000Z",
};

async function main() {
const live = await createCopilotLiveRenderer();
try {
  await mkdir(output, { recursive: true });
  const original = await diagramToPng(document, live.renderer);
  const changed = structuredClone(document);
  changed.nodes.browser!.label = "数据库";
  const changedPng = await diagramToPng(changed, live.renderer);
  assert.notDeepEqual(changedPng, original, "Chinese labels must produce distinct glyphs rather than missing-font boxes.");
  changed.nodes.browser!.label = "浏览器";
  changed.edges.request!.kind = "association";
  assert.notDeepEqual(await diagramToPng(changed, live.renderer), original, "Directed arrows must survive rasterization.");
  assert.ok(original.readUInt32BE(16) > 1330, "The negative-origin and rightmost nodes must fit.");
  assert.ok(original.readUInt32BE(20) > 830, "The lowest node must fit.");
  await writeFile(resolve(output, "diagram.svg"), diagramToSvg(document), "utf8");
  await writeFile(resolve(output, "diagram.png"), original);
  await writeFile(resolve(output, "result.json"), JSON.stringify({ status: "passed", renderer: "native librsvg in isolated Browser Runner over authenticated HTTP", width: original.readUInt32BE(16), height: original.readUInt32BE(20), chineseGlyphsDistinct: true, directedArrows: true, boundsPreserved: true }, null, 2));
  if (process.env.CANVAS_DIAGRAM_TEST_SAVED_RESULT !== undefined) {
    const saved = JSON.parse(await readFile(resolve(process.env.CANVAS_DIAGRAM_TEST_SAVED_RESULT), "utf8")) as { lifecycle: { persisted: { revisions: Array<{ revisionId: string; revisionNumber: number; document: DiagramPrototypeDocument }> } } };
    const revision = saved.lifecycle.persisted.revisions.find((candidate) => candidate.revisionNumber === 2)!;
    assert.equal(revision.document.kind, "diagram");
    await writeFile(resolve(output, "saved-revision.svg"), diagramToSvg(revision.document), "utf8");
    await writeFile(resolve(output, "saved-revision.png"), await diagramToPng(revision.document, live.renderer));
    await writeFile(resolve(output, "saved-revision.json"), JSON.stringify({ source: "saved immutable revision from the real Copilot browser run", sourceRevisionId: revision.revisionId, document: revision.document }, null, 2));
  }
  console.log(`Diagram SVG and PNG accepted at ${output}`);
} finally {
  await live.close();
}
}

void main().catch((error: unknown) => { console.error(error); process.exitCode = 1; });
