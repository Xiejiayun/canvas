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
  list: "List",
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

export interface WorkflowListExpansionItem {
  itemId: string;
  text: string;
}

export type WorkflowListExpansionTarget = "prompt" | "research";

export interface WorkflowListExpansionResult {
  graph: WorkflowGraphDocument;
  targetBlockIds: string[];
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
  if (kind === "list") return {
    ...base,
    kind,
    config: { prompt: "Turn the supplied context into an actionable list.", items: [], maxItems: 10 },
  };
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

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

export function readWorkflowListItems(value: unknown): WorkflowListExpansionItem[] | undefined {
  const envelope = record(value);
  if (envelope === undefined || !Array.isArray(envelope["items"])) return undefined;
  const itemIds = new Set<string>();
  const items = envelope["items"].map((raw): WorkflowListExpansionItem | undefined => {
    const item = record(raw);
    const context = record(item?.["context"]);
    if (
      item === undefined
      || context === undefined
      || typeof item["itemId"] !== "string"
      || item["itemId"].length === 0
      || itemIds.has(item["itemId"])
      || context["kind"] !== "text"
      || typeof context["value"] !== "string"
      || context["value"].trim().length === 0
      || context["value"].length > 512
    ) return undefined;
    itemIds.add(item["itemId"]);
    return { itemId: item["itemId"], text: context["value"].trim() };
  });
  return items.length > 0 && items.length <= 50 && items.every((item) => item !== undefined)
    ? items as WorkflowListExpansionItem[]
    : undefined;
}

export function expandWorkflowListItems(
  graph: WorkflowGraphDocument,
  listBlockId: string,
  items: readonly WorkflowListExpansionItem[],
  target: WorkflowListExpansionTarget,
  mintId: (scope: string) => string,
): WorkflowListExpansionResult {
  const list = graph.blocks.find((block) => block.blockId === listBlockId);
  if (list?.kind !== "list") throw new Error("List expansion requires a List block");
  if (items.length < 1 || items.length > 50) throw new Error("List expansion requires 1 through 50 items");
  const itemIds = new Set<string>();
  const normalizedItems = items.map((item) => {
    const text = item.text.trim();
    if (item.itemId.length === 0 || itemIds.has(item.itemId) || text.length === 0 || item.text.length > 512) {
      throw new Error("List expansion items are invalid");
    }
    itemIds.add(item.itemId);
    return { ...item, text };
  });
  const blocks: WorkflowBlock[] = [];
  const edges: WorkflowEdge[] = [];
  const targetBlockIds: string[] = [];
  const expansionStartX = Math.max(...graph.blocks.map((block) => block.position.x)) + 320;
  normalizedItems.forEach((item, index) => {
    const inputId = mintId(`workflow-list-${item.itemId}-input`);
    const targetId = mintId(`workflow-list-${item.itemId}-${target}`);
    const input = createWorkflowBlock("input", inputId, graph.blocks.length + blocks.length);
    const targetBlock = createWorkflowBlock(target, targetId, graph.blocks.length + blocks.length + 1);
    if (input.kind !== "input" || (targetBlock.kind !== "prompt" && targetBlock.kind !== "research")) {
      throw new Error("List expansion created an incompatible block kind");
    }
    const y = list.position.y + index * 180;
    blocks.push(
      {
        ...input,
        label: `Item ${index + 1}`,
        position: { x: expansionStartX, y },
        config: { text: item.text },
      },
      {
        ...targetBlock,
        label: `${workflowBlockLabel(target)} ${index + 1}`,
        position: { x: expansionStartX + 300, y },
      },
    );
    edges.push({
      edgeId: mintId(`workflow-list-${item.itemId}-edge`),
      sourceBlockId: inputId,
      sourcePortId: "value",
      targetBlockId: targetId,
      targetPortId: target === "prompt" ? "context" : "query",
    });
    targetBlockIds.push(targetId);
  });
  const next = { ...graph, blocks: [...graph.blocks, ...blocks], edges: [...graph.edges, ...edges] };
  validateWorkflowGraphDocument(next);
  return { graph: next, targetBlockIds };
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
  if (block.kind === "list") {
    return block.config.items.length > 0
      ? `${block.config.items.length} manual item${block.config.items.length === 1 ? "" : "s"}`
      : `Generate up to ${block.config.maxItems} items`;
  }
  if (block.kind === "prompt") return block.config.template || "Empty template";
  if (block.kind === "research") return block.config.instructions || "No research instructions";
  if (block.kind === "prototype" || block.kind === "diagram") return block.config.intent || "No generation intent";
  if (block.kind === "review") return block.config.rubric || "No review rubric";
  return block.config.format.toUpperCase();
}
