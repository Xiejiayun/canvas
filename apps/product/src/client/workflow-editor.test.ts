import { describe, expect, it } from "vitest";
import {
  validateWorkflowGraphDocument,
  type WorkflowGraphDocument,
} from "@societas/workflow-graph/client";

import {
  connectWorkflowGraph,
  createWorkflowBlock,
  removeWorkflowBlocks,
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

    const kinds = ["input", "source", "prompt", "research", "prototype", "diagram", "review", "export"] as const;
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
});
