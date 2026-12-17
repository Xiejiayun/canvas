import type { ID, ISODateTime } from "@societas/board-schema";
import type { BrowserActionType } from "@societas/browser-protocol";
import type { NativeExportSelection } from "@societas/editable-artifact-contracts/native-exports";

export const WORKFLOW_BLOCK_KINDS = [
  "input",
  "source",
  "list",
  "table",
  "prompt",
  "research",
  "deep-research",
  "browser",
  "image",
  "prototype",
  "diagram",
  "native-edit",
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
  "image-result",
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

export const WORKFLOW_IMAGE_SIZES = ["1024x1024", "1536x1024", "1024x1536"] as const;
export type WorkflowImageSize = typeof WORKFLOW_IMAGE_SIZES[number];
export const WORKFLOW_IMAGE_QUALITIES = ["low", "medium", "high"] as const;
export type WorkflowImageQuality = typeof WORKFLOW_IMAGE_QUALITIES[number];
export const WORKFLOW_IMAGE_FORMATS = ["png", "jpeg", "webp"] as const;
export type WorkflowImageFormat = typeof WORKFLOW_IMAGE_FORMATS[number];

export interface ImageWorkflowBlock extends WorkflowBlockBase {
  kind: "image";
  config: {
    mode: "generate" | "edit";
    prompt: string;
    sourceRevisionId: ID | "";
    maskRevisionId: ID | "";
    size: WorkflowImageSize;
    quality: WorkflowImageQuality;
    format: WorkflowImageFormat;
    crop: { enabled: boolean; x: number; y: number; width: number; height: number };
    adjustments: { brightness: number; contrast: number; saturation: number; blur: number };
    expand: {
      enabled: boolean;
      top: number;
      right: number;
      bottom: number;
      left: number;
      fillMode: "transparent" | "edge" | "generate";
      prompt: string;
    };
  };
}

export interface PrototypeWorkflowBlock extends WorkflowBlockBase {
  kind: "prototype";
  config: { intent: string; purpose?: "design" | "prototype" };
}

export interface DiagramWorkflowBlock extends WorkflowBlockBase {
  kind: "diagram";
  config: { intent: string };
}

export interface NativeEditWorkflowBlock extends WorkflowBlockBase {
  kind: "native-edit";
  config: {
    intent: string;
    /** A fixed saved placement/revision, never a floating latest-version link. */
    boardId: ID | "";
    placementId: ID | "";
    artifactId: ID | "";
    revisionId: ID | "";
    scope: "document" | "page" | "selection";
    pageId: ID | "";
    objectIds: ID[];
  };
}

export interface ReviewWorkflowBlock extends WorkflowBlockBase {
  kind: "review";
  config: { rubric: string };
}

export const WORKFLOW_EXPORT_FORMATS = ["json", "svg", "png", "html", "zip", "pdf", "pptx", "docx", "xlsx", "jpeg", "poster", "glb", "stl", "scene"] as const;
export type WorkflowExportFormat = typeof WORKFLOW_EXPORT_FORMATS[number];

export interface ExportWorkflowBlock extends WorkflowBlockBase {
  kind: "export";
  config: { format: WorkflowExportFormat; nativeOptions?: NativeExportSelection["options"] };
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
  | ImageWorkflowBlock
  | PrototypeWorkflowBlock
  | DiagramWorkflowBlock
  | NativeEditWorkflowBlock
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
  image: {
    inputs: [
      {
        portId: "instructions",
        accepts: ["text", "item-list", "table-data", "research-result", "browser-result"],
        required: false,
        allowMultiple: false,
      },
      {
        portId: "image",
        accepts: ["image-result"],
        required: false,
        allowMultiple: false,
      },
    ],
    outputs: [{ portId: "image", provides: "image-result" }],
  },
  prototype: {
    inputs: [
      {
        portId: "instructions",
        accepts: ["text", "research-result", "browser-result", "image-result", "item-list", "table-data"],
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
        accepts: ["text", "research-result", "browser-result", "image-result", "item-list", "table-data"],
        required: true,
        allowMultiple: false,
      },
      { portId: "sources", accepts: ["source-set"], required: false, allowMultiple: true },
    ],
    outputs: [{ portId: "artifact", provides: "artifact-revision" }],
  },
  "native-edit": {
    inputs: [
      { portId: "context", accepts: ["text", "research-result", "source-set"], required: false, allowMultiple: true },
      { portId: "artifact", accepts: ["artifact-revision"], required: false, allowMultiple: false },
    ],
    outputs: [{ portId: "artifact", provides: "artifact-revision" }],
  },
  review: {
    inputs: [{
      portId: "artifact",
      accepts: ["artifact-revision", "image-result"],
      required: true,
      allowMultiple: false,
    }],
    outputs: [{ portId: "review", provides: "review-result" }],
  },
  export: {
    inputs: [
      {
        portId: "artifact",
        accepts: ["artifact-revision", "image-result"],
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
