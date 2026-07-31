import { describe, expect, it } from "vitest";
import {
  validateWorkflowGraphDocument,
  type WorkflowGraphDocument,
} from "@societas/workflow-graph/client";

import {
  connectWorkflowGraph,
  createWorkflowBlock,
  expandWorkflowListItems,
  readWorkflowListItems,
  readWorkflowTable,
  removeWorkflowBlocks,
  workflowTableCsv,
  workflowConfigSummary,
  workflowRunIssue,
  workflowStarterBlocks,
} from "./workflow-editor";

const NOW = "2026-07-31T12:00:00.000Z";

function graph(): WorkflowGraphDocument {
  return {
    graphId: "graph-1",
    projectId: "project-1",
    boardId: "board-1",
    version: 1,
    blocks: workflowStarterBlocks("input-1"),
    edges: [],
    createdBy: "human-1",
    updatedBy: "human-1",
    createdAt: NOW,
    updatedAt: NOW,
  };
}

describe("workflow editor semantics", () => {
  it("creates a runnable starter and closed defaults for every block kind", () => {
    const starter = graph();
    validateWorkflowGraphDocument(starter);
    expect(workflowRunIssue(starter)).toBeUndefined();

    const kinds = ["input", "source", "list", "table", "prompt", "research", "prototype", "diagram", "review", "export"] as const;
    const expanded = {
      ...starter,
      blocks: kinds.map((kind, index) => createWorkflowBlock(kind, `${kind}-1`, index)),
    };
    validateWorkflowGraphDocument(expanded);
    expect(expanded.blocks.map((block) => block.kind)).toEqual(kinds);
  });

  it("connects compatible typed ports and rejects incompatible context", () => {
    const base = graph();
    const prompt = createWorkflowBlock("prompt", "prompt-1", 1);
    const review = createWorkflowBlock("review", "review-1", 2);
    const expanded = { ...base, blocks: [...base.blocks, prompt, review] };
    const connected = connectWorkflowGraph(expanded, {
      edgeId: "edge-1",
      sourceBlockId: "input-1",
      sourcePortId: "value",
      targetBlockId: "prompt-1",
      targetPortId: "context",
    });
    expect(connected.edges).toHaveLength(1);
    expect(() => connectWorkflowGraph(connected, {
      edgeId: "edge-2",
      sourceBlockId: "input-1",
      sourcePortId: "value",
      targetBlockId: "review-1",
      targetPortId: "artifact",
    })).toThrow(/cannot pass text/u);
  });

  it("removes incident edges and reports missing required inputs before Run", () => {
    const base = graph();
    const prototype = createWorkflowBlock("prototype", "prototype-1", 1);
    const connected = connectWorkflowGraph({ ...base, blocks: [...base.blocks, prototype] }, {
      edgeId: "edge-1",
      sourceBlockId: "input-1",
      sourcePortId: "value",
      targetBlockId: "prototype-1",
      targetPortId: "instructions",
    });
    expect(workflowRunIssue(connected)).toBeUndefined();
    const removed = removeWorkflowBlocks(connected, ["input-1"]);
    expect(removed.edges).toEqual([]);
    expect(workflowRunIssue(removed)).toMatch(/instructions must be connected/u);
  });

  it("materializes durable List output into runnable Prompt and Research flows", () => {
    const list = createWorkflowBlock("list", "list-1", 1);
    const base = { ...graph(), blocks: [...graph().blocks, list] };
    const items = readWorkflowListItems({
      batchId: "run-1:list-1:1",
      providerId: "manual",
      mode: "manual",
      items: [
        { itemId: "item-1", context: { kind: "text", value: "Alpha" } },
        { itemId: "item-2", context: { kind: "text", value: "Beta" } },
      ],
    });
    expect(items).toEqual([
      { itemId: "item-1", text: "Alpha" },
      { itemId: "item-2", text: "Beta" },
    ]);
    expect(readWorkflowListItems({ items: [{ itemId: "item-1", context: { kind: "source-set", value: [] } }] })).toBeUndefined();

    for (const target of ["prompt", "research"] as const) {
      let id = 0;
      const expanded = expandWorkflowListItems(base, list.blockId, items!, target, (scope) => `${scope}-${++id}`);
      validateWorkflowGraphDocument(expanded.graph);
      expect(workflowRunIssue(expanded.graph)).toBeUndefined();
      expect(expanded.targetBlockIds).toHaveLength(2);
      expect(expanded.graph.blocks.filter((block) => block.kind === "input").map((block) => block.config.text)).toEqual([
        "Describe what to create",
        "Alpha",
        "Beta",
      ]);
      for (const targetBlockId of expanded.targetBlockIds) {
        const edge = expanded.graph.edges.find((candidate) => candidate.targetBlockId === targetBlockId);
        expect(edge?.targetPortId).toBe(target === "prompt" ? "context" : "query");
      }
    }
  });

  it("reads a durable Table and exports RFC 4180 CSV with source provenance", () => {
    const value = {
      tableId: "run-1:table-1:1",
      providerId: "aerial-local",
      mode: "live",
      webSearchUsed: true,
      columns: [
        { columnId: "column-1", label: "Company" },
        { columnId: "column-2", label: "Summary" },
      ],
      rows: [{
        rowId: "row-1",
        cells: [
          { columnId: "column-1", value: "Alpha, Inc." },
          { columnId: "column-2", value: "Says \"hello\"\nClearly" },
        ],
        sourceUrls: ["https://example.com/alpha"],
      }],
      sources: [{ url: "https://example.com/alpha", title: "Alpha evidence" }],
    };
    expect(readWorkflowTable(value)?.rows[0]?.values).toEqual(["Alpha, Inc.", "Says \"hello\"\nClearly"]);
    expect(workflowTableCsv(value)).toBe(
      "Company,Summary,Sources\r\n\"Alpha, Inc.\",\"Says \"\"hello\"\"\nClearly\",https://example.com/alpha",
    );
    expect(readWorkflowTable({ ...value, sources: [{ url: "javascript:alert(1)", title: "Unsafe" }] })).toBeUndefined();
    expect(workflowTableCsv({
      ...value,
      rows: [{
        ...value.rows[0],
        cells: [
          { columnId: "column-1", value: "=HYPERLINK(\"https://evil.test\")" },
          { columnId: "column-2", value: "  +1+1" },
        ],
      }],
    })).toBe(
      "Company,Summary,Sources\r\n\"'=HYPERLINK(\"\"https://evil.test\"\")\",'  +1+1,https://example.com/alpha",
    );
    const tableBlock = createWorkflowBlock("table", "table-1", 0);
    if (tableBlock.kind !== "table") throw new Error("Expected a Table block");
    expect(workflowConfigSummary({
      ...tableBlock,
      config: { prompt: "", columns: ["Company"], rows: [], maxRows: 1, webSearch: false },
    })).toBe("1 column · up to 1 row");
  });
});
