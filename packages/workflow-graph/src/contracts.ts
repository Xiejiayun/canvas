import type { ID, ISODateTime } from "@societas/board-schema";
import type { BrowserActionType } from "@societas/browser-protocol";

export const WORKFLOW_BLOCK_KINDS = [
  "input",
  "source",
  "list",
  "table",
  "prompt",
  "research",
  "deep-research",
  "browser",
  "prototype",
  "diagram",
  "review",
  "export",
] as const;

export type WorkflowBlockKind = typeof WORKFLOW_BLOCK_KINDS[number];

export const WORKFLOW_CONTEXT_KINDS = [
  "text",
  "source-set",
  "item-list",
  "table-data",
  "research-result",
  "browser-result",
  "artifact-revision",
  "review-result",
  "export-artifact",
] as const;

export type WorkflowContextKind = typeof WORKFLOW_CONTEXT_KINDS[number];

export interface WorkflowPosition {
  x: number;
  y: number;
}

interface WorkflowBlockBase {
  blockId: ID;
  label: string;
  position: WorkflowPosition;
}

export interface InputWorkflowBlock extends WorkflowBlockBase {
  kind: "input";
  config: { text: string };
}

export interface SourceWorkflowBlock extends WorkflowBlockBase {
  kind: "source";
  config: { sourceRefs: ID[] };
}

export interface ListWorkflowBlock extends WorkflowBlockBase {
  kind: "list";
  config: {
    prompt: string;
    items: string[];
    maxItems: number;
  };
}

export interface TableWorkflowBlock extends WorkflowBlockBase {
  kind: "table";
  config: {
    prompt: string;
    columns: string[];
    rows: string[][];
    maxRows: number;
    webSearch: boolean;
  };
}

export interface PromptWorkflowBlock extends WorkflowBlockBase {
  kind: "prompt";
  config: { template: string };
}

export interface ResearchWorkflowBlock extends WorkflowBlockBase {
  kind: "research";
  config: { instructions: string };
}

export interface DeepResearchWorkflowBlock extends WorkflowBlockBase {
  kind: "deep-research";
  config: {
    instructions: string;
    webSearch: boolean;
    documentSearch: boolean;
    allowedDomains: string[];
    blockedDomains: string[];
    categories: string[];
    startDate: string;
    endDate: string;
    documentSourceIds: ID[];
    maxSteps: number;
    plannerModelId: ID | "";
    writerModelId: ID | "";
  };
}

export interface BrowserWorkflowBlock extends WorkflowBlockBase {
  kind: "browser";
  config: {
    instructions: string;
    startUrl: string;
    allowedDomains: string[];
    allowedActions: BrowserActionType[];
    readOnly: boolean;
    maxSteps: number;
    timeoutSeconds: number;
    maxScreenshotBytes: number;
    maxTotalBytes: number;
    modelId: ID | "";
  };
}

export interface PrototypeWorkflowBlock extends WorkflowBlockBase {
  kind: "prototype";
  config: { intent: string };
}

export interface DiagramWorkflowBlock extends WorkflowBlockBase {
  kind: "diagram";
  config: { intent: string };
}

export interface ReviewWorkflowBlock extends WorkflowBlockBase {
  kind: "review";
  config: { rubric: string };
}

export const WORKFLOW_EXPORT_FORMATS = ["json", "svg", "png"] as const;
export type WorkflowExportFormat = typeof WORKFLOW_EXPORT_FORMATS[number];

export interface ExportWorkflowBlock extends WorkflowBlockBase {
  kind: "export";
  config: { format: WorkflowExportFormat };
}

export type WorkflowBlock =
  | InputWorkflowBlock
  | SourceWorkflowBlock
  | ListWorkflowBlock
  | TableWorkflowBlock
  | PromptWorkflowBlock
  | ResearchWorkflowBlock
  | DeepResearchWorkflowBlock
  | BrowserWorkflowBlock
  | PrototypeWorkflowBlock
  | DiagramWorkflowBlock
  | ReviewWorkflowBlock
  | ExportWorkflowBlock;

export interface WorkflowEdge {
  edgeId: ID;
  sourceBlockId: ID;
  sourcePortId: ID;
  targetBlockId: ID;
  targetPortId: ID;
}

export interface WorkflowGraphDocument {
  graphId: ID;
  projectId: ID;
  boardId: ID;
  version: number;
  blocks: WorkflowBlock[];
  edges: WorkflowEdge[];
  createdBy: ID;
  updatedBy: ID;
  createdAt: ISODateTime;
  updatedAt: ISODateTime;
}

export interface WorkflowInputPortDefinition {
  portId: ID;
  accepts: readonly WorkflowContextKind[];
  required: boolean;
  allowMultiple: boolean;
}

export interface WorkflowOutputPortDefinition {
  portId: ID;
  provides: WorkflowContextKind;
}

export interface WorkflowBlockPortDefinition {
  inputs: readonly WorkflowInputPortDefinition[];
  outputs: readonly WorkflowOutputPortDefinition[];
}

export const WORKFLOW_BLOCK_PORTS: Readonly<Record<WorkflowBlockKind, WorkflowBlockPortDefinition>> = {
  input: {
    inputs: [],
    outputs: [{ portId: "value", provides: "text" }],
  },
  source: {
    inputs: [],
    outputs: [{ portId: "sources", provides: "source-set" }],
  },
  list: {
    inputs: [{
      portId: "context",
      accepts: ["text", "source-set", "research-result", "browser-result"],
      required: false,
      allowMultiple: true,
    }],
    outputs: [{ portId: "items", provides: "item-list" }],
  },
  table: {
    inputs: [{
      portId: "context",
      accepts: ["text", "source-set", "item-list", "table-data", "research-result", "browser-result"],
      required: false,
      allowMultiple: true,
    }],
    outputs: [{ portId: "table", provides: "table-data" }],
  },
  prompt: {
    inputs: [{
      portId: "context",
      accepts: ["text", "source-set", "research-result", "browser-result", "item-list", "table-data"],
      required: false,
      allowMultiple: true,
    }],
    outputs: [{ portId: "prompt", provides: "text" }],
  },
  research: {
    inputs: [
      { portId: "query", accepts: ["text", "item-list"], required: true, allowMultiple: false },
      { portId: "sources", accepts: ["source-set"], required: false, allowMultiple: true },
    ],
    outputs: [{ portId: "research", provides: "research-result" }],
  },
  "deep-research": {
    inputs: [
      {
        portId: "topic",
        accepts: ["text", "item-list", "table-data", "research-result", "browser-result"],
        required: true,
        allowMultiple: false,
      },
      {
        portId: "context",
        accepts: ["text", "source-set", "item-list", "table-data", "research-result", "browser-result"],
        required: false,
        allowMultiple: true,
      },
      { portId: "sources", accepts: ["source-set"], required: false, allowMultiple: true },
    ],
    outputs: [{ portId: "research", provides: "research-result" }],
  },
  browser: {
    inputs: [
      {
        portId: "task",
        accepts: ["text", "item-list", "table-data", "research-result", "browser-result"],
        required: true,
        allowMultiple: false,
      },
      {
        portId: "context",
        accepts: ["text", "source-set", "item-list", "table-data", "research-result", "browser-result"],
        required: false,
        allowMultiple: true,
      },
    ],
    outputs: [{ portId: "browser", provides: "browser-result" }],
  },
  prototype: {
    inputs: [
      {
        portId: "instructions",
        accepts: ["text", "research-result", "browser-result", "item-list", "table-data"],
        required: true,
        allowMultiple: false,
      },
      { portId: "sources", accepts: ["source-set"], required: false, allowMultiple: true },
    ],
    outputs: [{ portId: "artifact", provides: "artifact-revision" }],
  },
  diagram: {
    inputs: [
      {
        portId: "instructions",
        accepts: ["text", "research-result", "browser-result", "item-list", "table-data"],
        required: true,
        allowMultiple: false,
      },
      { portId: "sources", accepts: ["source-set"], required: false, allowMultiple: true },
    ],
    outputs: [{ portId: "artifact", provides: "artifact-revision" }],
  },
  review: {
    inputs: [{
      portId: "artifact",
      accepts: ["artifact-revision"],
      required: true,
      allowMultiple: false,
    }],
    outputs: [{ portId: "review", provides: "review-result" }],
  },
  export: {
    inputs: [
      {
        portId: "artifact",
        accepts: ["artifact-revision"],
        required: true,
        allowMultiple: false,
      },
      { portId: "review", accepts: ["review-result"], required: false, allowMultiple: false },
    ],
    outputs: [{ portId: "export", provides: "export-artifact" }],
  },
};

export function workflowBlockPorts(kind: WorkflowBlockKind): WorkflowBlockPortDefinition {
  return WORKFLOW_BLOCK_PORTS[kind];
}
