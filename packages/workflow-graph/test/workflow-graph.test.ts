import assert from "node:assert/strict";
import { test } from "node:test";

import {
  assertWorkflowGraphRunnable,
  WORKFLOW_EXPORT_FORMATS,
  topologicalWorkflowBlockIds,
  validateWorkflowGraphDocument,
  WorkflowGraphValidationError,
  type WorkflowBlock,
  type WorkflowEdge,
  type WorkflowGraphDocument,
} from "../src/index.js";

const NOW = "2026-07-31T10:00:00.000Z";

test("native Workflow exports validate fixed document options without extending legacy format options", () => {
  const exportBlock = block("export", "export", 200);
  for (const config of [
    { format: "glb" }, { format: "stl" }, { format: "stl", nativeOptions: {} }, { format: "scene", nativeOptions: {} }, { format: "poster", nativeOptions: {} },
    { format: "png", nativeOptions: { viewId: "saved-view", width: 1600, height: 1200 } },
    { format: "pdf", nativeOptions: { pageIds: ["p2", "p1"], quality: 0.9 } },
  ]) assert.doesNotThrow(() => validateWorkflowGraphDocument(graph({ blocks: [{ ...exportBlock, config } as WorkflowBlock], edges: [] })));
  for (const config of [
    { format: "html", nativeOptions: {} }, { format: "glb", nativeOptions: { url: "https://example.com" } },
    { format: "png", nativeOptions: { viewId: "saved-view", width: 9000, height: 1200 } },
    { format: "png", nativeOptions: { width: 800, height: 600 } },
    { format: "pdf", nativeOptions: { pageIds: ["p1", "p1"] } },
  ]) assert.throws(() => validateWorkflowGraphDocument(graph({ blocks: [{ ...exportBlock, config } as WorkflowBlock], edges: [] })));
  for (const nativeOptions of [{ pageId: "page" }, { viewId: "default" }, { unit: "m" }, { upAxis: "Y" }, { url: "https://example.com/mesh.stl" }]) {
    assert.throws(() => validateWorkflowGraphDocument(graph({ blocks: [{ ...exportBlock, config: { format: "stl", nativeOptions } } as WorkflowBlock], edges: [] })),
      (error: unknown) => error instanceof WorkflowGraphValidationError && error.path === "$.blocks[0].config.nativeOptions",
      "STL keeps fixed units/axes and cannot accept view, page or remote-resource options");
  }
});

test("native editing pins a target, bounds its selection, and keeps incomplete drafts unexecutable", () => {
  const edit = block("native", "native-edit", 0);
  assert.equal(edit.kind, "native-edit");
  if (edit.kind !== "native-edit") throw new Error("Expected native edit");
  const value = graph({ blocks: [block("input", "input", 0), edit, block("review", "review", 200)], edges: [
    edge("context", "input", "value", "native", "context"), edge("result", "native", "artifact", "review", "artifact"),
  ] });
  assert.doesNotThrow(() => assertWorkflowGraphRunnable(value));
  for (const patch of [
    { artifactId: "" }, { revisionId: "" }, { boardId: "\n" }, { scope: "selection", objectIds: [] },
    { scope: "selection", objectIds: ["node", "node"] }, { scope: "page", pageId: "" },
    { scope: "document", objectIds: ["node"] }, { resourceUrl: "https://example.com/font" },
  ]) {
    assert.throws(() => validateWorkflowGraphDocument({ ...value, blocks: [{ ...edit, config: { ...edit.config, ...patch } }], edges: [] }));
  }
  const draft = graph({ blocks: [{ ...edit, config: { ...edit.config, boardId: "", placementId: "", artifactId: "", revisionId: "" } }], edges: [] });
  assert.doesNotThrow(() => validateWorkflowGraphDocument(draft));
  assert.throws(() => assertWorkflowGraphRunnable(draft), /saved native target/);
  assert.doesNotThrow(() => assertWorkflowGraphRunnable(graph({ blocks: [{ ...edit, config: { ...edit.config, scope: "selection", objectIds: ["node"] } }], edges: [] })));
});

function block(blockId: string, kind: WorkflowBlock["kind"], x: number): WorkflowBlock {
  const base = { blockId, kind, label: blockId, position: { x, y: 80 } };
  if (kind === "input") return { ...base, kind, config: { text: "Build an operations dashboard" } };
  if (kind === "source") return { ...base, kind, config: { sourceRefs: ["source-1"] } };
  if (kind === "list") return { ...base, kind, config: { prompt: "List priorities", items: [], maxItems: 10 } };
  if (kind === "table") return {
    ...base,
    kind,
    config: { prompt: "Compare priorities", columns: ["Priority", "Owner"], rows: [], maxRows: 20, webSearch: false },
  };
  if (kind === "prompt") return { ...base, kind, config: { template: "Use the supplied context" } };
  if (kind === "research") return { ...base, kind, config: { instructions: "Find supporting evidence" } };
  if (kind === "deep-research") return {
    ...base,
    kind,
    config: {
      instructions: "Plan, investigate, and synthesize",
      webSearch: true,
      documentSearch: true,
      allowedDomains: ["example.com"],
      blockedDomains: [],
      categories: ["market research"],
      startDate: "2026-01-01",
      endDate: "2026-07-31",
      documentSourceIds: [],
      maxSteps: 3,
      plannerModelId: "",
      writerModelId: "",
    },
  };
  if (kind === "browser") return {
    ...base,
    kind,
    config: {
      instructions: "Inspect the product documentation",
      startUrl: "https://docs.example.com/guide",
      allowedDomains: ["example.com"],
      allowedActions: ["screenshot", "click", "scroll", "wait"],
      readOnly: true,
      maxSteps: 12,
      timeoutSeconds: 120,
      maxScreenshotBytes: 1_000_000,
      maxTotalBytes: 8_000_000,
      modelId: "",
    },
  };
  if (kind === "image") return {
    ...base,
    kind,
    config: {
      mode: "generate",
      prompt: "Create a product image",
      sourceRevisionId: "",
      maskRevisionId: "",
      size: "1024x1024",
      quality: "medium",
      format: "png",
      crop: { enabled: false, x: 0, y: 0, width: 0, height: 0 },
      adjustments: { brightness: 0, contrast: 0, saturation: 0, blur: 0 },
      expand: { enabled: false, top: 0, right: 0, bottom: 0, left: 0, fillMode: "transparent", prompt: "" },
    },
  };
  if (kind === "prototype") return { ...base, kind, config: { intent: "Create a UI" } };
  if (kind === "diagram") return { ...base, kind, config: { intent: "Create a diagram" } };
  if (kind === "native-edit") return { ...base, kind, config: { intent: "Edit title", boardId: "board-1", placementId: "p1", artifactId: "poster-1", revisionId: "rev-1", scope: "document", pageId: "", objectIds: [] } };
  if (kind === "review") return { ...base, kind, config: { rubric: "Check clarity" } };
  return { ...base, kind, config: { format: "png" } };
}

function edge(
  edgeId: string,
  sourceBlockId: string,
  sourcePortId: string,
  targetBlockId: string,
  targetPortId: string,
): WorkflowEdge {
  return { edgeId, sourceBlockId, sourcePortId, targetBlockId, targetPortId };
}

function graph(overrides: Partial<WorkflowGraphDocument> = {}): WorkflowGraphDocument {
  return {
    graphId: "workflow-1",
    projectId: "project-1",
    boardId: "board-1",
    version: 1,
    blocks: [
      block("input", "input", 0),
      block("research", "research", 240),
      block("prototype", "prototype", 480),
      block("review", "review", 720),
      block("export", "export", 960),
    ],
    edges: [
      edge("e1", "input", "value", "research", "query"),
      edge("e2", "research", "research", "prototype", "instructions"),
      edge("e3", "prototype", "artifact", "review", "artifact"),
      edge("e4", "prototype", "artifact", "export", "artifact"),
      edge("e5", "review", "review", "export", "review"),
    ],
    createdBy: "human-1",
    updatedBy: "human-1",
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

test("validates the initial block vocabulary and returns a deterministic topological order", () => {
  const value = graph();
  assert.doesNotThrow(() => validateWorkflowGraphDocument(value));
  assert.deepEqual(
    topologicalWorkflowBlockIds(value),
    ["input", "research", "prototype", "review", "export"],
  );
  const allKinds: WorkflowBlock["kind"][] = [
    "input", "source", "list", "table", "prompt", "research", "deep-research", "browser", "image", "prototype", "diagram", "review", "export",
  ];
  assert.doesNotThrow(() => validateWorkflowGraphDocument(graph({
    blocks: allKinds.map((kind, index) => block(kind, kind, index * 160)),
    edges: [],
  })));
});

test("List connects typed item fan-out to downstream blocks and closes its bounds", () => {
  const listGraph = graph({
    blocks: [block("list", "list", 0), block("prompt", "prompt", 240)],
    edges: [edge("list-prompt", "list", "items", "prompt", "context")],
  });
  assert.doesNotThrow(() => validateWorkflowGraphDocument(listGraph));
  const list = listGraph.blocks[0];
  assert.ok(list?.kind === "list");
  assert.throws(
    () => validateWorkflowGraphDocument({
      ...listGraph,
      blocks: [{ ...list, config: { ...list.config, maxItems: 51 } }, listGraph.blocks[1]!],
    }),
    (error: unknown) => error instanceof WorkflowGraphValidationError && error.path.endsWith(".maxItems"),
  );
});

test("Table closes structured columns, rows, and web enrichment intent", () => {
  const tableGraph = graph({
    blocks: [block("list", "list", 0), block("table", "table", 240), block("prompt", "prompt", 480)],
    edges: [
      edge("list-table", "list", "items", "table", "context"),
      edge("table-prompt", "table", "table", "prompt", "context"),
    ],
  });
  assert.doesNotThrow(() => validateWorkflowGraphDocument(tableGraph));
  const table = tableGraph.blocks[1];
  assert.ok(table?.kind === "table");
  assert.throws(
    () => validateWorkflowGraphDocument({
      ...tableGraph,
      blocks: [
        tableGraph.blocks[0]!,
        { ...table, config: { ...table.config, rows: [["missing owner"]] } },
        tableGraph.blocks[2]!,
      ],
    }),
    (error: unknown) => error instanceof WorkflowGraphValidationError && error.path.endsWith(".rows[0]"),
  );
});

test("Deep Research closes models, search scopes, documents, and bounded loop depth", () => {
  const deepGraph = graph({
    blocks: [block("topic", "input", 0), block("sources", "source", 0), block("deep", "deep-research", 240)],
    edges: [
      edge("topic-deep", "topic", "value", "deep", "topic"),
      edge("sources-deep", "sources", "sources", "deep", "sources"),
    ],
  });
  assert.doesNotThrow(() => validateWorkflowGraphDocument(deepGraph));
  const deep = deepGraph.blocks[2];
  assert.ok(deep?.kind === "deep-research");
  assert.throws(
    () => validateWorkflowGraphDocument({
      ...deepGraph,
      blocks: [deepGraph.blocks[0]!, deepGraph.blocks[1]!, {
        ...deep,
        config: { ...deep.config, blockedDomains: ["example.com"] },
      }],
    }),
    (error: unknown) => error instanceof WorkflowGraphValidationError && /both allowed and blocked/u.test(error.message),
  );
  assert.throws(
    () => validateWorkflowGraphDocument({
      ...deepGraph,
      blocks: [deepGraph.blocks[0]!, deepGraph.blocks[1]!, {
        ...deep,
        config: { ...deep.config, maxSteps: 7 },
      }],
    }),
    (error: unknown) => error instanceof WorkflowGraphValidationError && error.path.endsWith(".maxSteps"),
  );
  assert.throws(
    () => validateWorkflowGraphDocument({
      ...deepGraph,
      blocks: [deepGraph.blocks[0]!, deepGraph.blocks[1]!, {
        ...deep,
        config: { ...deep.config, startDate: "2026-02-30" },
      }],
    }),
    (error: unknown) => error instanceof WorkflowGraphValidationError && error.path.endsWith(".startDate"),
  );
});

test("Export closes editable PPTX, DOCX, and XLSX alongside rendered PDF, self-contained HTML, React ZIP, and native formats", () => {
  assert.deepEqual(WORKFLOW_EXPORT_FORMATS, ["json", "svg", "png", "html", "zip", "pdf", "pptx", "docx", "xlsx", "jpeg", "poster", "glb", "stl", "scene"]);
  const exportBlock = block("export", "export", 0);
  assert.ok(exportBlock.kind === "export");
  for (const format of WORKFLOW_EXPORT_FORMATS) {
    assert.doesNotThrow(() => validateWorkflowGraphDocument(graph({
      blocks: [{ ...exportBlock, config: { format } }],
      edges: [],
    })));
  }
  assert.throws(() => validateWorkflowGraphDocument(graph({
    blocks: [{ ...exportBlock, config: { format: "xls" } } as unknown as WorkflowBlock],
    edges: [],
  })), (error: unknown) => error instanceof WorkflowGraphValidationError && error.path.endsWith(".format"));
});

test("Browser requires an allowed HTTPS origin and bounded controlled actions", () => {
  const browserGraph = graph({
    blocks: [block("task", "input", 0), block("browser", "browser", 240), block("prompt", "prompt", 480)],
    edges: [
      edge("task-browser", "task", "value", "browser", "task"),
      edge("browser-prompt", "browser", "browser", "prompt", "context"),
    ],
  });
  assert.doesNotThrow(() => validateWorkflowGraphDocument(browserGraph));
  const browser = browserGraph.blocks[1];
  assert.ok(browser?.kind === "browser");
  assert.throws(
    () => validateWorkflowGraphDocument({
      ...browserGraph,
      blocks: [browserGraph.blocks[0]!, { ...browser, config: { ...browser.config, startUrl: "https://evil.test/" } }, browserGraph.blocks[2]!],
    }),
    (error: unknown) => error instanceof WorkflowGraphValidationError && error.path.endsWith(".startUrl"),
  );
  assert.throws(
    () => validateWorkflowGraphDocument({
      ...browserGraph,
      blocks: [browserGraph.blocks[0]!, { ...browser, config: { ...browser.config, allowedActions: ["click"] } }, browserGraph.blocks[2]!],
    }),
    (error: unknown) => error instanceof WorkflowGraphValidationError && error.path.endsWith(".allowedActions"),
  );
  assert.throws(
    () => validateWorkflowGraphDocument({
      ...browserGraph,
      blocks: [browserGraph.blocks[0]!, { ...browser, config: { ...browser.config, maxTotalBytes: 50_000 } }, browserGraph.blocks[2]!],
    }),
    (error: unknown) => error instanceof WorkflowGraphValidationError && error.path.endsWith(".maxTotalBytes"),
  );
});

test("Image closes generation, edit, crop, adjustment, expansion, and typed artifact flow", () => {
  const imageGraph = graph({
    blocks: [block("prompt", "input", 0), block("image", "image", 240), block("edit", "image", 480), block("review", "review", 720), block("export", "export", 960)],
    edges: [
      edge("prompt-image", "prompt", "value", "image", "instructions"),
      edge("image-edit", "image", "image", "edit", "image"),
      edge("edit-review", "edit", "image", "review", "artifact"),
      edge("edit-export", "edit", "image", "export", "artifact"),
      edge("review-export", "review", "review", "export", "review"),
    ],
  });
  const edit = imageGraph.blocks[2];
  assert.ok(edit?.kind === "image");
  imageGraph.blocks[2] = { ...edit, config: { ...edit.config, mode: "edit", prompt: "", sourceRevisionId: "" } };
  assert.doesNotThrow(() => validateWorkflowGraphDocument(imageGraph));
  assert.doesNotThrow(() => assertWorkflowGraphRunnable(imageGraph));
  const generated = imageGraph.blocks[1];
  assert.ok(generated?.kind === "image");
  assert.throws(
    () => validateWorkflowGraphDocument({ ...imageGraph, blocks: [imageGraph.blocks[0]!, { ...generated, config: { ...generated.config, sourceRevisionId: "revision-1" } }, ...imageGraph.blocks.slice(2)] }),
    (error: unknown) => error instanceof WorkflowGraphValidationError && /generate mode/u.test(error.message),
  );
  assert.throws(
    () => validateWorkflowGraphDocument({ ...imageGraph, blocks: [imageGraph.blocks[0]!, { ...generated, config: { ...generated.config, crop: { enabled: true, x: 0, y: 0, width: 0, height: 100 } } }, ...imageGraph.blocks.slice(2)] }),
    (error: unknown) => error instanceof WorkflowGraphValidationError && error.path.endsWith(".crop"),
  );
  assert.throws(
    () => validateWorkflowGraphDocument({ ...imageGraph, blocks: [imageGraph.blocks[0]!, { ...generated, config: { ...generated.config, expand: { enabled: true, top: 0, right: 128, bottom: 0, left: 0, fillMode: "generate", prompt: "" } } }, ...imageGraph.blocks.slice(2)] }),
    (error: unknown) => error instanceof WorkflowGraphValidationError && error.path.endsWith(".expand.prompt"),
  );
});

test("allows an empty editable graph but keeps block configs closed", () => {
  assert.doesNotThrow(() => validateWorkflowGraphDocument(graph({ blocks: [], edges: [] })));
  const invalid = graph();
  invalid.blocks[0] = {
    ...invalid.blocks[0]!,
    config: { text: "hello", secret: "not allowed" },
  } as unknown as WorkflowBlock;
  assert.throws(
    () => validateWorkflowGraphDocument(invalid),
    (error: unknown) => error instanceof WorkflowGraphValidationError
      && error.code === "unexpected_field"
      && error.path === "$.blocks[0].config.secret",
  );
});

test("rejects unknown blocks, ports, incompatible contexts, and duplicate single-input edges", () => {
  const unknownBlock = graph({
    edges: [edge("bad", "missing", "value", "research", "query")],
  });
  assert.throws(() => validateWorkflowGraphDocument(unknownBlock), /unknown block/u);

  const unknownPort = graph({
    edges: [edge("bad", "input", "missing", "research", "query")],
  });
  assert.throws(() => validateWorkflowGraphDocument(unknownPort), /not an output port/u);

  const incompatible = graph({
    edges: [edge("bad", "input", "value", "review", "artifact")],
  });
  assert.throws(
    () => validateWorkflowGraphDocument(incompatible),
    (error: unknown) => error instanceof WorkflowGraphValidationError
      && error.code === "incompatible_context",
  );

  const duplicateInput = graph({
    blocks: [block("a", "input", 0), block("b", "input", 120), block("research", "research", 240)],
    edges: [
      edge("e1", "a", "value", "research", "query"),
      edge("e2", "b", "value", "research", "query"),
    ],
  });
  assert.throws(() => validateWorkflowGraphDocument(duplicateInput), /only one incoming/u);
});

test("rejects duplicate routes and cycles before execution", () => {
  const duplicate = graph({
    edges: [
      edge("e1", "input", "value", "research", "query"),
      edge("e2", "input", "value", "research", "query"),
    ],
  });
  assert.throws(() => validateWorkflowGraphDocument(duplicate), /duplicates an existing connection/u);

  const cycle = graph({
    blocks: [block("a", "prompt", 0), block("b", "prompt", 240)],
    edges: [
      edge("e1", "a", "prompt", "b", "context"),
      edge("e2", "b", "prompt", "a", "context"),
    ],
  });
  assert.throws(
    () => validateWorkflowGraphDocument(cycle),
    (error: unknown) => error instanceof WorkflowGraphValidationError && error.code === "cycle",
  );
});

test("rejects non-finite positions and non-canonical timestamps", () => {
  const badPosition = graph();
  badPosition.blocks[0]!.position.x = Number.POSITIVE_INFINITY;
  assert.throws(() => validateWorkflowGraphDocument(badPosition), /bounded finite number/u);
  assert.throws(
    () => validateWorkflowGraphDocument(graph({ updatedAt: "2026-07-31T18:00:00+08:00" })),
    /UTC date-time/u,
  );
});

test("rejects class instances, symbol fields, and sparse arrays at the JSON boundary", () => {
  class GraphRecord {
    constructor() {
      Object.assign(this, graph());
    }
  }
  assert.throws(() => validateWorkflowGraphDocument(new GraphRecord()), /plain object/u);

  const symbolField = graph() as WorkflowGraphDocument & { [key: symbol]: string };
  symbolField[Symbol("hidden")] = "value";
  assert.throws(() => validateWorkflowGraphDocument(symbolField), /Symbol\(hidden\).*not allowed/u);

  const sparse = graph();
  const sourceBlock = block("source", "source", 0);
  if (sourceBlock.kind !== "source") throw new Error("expected Source block fixture");
  sparse.blocks[0] = sourceBlock;
  const refs = sourceBlock.config.sourceRefs;
  refs.length = 2;
  delete refs[1];
  assert.throws(() => validateWorkflowGraphDocument(sparse), /sparse array hole/u);
});

test("prototype blocks preserve optional purpose and reject Auto or purpose on diagrams", () => {
  const original = graph();
  const prototype = block("output", "prototype", 0);
  for (const purpose of [undefined, "design", "prototype"]) {
    const value = { ...original, blocks: [{ ...prototype, config: { intent: "Design the pages", ...(purpose === undefined ? {} : { purpose }) } }], edges: [] };
    assert.doesNotThrow(() => validateWorkflowGraphDocument(value));
    assert.equal(value.blocks[0]?.config.purpose, purpose);
  }
  for (const purpose of ["auto", null, 1]) assert.throws(() => validateWorkflowGraphDocument({ ...original, blocks: [{ ...prototype, config: { intent: "Pages", purpose } }], edges: [] }));
  assert.throws(() => validateWorkflowGraphDocument({ ...original, blocks: [{ ...prototype, kind: "diagram", config: { intent: "Architecture", purpose: "design" } }], edges: [] }));
});

test("min-heap topological sort preserves exact lexicographic tie-breaking across diamond/branching DAGs", () => {
  const blocks: WorkflowBlock[] = [
    block("z-root", "input", 0),
    block("a-root", "input", 0),
    block("m-mid", "prompt", 100),
    block("b-mid", "prompt", 100),
    block("c-sink", "prompt", 200),
  ];
  const edges: WorkflowEdge[] = [
    edge("e1", "a-root", "value", "m-mid", "context"),
    edge("e2", "z-root", "value", "b-mid", "context"),
    edge("e3", "m-mid", "prompt", "c-sink", "context"),
    edge("e4", "b-mid", "prompt", "c-sink", "context"),
  ];
  // Expected lexicographic Kahn order:
  // ready={a-root, z-root} -> pop a-root -> m-mid becomes ready -> ready={m-mid, z-root}
  // -> pop m-mid -> ready={z-root} -> pop z-root -> b-mid ready -> pop b-mid -> c-sink ready -> pop c-sink.
  assert.deepEqual(
    topologicalWorkflowBlockIds(graph({ blocks, edges })),
    ["a-root", "m-mid", "z-root", "b-mid", "c-sink"],
  );
});
