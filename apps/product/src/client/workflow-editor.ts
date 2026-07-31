import {
  WORKFLOW_BLOCK_PORTS,
  validateWorkflowGraphDocument,
  type WorkflowBlock,
  type WorkflowBlockKind,
  type WorkflowEdge,
  type WorkflowGraphDocument,
} from "@societas/workflow-graph/client";

const BLOCK_LABELS: Readonly<Record<WorkflowBlockKind, string>> = {
  input: "Input",
  source: "Source",
  prompt: "Prompt",
  research: "Research",
  prototype: "Prototype",
  diagram: "Diagram",
  review: "Review",
  export: "Export",
};

export interface WorkflowConnection {
  edgeId: string;
  sourceBlockId: string;
  sourcePortId: string;
  targetBlockId: string;
  targetPortId: string;
}

export function workflowBlockLabel(kind: WorkflowBlockKind): string {
  return BLOCK_LABELS[kind];
}

export function createWorkflowBlock(
  kind: WorkflowBlockKind,
  blockId: string,
  index: number,
): WorkflowBlock {
  const base = {
    blockId,
    kind,
    label: BLOCK_LABELS[kind],
    position: { x: 90 + (index % 3) * 300, y: 100 + Math.floor(index / 3) * 230 },
  };
  if (kind === "input") return { ...base, kind, config: { text: "Describe what to create" } };
  if (kind === "source") return { ...base, kind, config: { sourceRefs: [] } };
  if (kind === "prompt") return { ...base, kind, config: { template: "Turn this context into clear instructions." } };
  if (kind === "research") return { ...base, kind, config: { instructions: "Find evidence and state uncertainty." } };
  if (kind === "prototype") return { ...base, kind, config: { intent: "Build a polished web experience." } };
  if (kind === "diagram") return { ...base, kind, config: { intent: "Create a clear system diagram." } };
  if (kind === "review") return { ...base, kind, config: { rubric: "Check structure, clarity, and completeness." } };
  return { ...base, kind, config: { format: "png" } };
}

export function workflowStarterBlocks(blockId: string): WorkflowBlock[] {
  return [createWorkflowBlock("input", blockId, 0)];
}

export function connectWorkflowGraph(
  graph: WorkflowGraphDocument,
  connection: WorkflowConnection,
): WorkflowGraphDocument {
  const edge: WorkflowEdge = { ...connection };
  const next = { ...graph, edges: [...graph.edges, edge] };
  validateWorkflowGraphDocument(next);
  return next;
}

export function removeWorkflowBlocks(
  graph: WorkflowGraphDocument,
  blockIds: readonly string[],
): WorkflowGraphDocument {
  const removed = new Set(blockIds);
  return {
    ...graph,
    blocks: graph.blocks.filter((block) => !removed.has(block.blockId)),
    edges: graph.edges.filter(
      (edge) => !removed.has(edge.sourceBlockId) && !removed.has(edge.targetBlockId),
    ),
  };
}

export function workflowRunIssue(graph: WorkflowGraphDocument): string | undefined {
  try {
    validateWorkflowGraphDocument(graph);
  } catch (error) {
    return error instanceof Error ? error.message : "Workflow is not runnable.";
  }
  const incoming = new Set(graph.edges.map((edge) => `${edge.targetBlockId}\u0000${edge.targetPortId}`));
  for (const block of graph.blocks) {
    for (const port of WORKFLOW_BLOCK_PORTS[block.kind].inputs) {
      if (port.required && !incoming.has(`${block.blockId}\u0000${port.portId}`)) {
        return `$.blocks.${block.blockId}.inputs.${port.portId} must be connected before execution`;
      }
    }
  }
  return undefined;
}

export function workflowConfigSummary(block: WorkflowBlock): string {
  if (block.kind === "input") return block.config.text || "Empty input";
  if (block.kind === "source") return `${block.config.sourceRefs.length} source reference${block.config.sourceRefs.length === 1 ? "" : "s"}`;
  if (block.kind === "prompt") return block.config.template || "Empty template";
  if (block.kind === "research") return block.config.instructions || "No research instructions";
  if (block.kind === "prototype" || block.kind === "diagram") return block.config.intent || "No generation intent";
  if (block.kind === "review") return block.config.rubric || "No review rubric";
  return block.config.format.toUpperCase();
}
