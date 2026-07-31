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
  table: "Table",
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

export interface WorkflowTableView {
  webSearchUsed: boolean;
  columns: Array<{ columnId: string; label: string }>;
  rows: Array<{ rowId: string; values: string[]; sourceUrls: string[] }>;
  sources: Array<{ url: string; title: string }>;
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
  if (kind === "table") return {
    ...base,
    kind,
    config: { prompt: "Structure the supplied context as a concise table.", columns: [], rows: [], maxRows: 20, webSearch: false },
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

function httpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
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

export function readWorkflowTable(value: unknown): WorkflowTableView | undefined {
  const table = record(value);
  if (
    table === undefined
    || typeof table["webSearchUsed"] !== "boolean"
    || !Array.isArray(table["columns"])
    || table["columns"].length < 1
    || table["columns"].length > 12
    || !Array.isArray(table["rows"])
    || table["rows"].length < 1
    || table["rows"].length > 50
    || !Array.isArray(table["sources"])
    || table["sources"].length > 100
  ) return undefined;
  const columnIds = new Set<string>();
  const columns = table["columns"].map((raw): WorkflowTableView["columns"][number] | undefined => {
    const column = record(raw);
    if (
      column === undefined
      || typeof column["columnId"] !== "string"
      || column["columnId"].length === 0
      || columnIds.has(column["columnId"])
      || typeof column["label"] !== "string"
      || column["label"].length === 0
      || column["label"].length > 80
    ) return undefined;
    columnIds.add(column["columnId"]);
    return { columnId: column["columnId"], label: column["label"] };
  });
  if (columns.some((column) => column === undefined)) return undefined;
  const expectedColumnIds = columns.map((column) => column!.columnId);
  const rowIds = new Set<string>();
  const rows = table["rows"].map((raw): WorkflowTableView["rows"][number] | undefined => {
    const row = record(raw);
    if (
      row === undefined
      || typeof row["rowId"] !== "string"
      || row["rowId"].length === 0
      || rowIds.has(row["rowId"])
      || !Array.isArray(row["cells"])
      || row["cells"].length !== expectedColumnIds.length
      || !Array.isArray(row["sourceUrls"])
      || row["sourceUrls"].length > 8
      || row["sourceUrls"].some((url) => typeof url !== "string")
      || new Set(row["sourceUrls"]).size !== row["sourceUrls"].length
    ) return undefined;
    const values = row["cells"].map((rawCell, index): string | undefined => {
      const cell = record(rawCell);
      return cell !== undefined
        && cell["columnId"] === expectedColumnIds[index]
        && typeof cell["value"] === "string"
        && cell["value"].length <= 512
        ? cell["value"]
        : undefined;
    });
    if (values.some((cell) => cell === undefined)) return undefined;
    rowIds.add(row["rowId"]);
    return { rowId: row["rowId"], values: values as string[], sourceUrls: [...row["sourceUrls"]] as string[] };
  });
  if (rows.some((row) => row === undefined)) return undefined;
  const sources = table["sources"].map((raw): WorkflowTableView["sources"][number] | undefined => {
    const source = record(raw);
    return source !== undefined
      && typeof source["url"] === "string"
      && source["url"].length <= 2_048
      && httpUrl(source["url"])
      && typeof source["title"] === "string"
      && source["title"].length > 0
      && source["title"].length <= 300
      ? { url: source["url"], title: source["title"] }
      : undefined;
  });
  if (sources.some((source) => source === undefined)) return undefined;
  const sourceUrls = new Set(sources.map((source) => source!.url));
  if (sourceUrls.size !== sources.length) return undefined;
  if (rows.some((row) => row!.sourceUrls.some((url) => !sourceUrls.has(url)))) return undefined;
  return {
    webSearchUsed: table["webSearchUsed"],
    columns: columns as WorkflowTableView["columns"],
    rows: rows as WorkflowTableView["rows"],
    sources: sources as WorkflowTableView["sources"],
  };
}

function csvCell(value: string): string {
  const safeValue = /^[\t\r\n ]*[=+@-]/u.test(value) ? `'${value}` : value;
  return /[",\r\n]/u.test(safeValue) ? `"${safeValue.replaceAll('"', '""')}"` : safeValue;
}

export function workflowTableCsv(value: unknown): string {
  const table = readWorkflowTable(value);
  if (table === undefined) throw new Error("Workflow Table output is invalid");
  const includeSources = table.rows.some((row) => row.sourceUrls.length > 0);
  const lines = [
    [...table.columns.map((column) => column.label), ...(includeSources ? ["Sources"] : [])],
    ...table.rows.map((row) => [...row.values, ...(includeSources ? [row.sourceUrls.join(" ")] : [])]),
  ];
  return lines.map((row) => row.map(csvCell).join(",")).join("\r\n");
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
  if (block.kind === "table") {
    return block.config.rows.length > 0
      ? `${block.config.rows.length} manual row${block.config.rows.length === 1 ? "" : "s"}`
      : `${block.config.columns.length === 0
        ? "Auto columns"
        : `${block.config.columns.length} column${block.config.columns.length === 1 ? "" : "s"}`} · up to ${block.config.maxRows} row${block.config.maxRows === 1 ? "" : "s"}`;
  }
  if (block.kind === "prompt") return block.config.template || "Empty template";
  if (block.kind === "research") return block.config.instructions || "No research instructions";
  if (block.kind === "prototype" || block.kind === "diagram") return block.config.intent || "No generation intent";
  if (block.kind === "review") return block.config.rubric || "No review rubric";
  return block.config.format.toUpperCase();
}
