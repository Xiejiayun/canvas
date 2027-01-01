import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  applyNodeChanges,
  Background,
  BackgroundVariant,
  Controls,
  Handle,
  MarkerType,
  MiniMap,
  Position,
  ReactFlow,
  useNodesState,
  type Connection,
  type Edge,
  type Node,
  type NodeChange,
  type NodeProps,
  type ReactFlowInstance,
} from "@xyflow/react";
import {
  WORKFLOW_BLOCK_KINDS,
  WORKFLOW_BLOCK_PORTS,
  type WorkflowBlock,
  type WorkflowBlockKind,
  type WorkflowBlockRunStatus,
  type WorkflowGraphDocument,
  type WorkflowModelRoute,
  type WorkflowRunEvent,
  type WorkflowRunSnapshot,
} from "@societas/workflow-graph/client";
import { BROWSER_ACTION_TYPES } from "@societas/browser-protocol";
import {
  createBufferedDraftController,
  createBufferedDraftRegistry,
  type BufferedDraftController,
  type BufferedDraftRegistry,
} from "./buffered-draft-registry";
import { workflowRunStorageKey } from "./workspace-browser-cache";
import { countLabel } from "./count-label";
import { loadRememberedRun } from "./workflow-run-recovery";
import { canonicalNodeChanges, preserveNodeMeasurements } from "./react-flow-adapter";
import {
  AlertTriangle,
  Braces,
  CalendarClock,
  Check,
  CircleStop,
  Crop,
  Database,
  Download,
  Expand,
  FileCheck2,
  GitBranch,
  GitCompareArrows,
  Globe2,
  Image as ImageIcon,
  LoaderCircle,
  ListChecks,
  MessageSquareText,
  Network,
  PanelTop,
  Pause,
  Play,
  Plus,
  RefreshCcw,
  Save,
  Search,
  SlidersHorizontal,
  Sparkles,
  Table2,
  Trash2,
  Upload,
  X,
} from "lucide-react";

import "./workflow.css";
import { CanvasFocusMark } from "./CanvasBrandIcon";
import { DiagramRevisionDownload } from "./DiagramRevisionDownload";
import { loadDiagramRevisionDownload } from "./diagram-revision-download";
import { WorkflowNativeEditFields } from "./WorkflowNativeEditFields";
import type { WorkflowNativeTarget } from "./workflow-native-targets";
import { nextClientId } from "./client-id";
import {
  DEFAULT_WORKFLOW_IMAGE_PROMPT,
  connectWorkflowGraph,
  createWorkflowBlock,
  expandWorkflowListItems,
  readWorkflowDeepResearch,
  readWorkflowBrowser,
  readWorkflowDeliverable,
  readWorkflowImages,
  readWorkflowListItems,
  readWorkflowTable,
  removeWorkflowBlocks,
  workflowBlockLabel,
  workflowConfigSummary,
  workflowDeepResearchMarkdown,
  workflowRunIssue,
  workflowStarterBlocks,
  workflowTableCsv,
  type WorkflowListExpansionTarget,
} from "./workflow-editor";
import {
  createWorkflowApi,
  type WorkflowApi,
  type WorkflowBranchComparison,
  type WorkflowResearchSourceOption,
  type WorkflowRuntimeConfiguration,
  type CreateWorkflowScheduleInput,
  type WorkflowSchedule,
  type WorkflowScheduleTrigger,
} from "./workflow-api";

type WorkflowBusy = "create" | "save" | "run" | "schedule" | "expand" | "upload" | "cancel" | "retry" | "branch" | "compare" | "decision";
type WorkflowNodeData = {
  block: WorkflowBlock;
  status: WorkflowBlockRunStatus;
};
type WorkflowFlowNode = Node<WorkflowNodeData, "workflowBlock">;

const BLOCK_ICONS: Readonly<Record<WorkflowBlockKind, typeof Braces>> = {
  input: Braces,
  source: Database,
  list: ListChecks,
  table: Table2,
  prompt: MessageSquareText,
  research: Search,
  "deep-research": Sparkles,
  browser: Globe2,
  image: ImageIcon,
  prototype: PanelTop,
  diagram: Network,
  "native-edit": SlidersHorizontal,
  review: FileCheck2,
  export: Download,
};

const ACTIVE_RUN_STATUSES = new Set(["queued", "running"]);

function errorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : "Workflow operation failed.";
  if (/Unexpected token.*doctype|not valid JSON/iu.test(message)) {
    return "The workflow service returned an invalid response. Check that the product API is running, then try again.";
  }
  return message;
}

function activeRun(run: WorkflowRunSnapshot | undefined): boolean {
  return run !== undefined && ACTIVE_RUN_STATUSES.has(run.status);
}

function rememberRun(projectId: string, run: WorkflowRunSnapshot): void {
  if (typeof window !== "undefined") {
    window.localStorage.setItem(workflowRunStorageKey(projectId, run.run.graphId), run.run.runId);
  }
}

function forgetRun(projectId: string, graphId: string): void {
  if (typeof window !== "undefined") window.localStorage.removeItem(workflowRunStorageKey(projectId, graphId));
}

export const WorkflowBlockNode = memo(function WorkflowBlockNode({ data, selected }: NodeProps<WorkflowFlowNode>) {
  const { block, status } = data;
  const Icon = BLOCK_ICONS[block.kind];
  const ports = WORKFLOW_BLOCK_PORTS[block.kind];
  return <article className={`workflow-block kind-${block.kind} status-${status}${selected ? " selected" : ""}`}>
    <header><span><Icon size={15} /></span><div><small>{workflowBlockLabel(block.kind)}</small><strong>{block.label}</strong></div><em>{status}</em></header>
    <p>{workflowConfigSummary(block)}</p>
    <div className="workflow-block-ports">
      <div className="workflow-port-column inputs">
        {ports.inputs.map((port) => <span className="workflow-port input" key={port.portId}>
          <Handle type="target" position={Position.Left} id={`in:${port.portId}`} title={`${port.portId} · accepts ${port.accepts.join(", ")}`} />
          <i>{port.portId}{port.required ? " *" : ""}</i>
        </span>)}
      </div>
      <div className="workflow-port-column outputs">
        {ports.outputs.map((port) => <span className="workflow-port output" key={port.portId}>
          <i>{port.portId}</i>
          <Handle type="source" position={Position.Right} id={`out:${port.portId}`} title={`${port.portId} · provides ${port.provides}`} />
        </span>)}
      </div>
    </div>
    <footer><span>{ports.inputs.length} in</span><span>{ports.outputs.length} out</span></footer>
  </article>;
});

const WORKFLOW_NODE_TYPES = { workflowBlock: WorkflowBlockNode };

function replaceBlock(graph: WorkflowGraphDocument, block: WorkflowBlock): WorkflowGraphDocument {
  return {
    ...graph,
    blocks: graph.blocks.map((candidate) => candidate.blockId === block.blockId ? block : candidate),
  };
}

function configField(block: WorkflowBlock): { label: string; value: string; multiline: boolean } | undefined {
  if (block.kind === "input") return { label: "Input text", value: block.config.text, multiline: true };
  if (block.kind === "source") return { label: "Source references", value: block.config.sourceRefs.join("\n"), multiline: true };
  if (block.kind === "prompt") return { label: "Prompt template", value: block.config.template, multiline: true };
  if (block.kind === "research") return { label: "Research instructions", value: block.config.instructions, multiline: true };
  if (block.kind === "prototype" || block.kind === "diagram") return { label: "Generation intent", value: block.config.intent, multiline: true };
  if (block.kind === "review") return { label: "Review rubric", value: block.config.rubric, multiline: true };
  return undefined;
}

function withConfigValue(block: WorkflowBlock, value: string): WorkflowBlock {
  if (block.kind === "input") return { ...block, config: { text: value } };
  if (block.kind === "source") return {
    ...block,
    config: { sourceRefs: [...new Set(value.split(/\r?\n/u).map((item) => item.trim()).filter(Boolean))] },
  };
  if (block.kind === "prompt") return { ...block, config: { template: value } };
  if (block.kind === "research") return { ...block, config: { instructions: value } };
  if (block.kind === "prototype" || block.kind === "diagram") return { ...block, config: { ...block.config, intent: value } };
  if (block.kind === "review") return { ...block, config: { rubric: value } };
  return block;
}

function tableColumns(value: string): string[] {
  return [...new Set(value.split(/\r?\n/u).map((column) => column.trim()).filter(Boolean))].slice(0, 12);
}

function tableRows(value: string, columns: number, maximum: number): string[][] {
  if (columns === 0) return [];
  return value.split(/\r?\n/u)
    .filter((row) => row.trim().length > 0)
    .slice(0, maximum)
    .map((row) => {
      const cells = row.split("\t");
      return Array.from({ length: columns }, (_unused, index) => (cells[index] ?? "").trim().slice(0, 512));
    });
}

function uniqueLines(value: string, maximum: number, lowercase = false): string[] {
  return [...new Set(value.split(/\r?\n/u)
    .map((item) => lowercase ? item.trim().toLowerCase() : item.trim())
    .filter(Boolean))]
    .slice(0, maximum);
}

function downloadTable(block: WorkflowBlock, value: unknown): void {
  const csv = workflowTableCsv(value);
  const url = URL.createObjectURL(new Blob(["\uFEFF", csv], { type: "text/csv;charset=utf-8" }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `${block.label.trim().replace(/[^a-z0-9]+/giu, "-").replace(/^-|-$/gu, "").toLowerCase() || "workflow-table"}.csv`;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}

function downloadDeepResearch(block: WorkflowBlock, value: unknown): void {
  const markdown = workflowDeepResearchMarkdown(value);
  if (markdown === undefined) return;
  const url = URL.createObjectURL(new Blob([markdown], { type: "text/markdown;charset=utf-8" }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `${block.label.trim().replace(/[^a-z0-9]+/giu, "-").replace(/^-|-$/gu, "").toLowerCase() || "deep-research"}.md`;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}

function boundedInput(value: string, minimum: number, maximum: number, fallback = 0): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.max(minimum, Math.min(maximum, parsed)) : fallback;
}

function imageSize(size: "1024x1024" | "1536x1024" | "1024x1536"): { width: number; height: number } {
  const [width, height] = size.split("x").map(Number);
  return { width: width!, height: height! };
}

function imageContentUrl(projectId: string, revisionId: string): string {
  return `/api/projects/${encodeURIComponent(projectId)}/image-assets/${encodeURIComponent(revisionId)}/content`;
}

function imageDownloadName(block: WorkflowBlock, mediaType: string, index: number): string {
  const stem = block.label.trim().replace(/[^a-z0-9]+/giu, "-").replace(/^-|-$/gu, "").toLowerCase() || "workflow-image";
  const extension = mediaType === "image/jpeg" ? "jpg" : mediaType === "image/svg+xml" ? "svg" : mediaType.split("/")[1] ?? "png";
  return `${stem}${index === 0 ? "" : `-${index + 1}`}.${extension}`;
}

function ImageUploadControl({
  label,
  projectId,
  revisionId,
  disabled,
  busy,
  onUpload,
  onClear,
  onDimensions,
}: {
  label: string;
  projectId: string;
  revisionId: string;
  disabled: boolean;
  busy: boolean;
  onUpload(file: File): void;
  onClear(): void;
  onDimensions?(dimensions: { width: number; height: number }): void;
}) {
  return <div className="workflow-image-upload">
    <header><div><strong>{label}</strong><small>{revisionId.length === 0 ? "PNG, JPEG, or WebP · up to 20 MB" : `Revision ${revisionId.slice(-12)}`}</small></div>{revisionId.length === 0 ? null : <button type="button" disabled={disabled} onClick={onClear}>Clear</button>}</header>
    {revisionId.length === 0 ? <div className="workflow-image-upload-empty"><ImageIcon size={18} /><span>No uploaded revision</span></div> : <img src={imageContentUrl(projectId, revisionId)} alt={`${label} preview`} width={320} height={180} loading="lazy" decoding="async" onLoad={(event) => {
      if (event.currentTarget.naturalWidth > 0 && event.currentTarget.naturalHeight > 0) {
        onDimensions?.({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight });
      }
    }} />}
    <label className="workflow-image-file"><Upload size={13} /><span>{busy ? "Uploading…" : revisionId.length === 0 ? "Choose image" : "Replace image"}</span><input disabled={disabled} type="file" accept="image/png,image/jpeg,image/webp" onChange={(event) => {
      const file = event.target.files?.[0];
      event.target.value = "";
      if (file !== undefined) onUpload(file);
    }} /></label>
  </div>;
}

function DiagramDeliverablePreview({ url, format, alt }: { url: string; format: "svg" | "png"; alt: string }) {
  const [src, setSrc] = useState<string>();
  useEffect(() => {
    let active = true;
    let objectUrl: string | undefined;
    void loadDiagramRevisionDownload(url, format).then((file) => {
      if (!active) return;
      objectUrl = URL.createObjectURL(file.blob);
      setSrc(objectUrl);
    }, () => {
      if (active) setSrc(undefined);
    });
    return () => {
      active = false;
      if (objectUrl !== undefined) window.setTimeout(() => URL.revokeObjectURL(objectUrl!), 1_000);
    };
  }, [format, url]);
  return src === undefined ? null : <div className="workflow-deliverable-preview"><img src={src} alt={alt} loading="lazy" decoding="async" /></div>;
}

export function BufferedDelimitedTextarea({
  resetKey,
  externalValue,
  disabled,
  rows,
  placeholder,
  allowTabIndent = false,
  registry,
  onDirtyChange,
  onCommit,
}: {
  resetKey: string;
  externalValue: string;
  disabled: boolean;
  rows: number;
  placeholder?: string;
  allowTabIndent?: boolean;
  registry?: BufferedDraftRegistry;
  onDirtyChange?(key: string, dirty: boolean): void;
  onCommit(raw: string): void;
}) {
  const [draft, setDraft] = useState<{ key: string; external: string; value: string; focused: boolean }>({
    key: resetKey,
    external: externalValue,
    value: externalValue,
    focused: false,
  });
  const value = draft.key === resetKey && (draft.focused || draft.external === externalValue)
    ? draft.value
    : externalValue;

  // Bind every dirty draft explicitly to the resetKey + onCommit callback it originated from
  // so switching same-kind blocks or unmounting ALWAYS flushes into the originating block,
  // never into a newly selected block.
  const controllerRef = useRef<BufferedDraftController | undefined>(undefined);
  const currentKeyRef = useRef(resetKey);
  const onDirtyChangeRef = useRef(onDirtyChange);
  useEffect(() => {
    onDirtyChangeRef.current = onDirtyChange;
  }, [onDirtyChange]);

  const flushKey = useCallback((key?: string) => {
    const controller = controllerRef.current;
    if (controller === undefined) return;
    if (controller.flush(key)) {
      onDirtyChangeRef.current?.(key ?? currentKeyRef.current, false);
    }
  }, []);

  useEffect(() => {
    const previous = currentKeyRef.current;
    if (previous !== resetKey) {
      flushKey(previous);
      currentKeyRef.current = resetKey;
    }
  }, [resetKey, flushKey]);

  useEffect(() => {
    controllerRef.current?.rebindCommit(resetKey, onCommit);
  }, [resetKey, onCommit]);

  useEffect(() => {
    if (registry === undefined) return;
    return registry.register(resetKey, () => flushKey(resetKey));
  }, [registry, resetKey, flushKey]);

  useEffect(() => () => {
    flushKey();
  }, [flushKey]);

  const recordEdit = (nextValue: string) => {
    controllerRef.current ??= createBufferedDraftController();
    controllerRef.current.update(resetKey, nextValue, onCommit);
    setDraft({ key: resetKey, external: externalValue, value: nextValue, focused: true });
    onDirtyChange?.(resetKey, nextValue !== externalValue);
  };

  const commitOnBlur = () => {
    const controller = controllerRef.current;
    if (controller?.hasPending(resetKey)) {
      setDraft({ key: resetKey, external: externalValue, value, focused: false });
      flushKey(resetKey);
      return;
    }
    if (controller?.hasPending()) {
      flushKey();
    }
    setDraft({ key: resetKey, external: externalValue, value, focused: false });
    onDirtyChange?.(resetKey, false);
  };

  return <textarea
    disabled={disabled}
    rows={rows}
    placeholder={placeholder}
    value={value}
    onFocus={() => {
      setDraft({ key: resetKey, external: externalValue, value, focused: true });
    }}
    onChange={(event) => {
      recordEdit(event.target.value);
    }}
    onKeyDown={(event) => {
      if (!allowTabIndent || event.key !== "Tab" || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return;
      event.preventDefault();
      const target = event.currentTarget;
      const start = target.selectionStart ?? value.length;
      const end = target.selectionEnd ?? value.length;
      const nextValue = `${value.slice(0, start)}\t${value.slice(end)}`;
      recordEdit(nextValue);
      window.requestAnimationFrame?.(() => {
        target.selectionStart = start + 1;
        target.selectionEnd = start + 1;
      });
    }}
    onBlur={commitOnBlur}
  />;
}

function LazyJsonDetails({ summary, value, children }: { summary: string; value: unknown; children?: ReactNode }) {
  const [open, setOpen] = useState(false);
  const formatted = useMemo(() => open ? JSON.stringify(value, null, 2) : "", [open, value]);
  return <details onToggle={(event) => setOpen(event.currentTarget.open)}><summary>{summary}</summary>{open ? <pre>{formatted}</pre> : null}{children}</details>;
}

const WORKFLOW_FIT_VIEW_OPTIONS = { padding: 0.28, maxZoom: 1.15 } as const;
const WORKFLOW_DELETE_KEY_CODES = ["Backspace", "Delete"];

export const WorkflowBlockInspector = memo(function WorkflowBlockInspector({
  block,
  graph,
  disabled,
  run,
  models,
  projectId,
  imageCapability,
  uploadingImage,
  researchSources,
  nativeTargets = [],
  onChange,
  onDelete,
  onExpandList,
  onUploadImage,
  onClose,
  draftRegistry,
  onBufferedDirtyChange,
}: {
  block: WorkflowBlock;
  graph?: WorkflowGraphDocument;
  disabled: boolean;
  run?: WorkflowRunSnapshot;
  models: WorkflowModelRoute[];
  projectId: string;
  imageCapability: WorkflowRuntimeConfiguration["capabilities"]["imageGeneration"];
  uploadingImage: boolean;
  researchSources: WorkflowResearchSourceOption[];
  nativeTargets?: readonly WorkflowNativeTarget[];
  onChange(block: WorkflowBlock): void;
  onDelete(): void;
  onExpandList(target: WorkflowListExpansionTarget): void;
  onUploadImage(role: "source" | "mask", file: File): void;
  onClose?(): void;
  draftRegistry?: BufferedDraftRegistry;
  onBufferedDirtyChange?(key: string, dirty: boolean): void;
}) {
  const field = configField(block);
  const [loadedSourceSize, setLoadedSourceSize] = useState<{ revisionId: string; width: number; height: number }>();
  const blockRun = useMemo(() => run?.blocks.find((candidate) => candidate.blockId === block.blockId), [run, block.blockId]);
  const attempt = blockRun?.attempts.at(-1);
  const visibleOutputs = blockRun?.reusedFrom?.outputs ?? attempt?.outputs;
  const knownSourceDimensions = useMemo(() => {
    if (block.kind !== "image") return undefined;
    if (block.config.sourceRevisionId.length > 0 && loadedSourceSize?.revisionId === block.config.sourceRevisionId) {
      return { width: loadedSourceSize.width, height: loadedSourceSize.height };
    }
    if (graph === undefined || run === undefined) return undefined;
    const incomingEdge = graph.edges.find((edge) => edge.targetBlockId === block.blockId && edge.targetPortId === "image");
    if (incomingEdge === undefined) return undefined;
    const upstreamRun = run.blocks.find((candidate) => candidate.blockId === incomingEdge.sourceBlockId);
    const upstreamOutputs = upstreamRun?.reusedFrom?.outputs ?? upstreamRun?.attempts.at(-1)?.outputs;
    const upstreamImage = readWorkflowImages(upstreamOutputs?.find((output) => output.portId === incomingEdge.sourcePortId)?.context.value)[0];
    return upstreamImage === undefined ? undefined : { width: upstreamImage.width, height: upstreamImage.height };
  }, [block, graph, loadedSourceSize, run]);
  const listItems = useMemo(() => block.kind === "list"
    ? readWorkflowListItems(visibleOutputs?.find((output) => output.portId === "items")?.context.value)
    : undefined, [block.kind, visibleOutputs]);
  const tableOutput = useMemo(() => block.kind === "table"
    ? visibleOutputs?.find((output) => output.portId === "table")?.context.value
    : undefined, [block.kind, visibleOutputs]);
  const table = useMemo(() => readWorkflowTable(tableOutput), [tableOutput]);
  const deepResearchOutput = useMemo(() => block.kind === "deep-research"
    ? visibleOutputs?.find((output) => output.portId === "research")?.context.value
    : undefined, [block.kind, visibleOutputs]);
  const deepResearch = useMemo(() => readWorkflowDeepResearch(deepResearchOutput), [deepResearchOutput]);
  const deepResearchSources = useMemo(() => {
    if (deepResearch === undefined) return undefined;
    return {
      webByUrl: new Map(deepResearch.sources.web.map((candidate) => [candidate.url, candidate])),
      docById: new Map(deepResearch.sources.documents.map((candidate) => [candidate.sourceId, candidate])),
    };
  }, [deepResearch]);
  const browserOutput = useMemo(() => block.kind === "browser"
    ? visibleOutputs?.find((output) => output.portId === "browser")?.context.value
    : undefined, [block.kind, visibleOutputs]);
  const browser = useMemo(() => readWorkflowBrowser(browserOutput), [browserOutput]);
  const imageOutput = useMemo(() => block.kind === "image"
    ? visibleOutputs?.find((output) => output.portId === "image")?.context.value
    : undefined, [block.kind, visibleOutputs]);
  const images = useMemo(() => readWorkflowImages(imageOutput), [imageOutput]);
  const deliverableOutput = useMemo(() => block.kind === "export"
    ? visibleOutputs?.find((output) => output.portId === "export")?.context.value
    : undefined, [block.kind, visibleOutputs]);
  const deliverable = useMemo(() => readWorkflowDeliverable(deliverableOutput, projectId), [deliverableOutput, projectId]);
  const isHtmlSourceZip = deliverable?.format === "zip" && (deliverable.builderVersion.startsWith("canvas-html-app") || deliverable.filename.endsWith("-source.zip"));
  const isImageDeliverable = deliverable !== undefined && deliverable.builderVersion.startsWith("canvas-image-export");
  const deliverableTitle = deliverable?.nativeExportId !== undefined
    ? `${deliverable.format.toUpperCase()} saved-version export ready`
    : isImageDeliverable
      ? `${deliverable.format.toUpperCase()} image deliverable ready`
      : deliverable?.diagramDownload === "svg"
        ? "Diagram SVG ready"
        : deliverable?.diagramDownload === "png"
          ? "Diagram PNG ready"
          : deliverable?.diagramDownload === "json"
            ? "Diagram JSON ready"
            : deliverable?.format === "zip"
              ? (isHtmlSourceZip ? "Source files ready" : "React project ready")
              : deliverable?.format === "html"
                ? "HTML deliverable ready"
                : deliverable?.format === "png"
                  ? "PNG contact sheet ready"
                  : deliverable?.format === "pptx"
                    ? "Editable PowerPoint ready"
                    : deliverable?.format === "docx"
                      ? "Editable Word specification ready"
                      : deliverable?.format === "xlsx"
                        ? "Editable Excel workbook ready"
                        : "PDF document ready";
  let deliverableCountLabel: string | undefined;
  if (deliverable?.sourcePageCount !== undefined) {
    deliverableCountLabel = countLabel(deliverable.sourcePageCount, "source page");
    if (deliverable.worksheetCount !== undefined) deliverableCountLabel += ` · ${countLabel(deliverable.worksheetCount, "worksheet")}`;
  } else if (deliverable?.pageCount !== undefined) {
    deliverableCountLabel = countLabel(deliverable.pageCount, "page");
  }
  return <section className="workflow-inspector-section block-editor" aria-label="Selected workflow block">
    <header><div><small>Selected block</small><strong>{workflowBlockLabel(block.kind)}</strong></div><div className="workflow-inspector-header-actions"><button type="button" disabled={disabled} onClick={onDelete} aria-label="Delete selected block"><Trash2 size={14} /></button>{onClose === undefined ? null : <button type="button" className="workflow-inspector-close" onClick={onClose} aria-label="Close inspector"><X size={14} /></button>}</div></header>
    <label>Label<input disabled={disabled} value={block.label} onChange={(event) => onChange({ ...block, label: event.target.value })} /></label>
    {block.kind === "native-edit" ? <WorkflowNativeEditFields block={block} targets={nativeTargets} disabled={disabled} onChange={onChange} /> : null}
    {block.kind === "list" ? <>
      <label>Generation prompt<textarea disabled={disabled} rows={4} value={block.config.prompt} onChange={(event) => onChange({ ...block, config: { ...block.config, prompt: event.target.value } })} /></label>
      <label>Manual items<BufferedDelimitedTextarea key={`${block.blockId}:list-items`} resetKey={`${block.blockId}:list-items`} externalValue={block.config.items.join("\n")} disabled={disabled} rows={6} placeholder="One item per line; leave empty to generate…" registry={draftRegistry} onDirtyChange={onBufferedDirtyChange} onCommit={(raw) => onChange({
        ...block,
        config: {
          ...block.config,
          items: raw.split(/\r?\n/u).map((item) => item.trim()).filter(Boolean).slice(0, block.config.maxItems),
        },
      })} /></label>
      <label>Maximum items<input disabled={disabled} type="number" min={1} max={50} value={block.config.maxItems} onChange={(event) => {
        const maxItems = Math.max(1, Math.min(50, Number(event.target.value) || 1));
        onChange({ ...block, config: { ...block.config, maxItems, items: block.config.items.slice(0, maxItems) } });
      }} /></label>
    </> : block.kind === "table" ? <>
      <label>Table prompt<textarea disabled={disabled} rows={4} value={block.config.prompt} onChange={(event) => onChange({ ...block, config: { ...block.config, prompt: event.target.value } })} /></label>
      <label>Columns<BufferedDelimitedTextarea key={`${block.blockId}:table-columns`} resetKey={`${block.blockId}:table-columns`} externalValue={block.config.columns.join("\n")} disabled={disabled} rows={4} placeholder="One column per line; leave empty to infer…" registry={draftRegistry} onDirtyChange={onBufferedDirtyChange} onCommit={(raw) => {
        const columns = tableColumns(raw);
        onChange({
          ...block,
          config: {
            ...block.config,
            columns,
            rows: block.config.rows.map((row) => columns.map((_column, index) => row[index] ?? "")),
          },
        });
      }} /></label>
      <label>Manual rows (tab-separated)<BufferedDelimitedTextarea key={`${block.blockId}:table-rows`} resetKey={`${block.blockId}:table-rows`} externalValue={block.config.rows.map((row) => row.join("\t")).join("\n")} disabled={disabled || block.config.columns.length === 0} rows={7} placeholder={block.config.columns.length === 0 ? "Define columns first…" : "One row per line; separate cells with tabs…"} allowTabIndent registry={draftRegistry} onDirtyChange={onBufferedDirtyChange} onCommit={(raw) => onChange({
        ...block,
        config: {
          ...block.config,
          rows: tableRows(raw, block.config.columns.length, block.config.maxRows),
        },
      })} /></label>
      <label>Maximum rows<input disabled={disabled} type="number" min={1} max={50} value={block.config.maxRows} onChange={(event) => {
        const maxRows = Math.max(1, Math.min(50, Number(event.target.value) || 1));
        onChange({ ...block, config: { ...block.config, maxRows, rows: block.config.rows.slice(0, maxRows) } });
      }} /></label>
      <label className="workflow-table-toggle"><span>Web search enrichment</span><input disabled={disabled} type="checkbox" checked={block.config.webSearch} onChange={(event) => onChange({ ...block, config: { ...block.config, webSearch: event.target.checked } })} /></label>
    </> : block.kind === "deep-research" ? <>
      <label>Research instructions<textarea disabled={disabled} rows={5} value={block.config.instructions} onChange={(event) => onChange({ ...block, config: { ...block.config, instructions: event.target.value.slice(0, 8_000) } })} /></label>
      <div className="workflow-deep-models">
        <label>Planner model<select disabled={disabled} value={block.config.plannerModelId} onChange={(event) => onChange({ ...block, config: { ...block.config, plannerModelId: event.target.value } })}><option value="">Run default</option>{models.map((model) => <option key={`planner:${model.modelId}`} value={model.modelId}>{model.displayName}</option>)}</select></label>
        <label>Writer model<select disabled={disabled} value={block.config.writerModelId} onChange={(event) => onChange({ ...block, config: { ...block.config, writerModelId: event.target.value } })}><option value="">Run default</option>{models.map((model) => <option key={`writer:${model.modelId}`} value={model.modelId}>{model.displayName}</option>)}</select></label>
      </div>
      <label>Maximum research steps<input disabled={disabled} type="number" min={1} max={6} value={block.config.maxSteps} onChange={(event) => onChange({ ...block, config: { ...block.config, maxSteps: Math.max(1, Math.min(6, Number(event.target.value) || 1)) } })} /></label>
      <label className="workflow-table-toggle"><span>Live Web search</span><input disabled={disabled} type="checkbox" checked={block.config.webSearch} onChange={(event) => onChange({ ...block, config: { ...block.config, webSearch: event.target.checked } })} /></label>
      <label className="workflow-table-toggle"><span>Project document search</span><input disabled={disabled} type="checkbox" checked={block.config.documentSearch} onChange={(event) => onChange({ ...block, config: { ...block.config, documentSearch: event.target.checked } })} /></label>
      {block.config.documentSearch ? <fieldset className="workflow-deep-documents"><legend>Document scope</legend><p>{block.config.documentSourceIds.length === 0 ? "Search up to 24 relevant Project documents." : `${block.config.documentSourceIds.length} selected document${block.config.documentSourceIds.length === 1 ? "" : "s"}.`} Connected Source blocks are always included.</p>{researchSources.length === 0 ? <small>No Project documents are available.</small> : <div>{researchSources.map((source) => <label key={source.sourceId}><input disabled={disabled} type="checkbox" checked={block.config.documentSourceIds.includes(source.sourceId)} onChange={(event) => {
        const documentSourceIds = event.target.checked
          ? [...new Set([...block.config.documentSourceIds, source.sourceId])].slice(0, 24)
          : block.config.documentSourceIds.filter((sourceId) => sourceId !== source.sourceId);
        onChange({ ...block, config: { ...block.config, documentSourceIds } });
      }} /><span><strong>{source.title}</strong><small>{source.kind.replaceAll("_", " ")}</small></span></label>)}</div>}</fieldset> : null}
      <label>Allowed Web domains<BufferedDelimitedTextarea key={`${block.blockId}:deep-allowed`} resetKey={`${block.blockId}:deep-allowed`} externalValue={block.config.allowedDomains.join("\n")} disabled={disabled || !block.config.webSearch} rows={3} placeholder="One hostname per line; empty allows any…" registry={draftRegistry} onDirtyChange={onBufferedDirtyChange} onCommit={(raw) => {
        const allowedDomains = uniqueLines(raw, 100, true);
        onChange({ ...block, config: { ...block.config, allowedDomains, blockedDomains: block.config.blockedDomains.filter((domain) => !allowedDomains.includes(domain)) } });
      }} /></label>
      <label>Blocked Web domains<BufferedDelimitedTextarea key={`${block.blockId}:deep-blocked`} resetKey={`${block.blockId}:deep-blocked`} externalValue={block.config.blockedDomains.join("\n")} disabled={disabled || !block.config.webSearch} rows={3} placeholder="One hostname per line…" registry={draftRegistry} onDirtyChange={onBufferedDirtyChange} onCommit={(raw) => {
        const blockedDomains = uniqueLines(raw, 100, true);
        onChange({ ...block, config: { ...block.config, blockedDomains, allowedDomains: block.config.allowedDomains.filter((domain) => !blockedDomains.includes(domain)) } });
      }} /></label>
      <label>Research categories<BufferedDelimitedTextarea key={`${block.blockId}:deep-categories`} resetKey={`${block.blockId}:deep-categories`} externalValue={block.config.categories.join("\n")} disabled={disabled} rows={3} placeholder="One focus area per line…" registry={draftRegistry} onDirtyChange={onBufferedDirtyChange} onCommit={(raw) => onChange({ ...block, config: { ...block.config, categories: uniqueLines(raw, 8) } })} /></label>
      <div className="workflow-deep-dates"><label>From date<input disabled={disabled || !block.config.webSearch} type="date" value={block.config.startDate} onChange={(event) => onChange({ ...block, config: { ...block.config, startDate: event.target.value, endDate: block.config.endDate.length > 0 && block.config.endDate < event.target.value ? event.target.value : block.config.endDate } })} /></label><label>Through date<input disabled={disabled || !block.config.webSearch} type="date" min={block.config.startDate || undefined} value={block.config.endDate} onChange={(event) => onChange({ ...block, config: { ...block.config, endDate: event.target.value } })} /></label></div>
    </> : block.kind === "browser" ? <>
      <label>Browser instructions<textarea disabled={disabled} rows={5} value={block.config.instructions} onChange={(event) => onChange({ ...block, config: { ...block.config, instructions: event.target.value.slice(0, 8_000) } })} /></label>
      <label>Browser model<select disabled={disabled} value={block.config.modelId} onChange={(event) => onChange({ ...block, config: { ...block.config, modelId: event.target.value } })}><option value="">Run default</option>{models.map((model) => <option key={`browser:${model.modelId}`} value={model.modelId}>{model.displayName}</option>)}</select></label>
      <label>Start URL<input disabled={disabled} type="url" value={block.config.startUrl} onChange={(event) => {
        const startUrl = event.target.value.slice(0, 2_048);
        let allowedDomains = block.config.allowedDomains;
        try {
          const hostname = new URL(startUrl).hostname.toLowerCase();
          if (hostname.length > 0 && !allowedDomains.includes(hostname)) allowedDomains = [...allowedDomains, hostname].slice(0, 100);
        } catch {
          // Preserve the editable value; graph validation explains an incomplete URL before save or Run.
        }
        onChange({ ...block, config: { ...block.config, startUrl, allowedDomains } });
      }} /></label>
      <label>Allowed domains<BufferedDelimitedTextarea key={`${block.blockId}:browser-allowed`} resetKey={`${block.blockId}:browser-allowed`} externalValue={block.config.allowedDomains.join("\n")} disabled={disabled} rows={3} placeholder="One hostname per line; required…" registry={draftRegistry} onDirtyChange={onBufferedDirtyChange} onCommit={(raw) => onChange({ ...block, config: { ...block.config, allowedDomains: uniqueLines(raw, 100, true) } })} /></label>
      <label className="workflow-table-toggle"><span><strong>Read-only browsing</strong><small>Blocks form entry and non-GET/HEAD requests.</small></span><input disabled={disabled} type="checkbox" checked={block.config.readOnly} onChange={(event) => onChange({ ...block, config: { ...block.config, readOnly: event.target.checked } })} /></label>
      <fieldset className="workflow-browser-actions"><legend>Allowed UI actions</legend><div>{BROWSER_ACTION_TYPES.map((action) => <label key={action}><input disabled={disabled || action === "screenshot"} type="checkbox" checked={block.config.allowedActions.includes(action)} onChange={(event) => {
        const allowedActions = event.target.checked
          ? BROWSER_ACTION_TYPES.filter((candidate) => candidate === action || block.config.allowedActions.includes(candidate))
          : block.config.allowedActions.filter((candidate) => candidate !== action);
        onChange({ ...block, config: { ...block.config, allowedActions: [...allowedActions] } });
      }} /><span>{action.replaceAll("_", " ")}</span></label>)}</div><p>Risky targets, Enter, sensitive fields, downloads, popups, and out-of-scope navigation still stop before execution.</p></fieldset>
      <div className="workflow-browser-budgets"><label>Maximum steps<input disabled={disabled} type="number" min={1} max={30} value={block.config.maxSteps} onChange={(event) => onChange({ ...block, config: { ...block.config, maxSteps: Math.max(1, Math.min(30, Number(event.target.value) || 1)) } })} /></label><label>Timeout (seconds)<input disabled={disabled} type="number" min={10} max={300} value={block.config.timeoutSeconds} onChange={(event) => onChange({ ...block, config: { ...block.config, timeoutSeconds: Math.max(10, Math.min(300, Number(event.target.value) || 10)) } })} /></label></div>
      <div className="workflow-browser-budgets"><label>Screenshot budget (MB)<input disabled={disabled} type="number" min={0.05} max={5} step={0.05} value={block.config.maxScreenshotBytes / 1_000_000} onChange={(event) => {
        const maxScreenshotBytes = Math.max(50_000, Math.min(5_000_000, Math.round((Number(event.target.value) || 0.05) * 1_000_000)));
        onChange({ ...block, config: { ...block.config, maxScreenshotBytes, maxTotalBytes: Math.max(block.config.maxTotalBytes, maxScreenshotBytes) } });
      }} /></label><label>Total image budget (MB)<input disabled={disabled} type="number" min={Math.max(0.1, block.config.maxScreenshotBytes / 1_000_000)} max={50} step={0.1} value={block.config.maxTotalBytes / 1_000_000} onChange={(event) => onChange({ ...block, config: { ...block.config, maxTotalBytes: Math.max(block.config.maxScreenshotBytes, Math.min(50_000_000, Math.round((Number(event.target.value) || 0.1) * 1_000_000))) } })} /></label></div>
    </> : block.kind === "image" ? <>
      <div className={`workflow-image-capability${imageCapability.enabled ? " enabled" : ""}`}><ImageIcon size={14} /><div><strong>{imageCapability.enabled ? "Image generation ready" : "Local image editing"}</strong><small>{imageCapability.enabled ? imageCapability.modelId ?? "Configured provider" : "Generation is unavailable; uploads, crop, adjustments, and local expansion still work."}</small></div></div>
      <div className="workflow-image-mode" role="group" aria-label="Image operation mode"><button type="button" className={block.config.mode === "generate" ? "active" : ""} disabled={disabled || !imageCapability.enabled} onClick={() => onChange({ ...block, config: { ...block.config, mode: "generate", sourceRevisionId: "", maskRevisionId: "" } })}><Sparkles size={13} />Generate</button><button type="button" className={block.config.mode === "edit" ? "active" : ""} disabled={disabled} onClick={() => onChange({ ...block, config: { ...block.config, mode: "edit", prompt: block.config.prompt === DEFAULT_WORKFLOW_IMAGE_PROMPT ? "" : block.config.prompt } })}><SlidersHorizontal size={13} />Edit</button></div>
      <label>{block.config.mode === "generate" ? "Generation prompt" : "Edit prompt (optional)"}<textarea disabled={disabled} rows={5} placeholder={block.config.mode === "generate" ? "Describe the image, composition, lighting, and visual style…" : "Leave blank for deterministic local edits, or describe a model-powered replacement/inpaint…"} value={block.config.prompt} onChange={(event) => onChange({ ...block, config: { ...block.config, prompt: event.target.value.slice(0, 8_000) } })} /></label>
      {block.config.mode === "edit" ? <>
        <ImageUploadControl label="Source image" projectId={projectId} revisionId={block.config.sourceRevisionId} disabled={disabled} busy={uploadingImage} onUpload={(file) => onUploadImage("source", file)} onClear={() => onChange({ ...block, config: { ...block.config, sourceRevisionId: "", maskRevisionId: "" } })} onDimensions={({ width, height }) => setLoadedSourceSize({ revisionId: block.config.sourceRevisionId, width, height })} />
        {block.config.sourceRevisionId.length === 0 ? <p className="workflow-image-hint">Upload a source revision or connect another Image block to the image input.</p> : null}
        <ImageUploadControl label="Inpaint mask" projectId={projectId} revisionId={block.config.maskRevisionId} disabled={disabled} busy={uploadingImage} onUpload={(file) => onUploadImage("mask", file)} onClear={() => onChange({ ...block, config: { ...block.config, maskRevisionId: "" } })} />
      </> : null}
      <fieldset className="workflow-image-section"><legend>Provider output</legend><div className="workflow-image-options"><label>Canvas size<select disabled={disabled || (block.config.mode === "edit" && block.config.prompt.trim().length === 0)} value={block.config.size} onChange={(event) => onChange({ ...block, config: { ...block.config, size: event.target.value as typeof block.config.size } })}><option value="1024x1024">Square · 1024</option><option value="1536x1024">Landscape · 1536 × 1024</option><option value="1024x1536">Portrait · 1024 × 1536</option></select></label><label>Quality<select disabled={disabled || (block.config.mode === "edit" && block.config.prompt.trim().length === 0)} value={block.config.quality} onChange={(event) => onChange({ ...block, config: { ...block.config, quality: event.target.value as typeof block.config.quality } })}><option value="low">Low · fastest</option><option value="medium">Medium</option><option value="high">High · detailed</option></select></label><label>Format<select disabled={disabled || (block.config.mode === "edit" && block.config.prompt.trim().length === 0)} value={block.config.format} onChange={(event) => onChange({ ...block, config: { ...block.config, format: event.target.value as typeof block.config.format } })}><option value="png">PNG</option><option value="jpeg">JPEG</option><option value="webp">WebP</option></select></label></div></fieldset>
      <fieldset className="workflow-image-section"><legend><Crop size={12} />Crop</legend><label className="workflow-table-toggle"><span><strong>Crop source</strong><small>Pixel coordinates are checked against the materialized source.</small></span><input disabled={disabled} type="checkbox" checked={block.config.crop.enabled} onChange={(event) => {
        const fallback = imageSize(block.config.size);
        const bounds = knownSourceDimensions ?? fallback;
        const maxX = Math.max(0, bounds.width - 1);
        const maxY = Math.max(0, bounds.height - 1);
        const nextX = knownSourceDimensions === undefined ? block.config.crop.x : Math.min(block.config.crop.x, maxX);
        const nextY = knownSourceDimensions === undefined ? block.config.crop.y : Math.min(block.config.crop.y, maxY);
        const rawWidth = block.config.crop.width || bounds.width;
        const rawHeight = block.config.crop.height || bounds.height;
        const nextWidth = knownSourceDimensions === undefined ? rawWidth : Math.max(1, Math.min(rawWidth, bounds.width - nextX));
        const nextHeight = knownSourceDimensions === undefined ? rawHeight : Math.max(1, Math.min(rawHeight, bounds.height - nextY));
        onChange({ ...block, config: { ...block.config, crop: { ...block.config.crop, enabled: event.target.checked, x: nextX, y: nextY, width: nextWidth, height: nextHeight } } });
      }} /></label>{block.config.crop.enabled ? <div className="workflow-image-grid">{(["x", "y", "width", "height"] as const).map((fieldName) => <label key={fieldName}>{fieldName}<input disabled={disabled} type="number" min={fieldName === "width" || fieldName === "height" ? 1 : 0} max={3840} value={block.config.crop[fieldName]} onChange={(event) => onChange({ ...block, config: { ...block.config, crop: { ...block.config.crop, [fieldName]: boundedInput(event.target.value, fieldName === "width" || fieldName === "height" ? 1 : 0, 3840) } } })} /></label>)}</div> : null}</fieldset>
      <fieldset className="workflow-image-section"><legend><SlidersHorizontal size={12} />Adjustments</legend><div className="workflow-image-sliders">{(["brightness", "contrast", "saturation", "blur"] as const).map((name) => {
        const maximum = name === "blur" ? 50 : 1;
        const minimum = name === "blur" ? 0 : -1;
        const step = name === "blur" ? .5 : .05;
        return <label key={name}><span><strong>{name}</strong><output>{block.config.adjustments[name].toFixed(name === "blur" ? 1 : 2)}</output></span><input aria-label={name} disabled={disabled} type="range" min={minimum} max={maximum} step={step} value={block.config.adjustments[name]} onChange={(event) => onChange({ ...block, config: { ...block.config, adjustments: { ...block.config.adjustments, [name]: boundedInput(event.target.value, minimum, maximum) } } })} /></label>;
      })}</div><button className="workflow-image-reset" type="button" disabled={disabled || Object.values(block.config.adjustments).every((value) => value === 0)} onClick={() => onChange({ ...block, config: { ...block.config, adjustments: { brightness: 0, contrast: 0, saturation: 0, blur: 0 } } })}>Reset adjustments</button></fieldset>
      <fieldset className="workflow-image-section"><legend><Expand size={12} />Expand</legend><label className="workflow-table-toggle"><span><strong>Expand canvas</strong><small>Add space around the source without changing the board element.</small></span><input disabled={disabled} type="checkbox" checked={block.config.expand.enabled} onChange={(event) => onChange({ ...block, config: { ...block.config, expand: { ...block.config.expand, enabled: event.target.checked, right: event.target.checked && block.config.expand.top + block.config.expand.right + block.config.expand.bottom + block.config.expand.left === 0 ? 256 : block.config.expand.right } } })} /></label>{block.config.expand.enabled ? <><div className="workflow-image-grid">{(["top", "right", "bottom", "left"] as const).map((edge) => <label key={edge}>{edge}<input disabled={disabled} type="number" min={0} max={2048} value={block.config.expand[edge]} onChange={(event) => onChange({ ...block, config: { ...block.config, expand: { ...block.config.expand, [edge]: boundedInput(event.target.value, 0, 2048) } } })} /></label>)}</div><label>Fill mode<select disabled={disabled} value={block.config.expand.fillMode} onChange={(event) => onChange({ ...block, config: { ...block.config, expand: { ...block.config.expand, fillMode: event.target.value as typeof block.config.expand.fillMode } } })}><option value="edge">Extend edge</option><option value="transparent">Transparent</option><option value="generate" disabled={!imageCapability.enabled}>Generative fill{imageCapability.enabled ? "" : " · unavailable"}</option></select></label>{block.config.expand.fillMode === "generate" ? <label>Generative fill prompt<textarea disabled={disabled} rows={3} value={block.config.expand.prompt} onChange={(event) => onChange({ ...block, config: { ...block.config, expand: { ...block.config.expand, prompt: event.target.value.slice(0, 4_000) } } })} /></label> : null}</> : null}</fieldset>
    </> : block.kind === "native-edit" ? null : field === undefined ? <label>Export format<select disabled={disabled} value={block.kind === "export" ? block.config.format : "html"} onChange={(event) => {
      if (block.kind === "export") onChange({ ...block, config: { format: event.target.value as typeof block.config.format } });
    }}><option value="html">HTML · self-contained</option><option value="zip">Source ZIP</option><option value="pptx">PowerPoint · editable</option><option value="docx">Word · editable specification</option><option value="xlsx">Excel · formula-bearing workbook</option><option value="pdf">PDF · all pages</option><option value="png">PNG · page / view / contact sheet</option><option value="jpeg">JPEG · Poster page</option><option value="poster">Poster source package</option><option value="glb">GLB · Scene model</option><option value="stl">STL · Scene mesh in mm, Z-up</option><option value="scene">Scene source package</option><option value="json">JSON</option><option value="svg">SVG</option></select></label> : block.kind === "source" ? <label>{field.label}<BufferedDelimitedTextarea key={`${block.blockId}:source-refs`} resetKey={`${block.blockId}:source-refs`} externalValue={field.value} disabled={disabled} rows={5} registry={draftRegistry} onDirtyChange={onBufferedDirtyChange} onCommit={(raw) => onChange(withConfigValue(block, raw))} /></label> : <label>{field.label}<textarea disabled={disabled} rows={5} value={field.value} onChange={(event) => onChange(withConfigValue(block, event.target.value))} /></label>}
    {block.kind === "export" && <><p className="workflow-image-hint">Poster / Scene exports use the input’s fixed saved revision. Defaults: first Poster page, all pages for PDF (up to 20), or the saved default Scene view. Unsaved editor changes are excluded.</p>{block.config.nativeOptions !== undefined && <LazyJsonDetails summary="Saved native export options" value={block.config.nativeOptions}><button type="button" disabled={disabled} onClick={() => onChange({ ...block, config: { format: block.config.format } })}>Use saved-version defaults</button></LazyJsonDetails>}</>}
    {block.kind === "prototype" ? <label>App output<select aria-label="Workflow App output" disabled={disabled} value={block.config.purpose ?? "prototype"} onChange={(event) => onChange({ ...block, config: { ...block.config, purpose: event.target.value as "design" | "prototype" } })}><option value="prototype">Prototype</option><option value="design">Design</option></select></label> : null}
    {blockRun === undefined ? null : <div className={`workflow-block-result status-${blockRun.status}`}><strong>{blockRun.status}</strong><span>{blockRun.reusedFrom === undefined ? attempt === undefined ? "Not attempted" : `Attempt ${attempt.attemptNumber}` : `Reused from #${blockRun.reusedFrom.sourceRunId.slice(-6)}`}</span>{attempt?.error === undefined ? null : <p>{attempt.error.message}</p>}{visibleOutputs?.map((output) => <LazyJsonDetails key={output.portId} summary={`${output.portId} · ${output.context.kind}`} value={output.context.value} />)}</div>}
    {deliverable === undefined ? null : <div className="workflow-deliverable"><header><div><span><PanelTop size={14} /></span><div><strong>{deliverableTitle}</strong><small>{deliverable.filename} · {(deliverable.sizeBytes / 1_000).toFixed(1)} KB{deliverableCountLabel === undefined ? "" : ` · ${deliverableCountLabel}`}</small></div></div><div>{deliverable.previewUrl === undefined ? null : <a href={deliverable.previewUrl} target="_blank" rel="noopener noreferrer"><Expand size={12} />Preview</a>}{deliverable.diagramDownload === "svg" || deliverable.diagramDownload === "png" ? <DiagramRevisionDownload url={deliverable.downloadUrl} format={deliverable.diagramDownload}><Download size={12} />Download</DiagramRevisionDownload> : <a href={deliverable.downloadUrl} download={deliverable.filename}><Download size={12} />Download</a>}</div></header>{deliverable.previewUrl !== undefined ? <div className="workflow-deliverable-preview">{isImageDeliverable ? <img src={deliverable.previewUrl} alt={`${block.label} preview`} width={deliverable.widthPx} height={deliverable.heightPx} loading="lazy" decoding="async" /> : <iframe src={deliverable.previewUrl} title={`${block.label} preview`} sandbox="allow-scripts allow-forms" referrerPolicy="no-referrer" />}</div> : deliverable.diagramDownload === "svg" || deliverable.diagramDownload === "png" ? <DiagramDeliverablePreview url={deliverable.downloadUrl} format={deliverable.diagramDownload} alt={`${block.label} preview`} /> : <p>Generated from the fixed revision below. Visual review has not been performed.</p>}<footer><span>{deliverable.builderVersion}</span><code title={deliverable.contentHash}>{deliverable.contentHash.slice(0, 21)}…</code></footer><details><summary>Provenance</summary><dl><div><dt>Artifact</dt><dd>{deliverable.artifactId}</dd></div><div><dt>Revision</dt><dd>{deliverable.revisionId}</dd></div>{deliverable.widthPx === undefined || deliverable.heightPx === undefined ? null : <div><dt>{deliverable.format === "png" || deliverable.format === "pdf" || deliverable.format === "svg" || isImageDeliverable ? "Rendered" : "Source canvas"}</dt><dd>{deliverable.widthPx} × {deliverable.heightPx} px</dd></div>}<div><dt>Source hash</dt><dd>{deliverable.sourceContentHash}</dd></div><div><dt>Output hash</dt><dd>{deliverable.contentHash}</dd></div>{deliverable.nativeExportId === undefined ? null : <><div><dt>Export job</dt><dd>{deliverable.nativeExportId}</dd></div><div><dt>Resource manifest</dt><dd>{deliverable.resourceManifestHash}</dd></div><div><dt>Options hash</dt><dd>{deliverable.optionsHash}</dd></div></>}</dl></details></div>}
    {listItems === undefined ? null : <div className="workflow-list-expand"><p>{listItems.length} durable item{listItems.length === 1 ? " is" : "s are"} ready to materialize as editable flows.</p><div><button type="button" disabled={disabled} onClick={() => onExpandList("prompt")}><MessageSquareText size={13} />Expand to prompts</button><button type="button" disabled={disabled} onClick={() => onExpandList("research")}><Search size={13} />Expand to research</button></div></div>}
    {table === undefined ? null : <div className="workflow-table-output"><header><div><strong>{table.rows.length} row{table.rows.length === 1 ? "" : "s"}</strong><span>{table.columns.length} column{table.columns.length === 1 ? "" : "s"}{table.webSearchUsed ? " · Web enriched" : ""}</span></div><button type="button" onClick={() => downloadTable(block, tableOutput)}><Download size={13} />CSV</button></header><div className="workflow-table-scroll"><table><thead><tr>{table.columns.map((column) => <th key={column.columnId}>{column.label}</th>)}</tr></thead><tbody>{table.rows.map((row) => <tr key={row.rowId}>{row.values.map((value, index) => <td key={table.columns[index]!.columnId}>{value}</td>)}</tr>)}</tbody></table></div>{table.sources.length === 0 ? null : <ul>{table.sources.map((source) => <li key={source.url}><a href={source.url} target="_blank" rel="noopener noreferrer">{source.title}</a></li>)}</ul>}</div>}
    {deepResearch === undefined ? null : <div className="workflow-deep-output"><header><div><strong>{deepResearch.report.title}</strong><span>{deepResearch.plan.steps.length} step{deepResearch.plan.steps.length === 1 ? "" : "s"} · {deepResearch.mode}{deepResearch.webSearchUsed ? " · Web" : ""}{deepResearch.documentSearchUsed ? " · docs" : ""}</span></div><button type="button" onClick={() => downloadDeepResearch(block, deepResearchOutput)}><Download size={13} />Markdown</button></header><p>{deepResearch.report.executiveSummary}</p><details><summary>Research plan</summary><ol>{deepResearch.plan.steps.map((step, index) => <li key={step.stepId}><strong>{step.question}</strong><span>{deepResearch.steps[index]?.summary}</span></li>)}</ol></details>{deepResearch.report.sections.map((section, index) => <details key={`${index}:${section.heading}`} open={index === 0}><summary>{section.heading}</summary><p>{section.body}</p>{section.sourceUrls.length === 0 && section.sourceRefs.length === 0 ? null : <ul>{section.sourceUrls.map((url) => { const source = deepResearchSources?.webByUrl.get(url); return <li key={url}><a href={url} target="_blank" rel="noopener noreferrer">{source?.title ?? url}</a></li>; })}{section.sourceRefs.map((sourceId) => { const source = deepResearchSources?.docById.get(sourceId); return <li key={sourceId}><span>{source?.title ?? sourceId}</span></li>; })}</ul>}</details>)}{deepResearch.report.limitations.length === 0 ? null : <details><summary>Limitations</summary><ul>{deepResearch.report.limitations.map((limitation) => <li key={limitation}>{limitation}</li>)}</ul></details>}<footer>{deepResearch.sources.web.length} Web source{deepResearch.sources.web.length === 1 ? "" : "s"} · {deepResearch.sources.documents.length} document{deepResearch.sources.documents.length === 1 ? "" : "s"}<span>Planner {deepResearch.plannerModelId} · Writer {deepResearch.writerModelId}</span></footer></div>}
    {browser === undefined ? null : <div className={`workflow-browser-output status-${browser.status}`}><header><div><span><Globe2 size={14} /></span><div><strong>{browser.title || "Browser result"}</strong><a href={browser.finalUrl} target="_blank" rel="noopener noreferrer">{browser.finalUrl}</a></div></div><em>{browser.status.replaceAll("_", " ")}</em></header><p>{browser.summary}</p>{browser.pendingAction === undefined ? null : <div className="workflow-browser-confirmation" role="alert"><AlertTriangle size={14} /><div><strong>Action not executed</strong><span>{browser.pendingAction.reason}</span><small>{browser.pendingAction.type.replaceAll("_", " ")} · {browser.pendingAction.target}</small></div></div>}<div className="workflow-browser-stats"><span>{browser.stepsExecuted}/{countLabel(browser.maxSteps, "step")}</span><span>{countLabel(browser.audit.length, "audit event")}</span><span>{(browser.totalBytes / 1_000_000).toFixed(2)} MB images</span><span>{browser.readOnly ? "Read-only" : "Interactive"}</span></div>{browser.visitedUrls.length === 0 ? null : <details><summary>Visited pages ({browser.visitedUrls.length})</summary><ul>{browser.visitedUrls.map((url) => <li key={url}><a href={url} target="_blank" rel="noopener noreferrer">{url}</a></li>)}</ul></details>}<details open={browser.status === "confirmation_required"}><summary>Execution audit ({browser.audit.length})</summary><ol>{browser.audit.slice(-50).reverse().map((event) => <li key={event.sequence} className={`status-${event.status}`}><i /><div><strong>{event.action.replaceAll("_", " ")} · {event.status.replaceAll("_", " ")}</strong><span>{event.detail}</span><small>#{event.sequence} · {event.durationMs} ms · {new Date(event.at).toLocaleTimeString()}</small></div></li>)}</ol></details><footer><span>{browser.mode} · {browser.modelId}</span><code title={browser.finalScreenshot.sha256}>{browser.finalScreenshot.sha256.slice(0, 22)}…</code></footer></div>}
    {images.length === 0 ? null : <div className="workflow-image-results"><header><div><strong>{images.length} image{images.length === 1 ? "" : "s"} ready</strong><span>Durable revisions · protected content URLs</span></div></header><div>{images.map((image, index) => <article key={image.revisionId} className="workflow-image-result"><div className="workflow-image-preview"><img src={image.contentUrl} alt={`${block.label} result ${index + 1}`} width={image.width} height={image.height} loading="lazy" decoding="async" /><span>{image.providerId === "canvas-image-recipe" ? "Local edit" : image.mode}</span></div><header><div><strong>{image.width} × {image.height}</strong><small>{image.mediaType.replace("image/", "")} · {(image.sizeBytes / 1_000_000).toFixed(2)} MB · revision {image.revisionNumber}</small></div><a href={image.contentUrl} download={imageDownloadName(block, image.mediaType, index)}><Download size={13} />Download</a></header><p>{(image.revisedPrompt ?? image.prompt) || "Local image recipe"}</p><footer><span>{image.providerId}</span><code title={image.contentHash}>{image.contentHash.slice(0, 19)}…</code></footer><LazyJsonDetails summary="Recipe and provenance" value={{ recipe: image.recipe, provenance: image.provenance, requestId: image.requestId }} /></article>)}</div></div>}
  </section>;
});

function eventLabel(event: WorkflowRunEvent, blockLabels: ReadonlyMap<string, string>): string {
  if (event.type === "block_started") return `${blockLabels.get(event.blockId) ?? event.blockId} started`;
  if (event.type === "block_succeeded") return `${blockLabels.get(event.blockId) ?? event.blockId} succeeded`;
  if (event.type === "block_failed") return `${blockLabels.get(event.blockId) ?? event.blockId} failed`;
  return event.type.replaceAll("_", " ");
}

const RunPanel = memo(function RunPanel({
  run,
  events,
  blockLabels,
  busy,
  selectedBlockId,
  models,
  runFamily,
  comparison,
  recoveryStatus,
  mutationDisabled = false,
  onCancel,
  onRetry,
  onRerun,
  onVariants,
  onSelectBranch,
  onCompare,
  onDecide,
}: {
  run?: WorkflowRunSnapshot;
  events: WorkflowRunEvent[];
  blockLabels: ReadonlyMap<string, string>;
  busy?: WorkflowBusy;
  selectedBlockId?: string;
  models: WorkflowModelRoute[];
  runFamily: WorkflowRunSnapshot[];
  comparison?: WorkflowBranchComparison;
  recoveryStatus?: "loading" | "failed";
  mutationDisabled?: boolean;
  onCancel(): void;
  onRetry(): void;
  onRerun(mode: "local" | "downstream"): void;
  onVariants(): void;
  onSelectBranch(run: WorkflowRunSnapshot): void;
  onCompare(): void;
  onDecide(decision: "promote" | "discard"): void;
}) {
  return <section className="workflow-inspector-section run-panel" aria-label="Workflow run status">
    <header><div><small>Latest run</small><strong>{run?.status ?? (recoveryStatus === "loading" ? "Loading previous run" : recoveryStatus === "failed" ? "Unconfirmed" : "Not started")}</strong></div>{run === undefined ? null : <span>#{run.run.runId.slice(-6)}</span>}</header>
    {run === undefined ? <p>{recoveryStatus === undefined ? "Save a runnable graph, then start it to see live block status and durable events." : "The previous run status has not been confirmed."}</p> : <>
      <div className="run-progress"><i style={{ width: `${run.blocks.length === 0 ? 0 : (run.blocks.filter((block) => block.status === "succeeded").length / run.blocks.length) * 100}%` }} /></div>
      <div className="run-counts"><span>{run.blocks.filter((block) => block.status === "succeeded").length}/{run.blocks.length} complete</span><span>{countLabel(run.highWaterSequence, "event")}</span></div>
      {activeRun(run) ? <button type="button" disabled={mutationDisabled || busy !== undefined} onClick={onCancel}><CircleStop size={13} />Cancel run</button> : null}
      {run.status === "failed" || run.status === "cancelled" ? <button type="button" disabled={mutationDisabled || busy !== undefined} onClick={onRetry}><RefreshCcw size={13} />Retry as new run</button> : null}
      {run.status === "succeeded" && selectedBlockId !== undefined ? <div className="workflow-branch-actions">
        <button type="button" disabled={mutationDisabled || busy !== undefined} onClick={() => onRerun("local")}><RefreshCcw size={13} />Rerun block</button>
        <button type="button" disabled={mutationDisabled || busy !== undefined} onClick={() => onRerun("downstream")}><GitBranch size={13} />Branch downstream</button>
        <button type="button" title={models.length < 2 ? "Configure at least two enabled Workflow models" : "Create independent branches from two model routes"} disabled={mutationDisabled || busy !== undefined || models.length < 2} onClick={onVariants}><Sparkles size={13} />Cross-model variants</button>
      </div> : null}
      {run.run.branch === undefined ? null : <div className="workflow-branch-summary">
        <span>{run.run.branch.rerunMode} branch</span>
        <strong>{run.run.branch.modelRoute?.displayName ?? "Default model"}</strong>
        <small>base #{run.run.branch.baseRunId.slice(-6)} · root {blockLabels.get(run.run.branch.rootBlockId) ?? run.run.branch.rootBlockId}</small>
        <div><button type="button" disabled={busy !== undefined} onClick={onCompare}><GitCompareArrows size={13} />Compare</button><button type="button" disabled={mutationDisabled || busy !== undefined || run.status !== "succeeded" || comparison?.decision !== undefined} onClick={() => onDecide("promote")}><Check size={13} />Promote</button><button type="button" disabled={mutationDisabled || busy !== undefined || activeRun(run) || comparison?.decision !== undefined} onClick={() => onDecide("discard")}><Trash2 size={13} />Discard</button></div>
      </div>}
    </>}
    {runFamily.length <= 1 ? null : <div className="workflow-variant-list">{runFamily.map((member) => <button type="button" key={member.run.runId} disabled={busy !== undefined} className={member.run.runId === run?.run.runId ? "active" : ""} onClick={() => onSelectBranch(member)}><span>{member.run.branch?.modelRoute?.displayName ?? member.run.branch?.rerunMode ?? "Base run"}</span><strong>{member.status}</strong><small>#{member.run.runId.slice(-6)}</small></button>)}</div>}
    {comparison === undefined ? null : <div className="workflow-comparison"><header><strong>Branch comparison</strong><span>{comparison.decision?.decision ?? `${comparison.blocks.filter((block) => block.outcome === "changed").length} changed`}</span></header>{comparison.blocks.map((block) => <div key={block.blockId}><span>{blockLabels.get(block.blockId) ?? block.blockId}</span><em className={`outcome-${block.outcome}`}>{block.outcome}</em></div>)}</div>}
    {events.length === 0 ? null : <ol className="workflow-events">{events.slice(-12).reverse().map((event) => <li key={event.eventId}><i /><div><strong>{eventLabel(event, blockLabels)}</strong><small>sequence {event.sequence}</small></div></li>)}</ol>}
  </section>;
});

const WEEKDAYS = [
  [1, "Mon"], [2, "Tue"], [3, "Wed"], [4, "Thu"], [5, "Fri"], [6, "Sat"], [7, "Sun"],
] as const;

const INTERVAL_UNIT_MINUTES = { minutes: 1, hours: 60, days: 1_440 } as const;
type IntervalUnit = keyof typeof INTERVAL_UNIT_MINUTES;

function isIntervalUnit(value: string): value is IntervalUnit {
  return value === "minutes" || value === "hours" || value === "days";
}
const OCCURRENCE_FORMATTER = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

function localDateTimeValue(value: Date): string {
  const local = new Date(value.getTime() - value.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 16);
}

function cadenceLabel(schedule: WorkflowSchedule): string {
  if (schedule.cadence.kind === "daily") return `Daily at ${schedule.cadence.timeOfDay} · ${schedule.cadence.timeZone}`;
  if (schedule.cadence.kind === "weekly") {
    const days = schedule.cadence.daysOfWeek.map((day) => WEEKDAYS.find(([value]) => value === day)?.[1] ?? day).join(", ");
    return `${days} at ${schedule.cadence.timeOfDay} · ${schedule.cadence.timeZone}`;
  }
  const minutes = schedule.cadence.intervalMinutes;
  if (minutes % 1_440 === 0) return `Every ${minutes / 1_440} day${minutes === 1_440 ? "" : "s"}`;
  if (minutes % 60 === 0) return `Every ${minutes / 60} hour${minutes === 60 ? "" : "s"}`;
  return `Every ${minutes} minutes`;
}

function occurrenceLabel(value: string): string {
  return OCCURRENCE_FORMATTER.format(new Date(value));
}

export function WorkflowSchedulePanel({
  projectId,
  graph,
  api,
  visible = true,
  readOnly,
  runIssue,
  creating,
  onCreate,
  onClose,
}: {
  projectId: string;
  graph?: WorkflowGraphDocument;
  api: WorkflowApi;
  visible?: boolean;
  readOnly: boolean;
  runIssue?: string;
  creating: boolean;
  onCreate(input: CreateWorkflowScheduleInput): Promise<WorkflowSchedule>;
  onClose(): void;
}) {
  const [schedules, setSchedules] = useState<WorkflowSchedule[]>([]);
  const [loading, setLoading] = useState(true);
  const [operation, setOperation] = useState<string>();
  const [operationError, setOperationError] = useState<string>();
  const [refreshError, setRefreshError] = useState<string>();
  const operationRevision = useRef(0);
  const [pollRevision, setPollRevision] = useState(0);
  const [history, setHistory] = useState<{ scheduleId: string; triggers: WorkflowScheduleTrigger[] }>();
  const [name, setName] = useState("Recurring workflow");
  const [kind, setKind] = useState<"daily" | "weekly" | "custom">("daily");
  const [timeOfDay, setTimeOfDay] = useState("09:00");
  const [timeZone, setTimeZone] = useState(() => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC");
  const [daysOfWeek, setDaysOfWeek] = useState<number[]>([1]);
  const [intervalValue, setIntervalValue] = useState(24);
  const [intervalUnit, setIntervalUnit] = useState<IntervalUnit>("hours");
  const [startsAt, setStartsAt] = useState(() => localDateTimeValue(new Date(Date.now() + 60 * 60 * 1_000)));
  const graphId = graph?.graphId;

  useEffect(() => {
    if (!visible) return;
    let disposed = false;
    let inFlight = false;
    let timer: number | undefined;
    let failures = 0;
    const outdated = () => disposed || operationRevision.current !== pollRevision;

    const schedule = (delayMs: number) => {
      if (outdated() || document.hidden) return;
      if (timer !== undefined) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = undefined;
        void load();
      }, delayMs);
    };

    const load = async (): Promise<void> => {
      if (outdated() || inFlight) return;
      if (graphId === undefined) {
        setSchedules([]);
        setLoading(false);
        return;
      }
      inFlight = true;
      try {
        const loaded = await api.listSchedules(projectId, graphId);
        if (outdated()) return;
        failures = 0;
        setSchedules(loaded);
        setRefreshError(undefined);
        schedule(15_000);
      } catch (reason) {
        if (outdated()) return;
        setRefreshError(errorMessage(reason));
        schedule(Math.min(15_000 * 2 ** failures++, 120_000));
      } finally {
        inFlight = false;
        if (!outdated()) setLoading(false);
      }
    };

    const onVisibility = () => {
      if (disposed) return;
      if (document.hidden) {
        if (timer !== undefined) {
          window.clearTimeout(timer);
          timer = undefined;
        }
      } else if (!inFlight && timer === undefined) {
        void load();
      }
    };

    if (!document.hidden) {
      if (pollRevision === 0) void load();
      else schedule(15_000);
    }
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      disposed = true;
      if (timer !== undefined) window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [api, graphId, pollRevision, projectId, visible]);

  const perform = async (name: string, action: () => Promise<void>): Promise<void> => {
    const revision = ++operationRevision.current;
    setOperation(name);
    setOperationError(undefined);
    try {
      await action();
    } catch (reason) {
      setOperationError(errorMessage(reason));
    } finally {
      setOperation(undefined);
      setPollRevision(revision);
    }
  };

  const create = () => perform("create", async () => {
    if (graph === undefined) return;
    const cadence = kind === "custom"
      ? { kind, intervalMinutes: intervalValue * INTERVAL_UNIT_MINUTES[intervalUnit], startsAt: new Date(startsAt).toISOString() } as const
      : kind === "weekly"
        ? { kind, daysOfWeek: [...daysOfWeek].sort((left, right) => left - right), timeOfDay, timeZone } as const
        : { kind, timeOfDay, timeZone } as const;
    const created = await onCreate({
      name: name.trim(),
      cadence,
      idempotencyKey: nextClientId("workflow-schedule"),
    });
    setSchedules((current) => [created, ...current.filter((item) => item.scheduleId !== created.scheduleId)]);
    setName("Recurring workflow");
  });

  const changeStatus = (schedule: WorkflowSchedule) => perform(schedule.scheduleId, async () => {
    const updated = schedule.status === "active"
      ? await api.pauseSchedule(projectId, schedule.scheduleId)
      : await api.resumeSchedule(projectId, schedule.scheduleId);
    setSchedules((current) => current.map((item) => item.scheduleId === updated.scheduleId ? updated : item));
  });

  const showHistory = (schedule: WorkflowSchedule) => perform(`history:${schedule.scheduleId}`, async () => {
    const loaded = await api.listScheduleTriggers(projectId, schedule.scheduleId);
    setHistory({ scheduleId: schedule.scheduleId, triggers: loaded.triggers });
    setSchedules((current) => current.map((item) => item.scheduleId === loaded.schedule.scheduleId ? loaded.schedule : item));
  });

  const intervalMinutes = intervalValue * INTERVAL_UNIT_MINUTES[intervalUnit];
  const invalidCustom = !Number.isSafeInteger(intervalValue) || intervalValue < 1
    || !Number.isSafeInteger(intervalMinutes) || intervalMinutes < 60 || intervalMinutes > 43_200
    || !Number.isFinite(Date.parse(startsAt));
  const createDisabled = readOnly || graph === undefined || runIssue !== undefined || loading || creating || operation !== undefined
    || name.trim().length === 0 || (kind === "weekly" && daysOfWeek.length === 0) || (kind === "custom" && invalidCustom);
  const hasList = schedules.length > 0 || (!loading && refreshError === undefined);

  return <aside className="workflow-schedule-panel" role="dialog" aria-labelledby="workflow-schedule-title" aria-modal="false">
    <header><div><small>Automation</small><h2 id="workflow-schedule-title">Scheduled Runs</h2></div><button type="button" onClick={onClose} aria-label="Close schedules"><X size={15} /></button></header>
    <section className="workflow-schedule-create">
      <label>Name<input name="schedule-name" autoComplete="off" value={name} maxLength={80} disabled={readOnly || operation !== undefined} onChange={(event) => setName(event.target.value)} /></label>
      <div className="workflow-schedule-kinds" role="group" aria-label="Schedule cadence">
        {(["daily", "weekly", "custom"] as const).map((value) => <button type="button" key={value} className={kind === value ? "active" : ""} disabled={readOnly || operation !== undefined} aria-pressed={kind === value} onClick={() => setKind(value)}>{value.charAt(0).toUpperCase() + value.slice(1)}</button>)}
      </div>
      {kind === "custom" ? <div className="workflow-schedule-fields custom"><label>Every<div className="workflow-schedule-interval"><input name="schedule-interval" autoComplete="off" inputMode="numeric" type="number" min={intervalUnit === "minutes" ? 60 : 1} max={intervalUnit === "minutes" ? 43_200 : intervalUnit === "hours" ? 720 : 30} value={intervalValue} disabled={readOnly || operation !== undefined} onChange={(event) => setIntervalValue(Number(event.target.value))} /><select name="schedule-interval-unit" aria-label="Custom interval unit" value={intervalUnit} disabled={readOnly || operation !== undefined} onChange={(event) => { if (isIntervalUnit(event.target.value)) setIntervalUnit(event.target.value); }}><option value="minutes">Minutes</option><option value="hours">Hours</option><option value="days">Days</option></select></div></label><label>Starts At<input name="schedule-start" autoComplete="off" type="datetime-local" value={startsAt} disabled={readOnly || operation !== undefined} onChange={(event) => setStartsAt(event.target.value)} /></label></div> : <>
        {kind === "weekly" ? <div className="workflow-schedule-days">{WEEKDAYS.map(([day, label]) => <button type="button" key={day} className={daysOfWeek.includes(day) ? "active" : ""} disabled={readOnly || operation !== undefined} aria-label={label} aria-pressed={daysOfWeek.includes(day)} onClick={() => setDaysOfWeek((current) => current.includes(day) ? current.filter((value) => value !== day) : [...current, day])}>{label.slice(0, 1)}</button>)}</div> : null}
        <div className="workflow-schedule-fields"><label>Time<input name="schedule-time" autoComplete="off" type="time" value={timeOfDay} disabled={readOnly || operation !== undefined} onChange={(event) => setTimeOfDay(event.target.value)} /></label><label>Time Zone<input name="schedule-time-zone" autoComplete="off" value={timeZone} maxLength={120} disabled={readOnly || operation !== undefined} onChange={(event) => setTimeZone(event.target.value)} /></label></div>
      </>}
      {runIssue === undefined ? <p>Each occurrence pins the latest saved graph version into a new durable Run.</p> : <p className="schedule-warning"><AlertTriangle size={12} />{runIssue}</p>}
      <button className="workflow-schedule-submit" type="button" disabled={createDisabled} onClick={() => void create()}>{creating || operation === "create" ? <LoaderCircle className="spin" size={13} /> : <CalendarClock size={13} />}Create schedule</button>
    </section>
    <section className="workflow-schedule-list" aria-live="polite">
      <header><strong>{hasList ? `${schedules.length} schedule${schedules.length === 1 ? "" : "s"}` : "Schedules"}</strong><span>{loading ? "Refreshing…" : "Project-owned"}</span></header>
      {operationError === undefined ? null : <p className="schedule-error" role="alert">{operationError}</p>}
      {refreshError === undefined ? null : <p className="schedule-error" role="alert">{refreshError}</p>}
      {loading && schedules.length === 0 ? <div className="workflow-schedule-empty"><LoaderCircle className="spin" size={16} />Loading schedules…</div> : null}
      {hasList && schedules.length === 0 ? <div className="workflow-schedule-empty">No schedules for this workflow yet.</div> : null}
      {schedules.map((schedule) => <article key={schedule.scheduleId} className={`status-${schedule.status}`}>
        <header><div><strong>{schedule.name}</strong><small>{cadenceLabel(schedule)}</small></div><em>{schedule.status}</em></header>
        <p><span>Next</span><strong>{occurrenceLabel(schedule.nextRunAt)}</strong></p>
        {schedule.lastTriggeredAt === undefined ? null : <p><span>Last</span><strong>{occurrenceLabel(schedule.lastTriggeredAt)}</strong></p>}
        <footer><button type="button" disabled={operation !== undefined} onClick={() => void showHistory(schedule)}>History</button><button type="button" disabled={readOnly || operation !== undefined} onClick={() => void changeStatus(schedule)}>{schedule.status === "active" ? <><Pause size={11} />Pause</> : <><Play size={11} />Resume</>}</button></footer>
        {history?.scheduleId !== schedule.scheduleId ? null : <ol className="workflow-schedule-history">{history.triggers.length === 0 ? <li>No occurrences yet.</li> : history.triggers.slice(0, 5).map((trigger) => <li key={trigger.triggerId}><i className={`status-${trigger.status}`} /><div><strong>{trigger.status === "run_created" ? `Run #${trigger.runId?.slice(-6)}` : trigger.errorCode}</strong><small>Planned {occurrenceLabel(trigger.scheduledFor)} · triggered {occurrenceLabel(trigger.triggeredAt)}</small></div></li>)}</ol>}
      </article>)}
    </section>
  </aside>;
}

function initialBlockId(graph: WorkflowGraphDocument | undefined): string | undefined {
  const narrowViewport = typeof window !== "undefined" && window.matchMedia?.("(max-width: 640px)").matches;
  return narrowViewport ? undefined : graph?.blocks[0]?.blockId;
}

export interface WorkflowStudioProps {
  projectId: string;
  nativeTargets?: readonly WorkflowNativeTarget[];
  api?: WorkflowApi;
  readOnly?: boolean;
  visible?: boolean;
  onDirtyChange?(dirty: boolean): void;
}

export function WorkflowStudio({ projectId, api: injectedApi, readOnly = false, nativeTargets = [], visible = true, onDirtyChange }: WorkflowStudioProps) {
  const api = useMemo(() => injectedApi ?? createWorkflowApi(), [injectedApi]);
  const [graphs, setGraphs] = useState<WorkflowGraphDocument[]>([]);
  const [graph, setGraph] = useState<WorkflowGraphDocument>();
  const graphRef = useRef<WorkflowGraphDocument | undefined>(undefined);
  useEffect(() => {
    graphRef.current = graph;
  }, [graph]);
  const [flow, setFlow] = useState<ReactFlowInstance<WorkflowFlowNode, Edge>>();
  const [inspectorTarget, setInspectorTarget] = useState<"run" | { blockId: string }>();
  const selectedBlockId = inspectorTarget === "run" ? undefined : inspectorTarget?.blockId;
  const setSelectedBlockId = useCallback((blockId: string | undefined) => {
    setInspectorTarget(blockId === undefined ? undefined : { blockId });
  }, []);
  const runInspectorOpen = inspectorTarget === "run";
  const runToggle = useRef<HTMLButtonElement>(null);
  const inspector = useRef<HTMLElement>(null);
  const [dirty, setDirty] = useState(false);
  const [bufferedDirtyKeys, setBufferedDirtyKeys] = useState<ReadonlySet<string>>(() => new Set());
  const draftRegistry = useMemo(() => createBufferedDraftRegistry(), []);
  const onBufferedFieldDirty = useCallback((fieldKey: string, isFieldDirty: boolean) => {
    setBufferedDirtyKeys((current) => {
      const has = current.has(fieldKey);
      if (has === isFieldDirty) return current;
      const next = new Set(current);
      if (isFieldDirty) next.add(fieldKey);
      else next.delete(fieldKey);
      return next;
    });
  }, []);
  const hasUnsavedChanges = dirty || bufferedDirtyKeys.size > 0;
  const dirtyRef = useRef(false);
  useEffect(() => {
    dirtyRef.current = hasUnsavedChanges;
  }, [hasUnsavedChanges]);
  const [graphLoadAttempt, setGraphLoadAttempt] = useState(0);
  const graphRequest = useMemo(() => ({ api, projectId, graphLoadAttempt }), [api, projectId, graphLoadAttempt]);
  const [graphLoad, setGraphLoad] = useState<{ source: object; error?: string }>();
  const loading = graphLoad?.source !== graphRequest;
  const graphLoadError = loading ? undefined : graphLoad.error;
  const [busy, setBusy] = useState<WorkflowBusy>();
  const [error, setError] = useState<string>();
  const [modelError, setModelError] = useState<string>();
  const [researchError, setResearchError] = useState<string>();
  const workflowError = loading || graphLoadError !== undefined ? undefined : error ?? modelError ?? researchError;
  const [run, setRun] = useState<WorkflowRunSnapshot>();
  const [events, setEvents] = useState<WorkflowRunEvent[]>([]);
  const [runUpdateError, setRunUpdateError] = useState<{ source: object; message: string }>();
  const [models, setModels] = useState<WorkflowModelRoute[]>([]);
  const [imageCapability, setImageCapability] = useState<WorkflowRuntimeConfiguration["capabilities"]["imageGeneration"]>({ enabled: false });
  const [researchSources, setResearchSources] = useState<WorkflowResearchSourceOption[]>([]);
  const [runFamily, setRunFamily] = useState<WorkflowRunSnapshot[]>([]);
  const [comparison, setComparison] = useState<WorkflowBranchComparison>();
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const graphBlockCount = graph?.blocks.length ?? 0;
  const graphId = graph?.graphId;
  const [recoveryAttempt, setRecoveryAttempt] = useState(0);
  const [runRecovery, setRunRecovery] = useState<{ source: object; error?: string }>();
  const recoverySource = useMemo(() => ({ api, projectId, graphId, recoveryAttempt }), [api, projectId, graphId, recoveryAttempt]);
  const restoringRun = graphId !== undefined && runRecovery?.source !== recoverySource;
  const recoveryError = runRecovery?.source === recoverySource ? runRecovery.error : undefined;
  const recoveryBlocked = restoringRun || recoveryError !== undefined;

  const draftAtRisk = hasUnsavedChanges || busy === "upload";
  useLayoutEffect(() => {
    if (!draftAtRisk) return;
    onDirtyChange?.(true);
    return () => onDirtyChange?.(false);
  }, [draftAtRisk, onDirtyChange]);

  useEffect(() => {
    if (!draftAtRisk) return;
    const warnBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warnBeforeUnload);
    return () => window.removeEventListener("beforeunload", warnBeforeUnload);
  }, [draftAtRisk]);

  useLayoutEffect(() => {
    if (!visible || !runInspectorOpen || !inspector.current) return;
    inspector.current.scrollTop = 0;
    if (document.activeElement === runToggle.current) inspector.current.focus({ preventScroll: true });
  }, [runInspectorOpen, visible]);

  useEffect(() => {
    if (!visible || (!scheduleOpen && !runInspectorOpen)) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (scheduleOpen) setScheduleOpen(false);
      else if (runToggle.current?.offsetWidth) {
        setInspectorTarget(undefined);
        runToggle.current.focus();
      }
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [runInspectorOpen, scheduleOpen, visible]);

  useEffect(() => {
    let disposed = false;
    // Optional catalogs must not prevent reading or cancelling an existing run.
    void api.listModels(projectId).then((configuration) => {
      if (disposed) return;
      setModels(configuration.models);
      setImageCapability(configuration.capabilities.imageGeneration);
      setModelError(undefined);
    }, (reason: unknown) => {
      if (disposed) return;
      setModels([]);
      setImageCapability({ enabled: false });
      setModelError(errorMessage(reason));
    });
    void api.listResearchSources(projectId).then((availableResearchSources) => {
      if (disposed) return;
      setResearchSources(availableResearchSources);
      setResearchError(undefined);
    }, (reason: unknown) => {
      if (disposed) return;
      setResearchSources([]);
      setResearchError(errorMessage(reason));
    });
    return () => { disposed = true; };
  }, [api, projectId]);

  useEffect(() => {
    // Reconnecting a paused workspace re-runs effects with the same request.
    // Reloading the first graph here would replace unsaved edits.
    if (graphLoad?.source === graphRequest) return;
    const { api, projectId } = graphRequest;
    let disposed = false;
    void api.listGraphs(projectId).then((loaded) => {
      if (disposed) return;
      setGraphs(loaded);
      setGraph(loaded[0]);
      setSelectedBlockId(initialBlockId(loaded[0]));
      setError(undefined);
      setGraphLoad({ source: graphRequest });
    }, (reason: unknown) => {
      if (!disposed) setGraphLoad({ source: graphRequest, error: errorMessage(reason) });
    });
    return () => { disposed = true; };
  }, [graphLoad?.source, graphRequest, setSelectedBlockId]);

  useEffect(() => {
    const { api, projectId, graphId } = recoverySource;
    if (graphId === undefined) return;
    let disposed = false;
    void loadRememberedRun(api, projectId, graphId).then((remembered) => {
      if (disposed) return;
      if (remembered !== undefined) {
        setRun(remembered.run);
        setEvents(remembered.events);
        setRunFamily(remembered.family);
        setComparison(remembered.comparison);
      }
      setRunRecovery({ source: recoverySource });
    }, (reason: unknown) => {
      if (disposed) return;
      setRunRecovery({ source: recoverySource, error: errorMessage(reason) });
      setInspectorTarget(current => current ?? "run");
    });
    // Switching graphs or branches, or retrying, invalidates earlier history.
    return () => { disposed = true; };
  }, [recoverySource]);

  const lastFittedGraphIdRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (flow === undefined || graphId === undefined || graphBlockCount === 0) return;
    if (lastFittedGraphIdRef.current === graphId) return;
    lastFittedGraphIdRef.current = graphId;
    const frame = window.requestAnimationFrame(() => {
      void flow.fitView(WORKFLOW_FIT_VIEW_OPTIONS);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [flow, graphBlockCount, graphId]);

  const monitoredRunId = run?.run.runId;
  // Returning to a completed run starts a fresh observation, even if its ID is
  // unchanged. A warning from the previous visit must not survive fresh history.
  const runUpdateSource = useMemo(() => ({ api, projectId, monitoredRunId }), [api, projectId, monitoredRunId]);
  const eventCursor = events.at(-1)?.sequence ?? 0;
  const runEventSequence = run?.highWaterSequence ?? 0;
  // Family polling can observe completion before the event request finishes.
  // Keep reading until the selected run's durable event sequence is caught up.
  const runNeedsUpdates = activeRun(run) || eventCursor < runEventSequence;
  const visibleRunUpdateError = runUpdateError?.source === runUpdateSource
    ? runUpdateError.message : undefined;
  const eventCursorRef = useRef(eventCursor);
  const runEventSequenceRef = useRef(runEventSequence);
  useLayoutEffect(() => {
    eventCursorRef.current = eventCursor;
    runEventSequenceRef.current = runEventSequence;
  }, [eventCursor, runEventSequence]);

  useEffect(() => {
    if (!visible || !runNeedsUpdates || monitoredRunId === undefined) return;
    const controller = new AbortController();
    let timer: number | undefined;
    let inFlight = false;
    let failures = 0;

    const schedule = (delayMs: number) => {
      if (controller.signal.aborted || document.hidden) return;
      if (timer !== undefined) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = undefined;
        void poll();
      }, delayMs);
    };

    const poll = async (): Promise<void> => {
      if (controller.signal.aborted || document.hidden || inFlight) return;
      inFlight = true;
      const cursor = eventCursorRef.current;
      try {
        const [nextRun, nextEvents] = await Promise.all([
          api.getRun(projectId, monitoredRunId),
          api.listRunEvents(projectId, monitoredRunId, cursor),
        ]);
        if (controller.signal.aborted) return;
        setRun((current) => current?.run.runId === nextRun.run.runId && (current.highWaterSequence > nextRun.highWaterSequence || (current.highWaterSequence === nextRun.highWaterSequence && current.status === nextRun.status)) ? current : nextRun);
        if (nextEvents.length > 0) {
          setEvents((current) => {
            const seen = new Set(current.map((candidate) => candidate.eventId));
            const appended = nextEvents.filter((event) => !seen.has(event.eventId));
            return appended.length === 0 ? current : [...current, ...appended];
          });
        }
        failures = 0;
        setRunUpdateError((current) => (current === undefined ? current : undefined));
        const nextCursor = Math.max(eventCursorRef.current, nextEvents.at(-1)?.sequence ?? cursor);
        eventCursorRef.current = nextCursor;
        const targetSequence = Math.max(nextRun.highWaterSequence, runEventSequenceRef.current);
        if (activeRun(nextRun) || nextCursor < targetSequence) {
          schedule(nextEvents.length > 0 ? 300 : 500);
        }
      } catch (reason) {
        if (controller.signal.aborted) return;
        setRunUpdateError({ source: runUpdateSource, message: errorMessage(reason) });
        // A temporary read failure must not permanently stop live history.
        schedule(Math.min(1_000 * 2 ** failures++, 5_000));
      } finally {
        inFlight = false;
      }
    };

    const onVisibility = () => {
      if (controller.signal.aborted) return;
      if (document.hidden) {
        if (timer !== undefined) {
          window.clearTimeout(timer);
          timer = undefined;
        }
      } else if (!inFlight && timer === undefined) {
        void poll();
      }
    };

    if (!document.hidden) schedule(100);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      controller.abort();
      if (timer !== undefined) window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [api, monitoredRunId, projectId, runNeedsUpdates, runUpdateSource, visible]);

  const runFamilyRef = useRef(runFamily);
  useLayoutEffect(() => { runFamilyRef.current = runFamily; }, [runFamily]);
  const activeRunFamilyKey = useMemo(
    () => (runFamily.some(activeRun) ? runFamily.map((member) => member.run.runId).join("\0") : ""),
    [runFamily],
  );

  useEffect(() => {
    if (!visible || activeRunFamilyKey === "") return;
    const controller = new AbortController();
    let timer: number | undefined;
    let inFlight = false;
    let idleTicks = 0;
    let failures = 0;

    const schedule = (delayMs: number) => {
      if (controller.signal.aborted || document.hidden) return;
      if (timer !== undefined) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = undefined;
        void pollFamily();
      }, delayMs);
    };

    const pollFamily = async (): Promise<void> => {
      if (controller.signal.aborted || document.hidden || inFlight) return;
      const members = runFamilyRef.current;
      if (!members.some(activeRun)) return;
      inFlight = true;
      try {
        const latest = await Promise.all(
          members.map((member) => (activeRun(member) ? api.getRun(projectId, member.run.runId) : Promise.resolve(member))),
        );
        if (controller.signal.aborted) return;
        let progressed = false;
        for (let index = 0; index < latest.length; index += 1) {
          const previous = members[index];
          const next = latest[index]!;
          if (previous === undefined || previous.status !== next.status || previous.highWaterSequence !== next.highWaterSequence) {
            progressed = true;
            break;
          }
        }
        if (progressed) {
          runFamilyRef.current = latest;
          setRunFamily(latest);
          setRun((current) => {
            const candidate = latest.find((member) => member.run.runId === current?.run.runId);
            const next = candidate !== undefined && (current === undefined || candidate.highWaterSequence >= current.highWaterSequence) ? candidate : current;
            if (next !== undefined && next.highWaterSequence > runEventSequenceRef.current) {
              runEventSequenceRef.current = next.highWaterSequence;
            }
            return next;
          });
        }
        failures = 0;
        if (latest.some(activeRun)) {
          idleTicks = progressed ? 0 : Math.min(idleTicks + 1, 4);
          schedule(Math.min(500 + idleTicks * 250, 1_500));
        }
      } catch (reason: unknown) {
        if (controller.signal.aborted) return;
        setError(errorMessage(reason));
        schedule(Math.min(1_000 * 2 ** failures++, 5_000));
      } finally {
        inFlight = false;
      }
    };

    const onVisibility = () => {
      if (controller.signal.aborted) return;
      if (document.hidden) {
        if (timer !== undefined) {
          window.clearTimeout(timer);
          timer = undefined;
        }
      } else if (!inFlight && timer === undefined && runFamilyRef.current.some(activeRun)) {
        void pollFamily();
      }
    };

    if (!document.hidden) schedule(500);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      controller.abort();
      if (timer !== undefined) window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [api, projectId, activeRunFamilyKey, visible]);

  const selectedBlock = useMemo(() => graph?.blocks.find((block) => block.blockId === selectedBlockId), [graph, selectedBlockId]);
  const editingDisabled = !visible || readOnly || loading || graphLoadError !== undefined || busy !== undefined || recoveryBlocked || activeRun(run);
  const imageGenerationRequired = useMemo(() => graph?.blocks.some((block) => block.kind === "image" && (
    block.config.mode === "generate"
    || block.config.prompt.trim().length > 0
    || (block.config.expand.enabled && block.config.expand.fillMode === "generate")
    || graph.edges.some((edge) => edge.targetBlockId === block.blockId && edge.targetPortId === "instructions")
  )) ?? false, [graph]);
  const runIssue = useMemo(() => graph === undefined
    ? "Create a workflow first."
    : recoveryBlocked
      ? "Load the previous run before starting more work."
    : imageGenerationRequired && !imageCapability.enabled
      ? "Image generation is unavailable for this workflow. Switch Image blocks to Edit with a blank prompt and local-only adjustments."
      : workflowRunIssue(graph), [graph, imageCapability.enabled, imageGenerationRequired, recoveryBlocked]);

  const changeGraph = useCallback((next: WorkflowGraphDocument) => {
    graphRef.current = next;
    dirtyRef.current = true;
    setGraph(next);
    setDirty(true);
    setError(undefined);
  }, []);

  const updateGraphBlock = useCallback((block: WorkflowBlock) => {
    const current = graphRef.current;
    if (current === undefined) return;
    const next = replaceBlock(current, block);
    graphRef.current = next;
    dirtyRef.current = true;
    setGraph(next);
    setDirty(true);
    setError(undefined);
  }, []);

  const createGraph = async (): Promise<void> => {
    setBusy("create");
    setError(undefined);
    try {
      const created = await api.createGraph(projectId, {
        blocks: workflowStarterBlocks(nextClientId("workflow-input")),
        edges: [],
        idempotencyKey: nextClientId("workflow-create"),
      });
      setGraphs((current) => [...current, created]);
      setGraph(created);
      setSelectedBlockId(created.blocks[0]?.blockId);
      setDirty(false);
      setRun(undefined);
      setEvents([]);
      setRunFamily([]);
      setComparison(undefined);
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setBusy(undefined);
    }
  };

  const save = async (): Promise<WorkflowGraphDocument | undefined> => {
    draftRegistry.flushAll();
    const latestGraph = graphRef.current;
    if (latestGraph === undefined) return undefined;
    if (!dirtyRef.current) return latestGraph;
    const saved = await api.saveGraph(projectId, latestGraph, nextClientId("workflow-save"));
    graphRef.current = saved;
    dirtyRef.current = false;
    setGraph(saved);
    setGraphs((current) => current.map((candidate) => candidate.graphId === saved.graphId ? saved : candidate));
    setDirty(false);
    setBufferedDirtyKeys(new Set());
    return saved;
  };

  const saveOnly = async (): Promise<void> => {
    setBusy("save");
    setError(undefined);
    try {
      await save();
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setBusy(undefined);
    }
  };

  const expandList = async (target: WorkflowListExpansionTarget): Promise<void> => {
    if (graph === undefined || selectedBlock?.kind !== "list" || run === undefined) return;
    const blockRun = run.blocks.find((candidate) => candidate.blockId === selectedBlock.blockId);
    const outputs = blockRun?.reusedFrom?.outputs ?? blockRun?.attempts.at(-1)?.outputs;
    const items = readWorkflowListItems(outputs?.find((output) => output.portId === "items")?.context.value);
    if (items === undefined) {
      setError("The selected List has no valid durable output to expand.");
      return;
    }
    setBusy("expand");
    setError(undefined);
    try {
      const expanded = expandWorkflowListItems(graph, selectedBlock.blockId, items, target, nextClientId);
      const saved = await api.saveGraph(projectId, expanded.graph, nextClientId("workflow-list-expand"));
      setGraph(saved);
      setGraphs((current) => current.map((candidate) => candidate.graphId === saved.graphId ? saved : candidate));
      setSelectedBlockId(expanded.targetBlockIds[0]);
      setDirty(false);
      forgetRun(projectId, saved.graphId);
      setRun(undefined);
      setEvents([]);
      setRunFamily([]);
      setComparison(undefined);
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setBusy(undefined);
    }
  };

  const uploadImage = async (blockId: string, role: "source" | "mask", file: File): Promise<void> => {
    setBusy("upload");
    setError(undefined);
    try {
      const uploaded = await api.uploadImage(projectId, file, nextClientId(`workflow-image-${role}`));
      setGraph((current) => {
        if (current === undefined) return current;
        const block = current.blocks.find((candidate) => candidate.blockId === blockId);
        if (block?.kind !== "image") return current;
          const config = role === "source"
          ? {
            ...block.config,
            mode: "edit" as const,
            prompt: block.config.prompt === DEFAULT_WORKFLOW_IMAGE_PROMPT ? "" : block.config.prompt,
            sourceRevisionId: uploaded.revisionId,
            maskRevisionId: "",
            crop: { ...block.config.crop, x: 0, y: 0, width: uploaded.width, height: uploaded.height },
          }
          : { ...block.config, maskRevisionId: uploaded.revisionId };
        return replaceBlock(current, { ...block, config });
      });
      setDirty(true);
      setSelectedBlockId(blockId);
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setBusy(undefined);
    }
  };

  const start = async (): Promise<void> => {
    if (graph === undefined || runIssue !== undefined) return;
    setBusy("run");
    setError(undefined);
    try {
      const persisted = await save();
      if (persisted === undefined) return;
      const started = await api.startRun(projectId, persisted.graphId, nextClientId("workflow-run"));
      rememberRun(projectId, started);
      setRun(started);
      setInspectorTarget(current => current ?? "run");
      setEvents([]);
      setRunFamily([started]);
      setComparison(undefined);
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setBusy(undefined);
    }
  };

  const createSchedule = async (input: CreateWorkflowScheduleInput): Promise<WorkflowSchedule> => {
    if (graph === undefined) throw new Error("Create a workflow before scheduling it.");
    setBusy("schedule");
    setError(undefined);
    try {
      const persisted = await save();
      if (persisted === undefined) throw new Error("Create a workflow before scheduling it.");
      return await api.createSchedule(projectId, persisted.graphId, input);
    } catch (reason) {
      setError(errorMessage(reason));
      throw reason;
    } finally {
      setBusy(undefined);
    }
  };

  const refreshEvents = async (nextRun: WorkflowRunSnapshot): Promise<void> => {
    setRun(nextRun);
    setEvents(await api.listRunEvents(projectId, nextRun.run.runId));
  };

  const cancel = async (): Promise<void> => {
    if (run === undefined) return;
    setBusy("cancel");
    setError(undefined);
    try {
      await refreshEvents(await api.cancelRun(projectId, run.run.runId, nextClientId("workflow-cancel")));
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setBusy(undefined);
    }
  };

  const retry = async (): Promise<void> => {
    if (run === undefined) return;
    setBusy("retry");
    setError(undefined);
    try {
      const retried = await api.retryRun(projectId, run.run.runId, nextClientId("workflow-retry"));
      rememberRun(projectId, retried);
      setRun(retried);
      setEvents([]);
      setRunFamily([retried]);
      setComparison(undefined);
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setBusy(undefined);
    }
  };

  const createBranch = async (mode: "local" | "downstream", model?: WorkflowModelRoute): Promise<WorkflowRunSnapshot | undefined> => {
    if (run === undefined || selectedBlockId === undefined || run.status !== "succeeded") return undefined;
    return api.rerun(projectId, run.run.runId, {
      idempotencyKey: nextClientId(model === undefined ? `workflow-${mode}` : `workflow-variant-${model.modelId}`),
      rootBlockId: selectedBlockId,
      rerunMode: mode,
      ...(model === undefined ? {} : { modelId: model.modelId }),
    });
  };

  const rerunBranch = async (mode: "local" | "downstream"): Promise<void> => {
    setBusy("branch"); setError(undefined); setComparison(undefined);
    try {
      const branch = await createBranch(mode);
      if (branch !== undefined) {
        setRunFamily([run!, ...await api.listBranchRuns(projectId, run!.run.runId)]);
        setRun(branch); setEvents([]); rememberRun(projectId, branch);
      }
    } catch (reason) { setError(errorMessage(reason)); } finally { setBusy(undefined); }
  };

  const generateModelVariants = async (): Promise<void> => {
    if (models.length < 2) return;
    setBusy("branch"); setError(undefined); setComparison(undefined);
    try {
      const created = (await Promise.all(models.slice(0, 2).map((model) => createBranch("downstream", model))))
        .filter((candidate): candidate is WorkflowRunSnapshot => candidate !== undefined);
      if (run !== undefined) setRunFamily([run, ...await api.listBranchRuns(projectId, run.run.runId)]);
      if (created[0] !== undefined) { setRun(created[0]); setEvents([]); rememberRun(projectId, created[0]); }
    } catch (reason) { setError(errorMessage(reason)); } finally { setBusy(undefined); }
  };

  const compareBranch = async (): Promise<void> => {
    if (run?.run.branch === undefined) return;
    setBusy("compare"); setError(undefined);
    try { setComparison(await api.compareRun(projectId, run.run.runId)); }
    catch (reason) { setError(errorMessage(reason)); }
    finally { setBusy(undefined); }
  };

  const decideBranch = async (decision: "promote" | "discard"): Promise<void> => {
    if (run?.run.branch === undefined) return;
    setBusy("decision"); setError(undefined);
    try {
      await api.decideBranch(projectId, run.run.runId, decision, nextClientId(`workflow-${decision}`));
      setComparison(await api.compareRun(projectId, run.run.runId));
    } catch (reason) { setError(errorMessage(reason)); }
    finally { setBusy(undefined); }
  };

  const blockStatuses = useMemo(() => new Map(run?.blocks.map((block) => [block.blockId, block.status]) ?? []), [run]);
  const blockLabels = useMemo(() => new Map(graph?.blocks.map((block) => [block.blockId, block.label]) ?? []), [graph]);
  const mappedNodes = useMemo<WorkflowFlowNode[]>(() => (graph?.blocks ?? []).map((block) => ({
    id: block.blockId,
    type: "workflowBlock",
    position: block.position,
    selected: block.blockId === selectedBlockId,
    data: { block, status: blockStatuses.get(block.blockId) ?? "pending" },
  })), [blockStatuses, graph, selectedBlockId]);
  const [nodes, setNodes] = useNodesState<WorkflowFlowNode>(mappedNodes);
  const onNodesChange = useCallback((changes: NodeChange<WorkflowFlowNode>[]) => {
    setNodes((current) => applyNodeChanges(canonicalNodeChanges(changes), current));
  }, [setNodes]);
  // Restoring or polling a run must not discard React Flow's measured dimensions.
  // Keep layout state local; the durable graph still owns block data and position.
  useEffect(() => setNodes((current) => preserveNodeMeasurements(current, mappedNodes)), [mappedNodes, setNodes]);
  const flowEdges = useMemo<Edge[]>(() => (graph?.edges ?? []).map((edge) => ({
    id: edge.edgeId,
    source: edge.sourceBlockId,
    sourceHandle: `out:${edge.sourcePortId}`,
    target: edge.targetBlockId,
    targetHandle: `in:${edge.targetPortId}`,
    markerEnd: { type: MarkerType.ArrowClosed },
    animated: blockStatuses.get(edge.sourceBlockId) === "running",
  })), [blockStatuses, graph]);

  const connect = useCallback((connection: Connection): void => {
    const currentGraph = graphRef.current;
    if (
      currentGraph === undefined
      || editingDisabled
      || connection.source === null
      || connection.target === null
      || !connection.sourceHandle?.startsWith("out:")
      || !connection.targetHandle?.startsWith("in:")
    ) return;
    try {
      changeGraph(connectWorkflowGraph(currentGraph, {
        edgeId: nextClientId("workflow-edge"),
        sourceBlockId: connection.source,
        sourcePortId: connection.sourceHandle.slice(4),
        targetBlockId: connection.target,
        targetPortId: connection.targetHandle.slice(3),
      }));
    } catch (reason) {
      setError(errorMessage(reason));
    }
  }, [changeGraph, editingDisabled]);
  const onFlowNodeClick = useCallback((_event: unknown, node: WorkflowFlowNode) => setSelectedBlockId(node.id), [setSelectedBlockId]);
  const onFlowPaneClick = useCallback(() => setInspectorTarget(undefined), []);
  const onFlowNodeDragStop = useCallback((_event: unknown, node: WorkflowFlowNode) => {
    const currentGraph = graphRef.current;
    if (currentGraph === undefined || editingDisabled) return;
    const block = currentGraph.blocks.find((candidate) => candidate.blockId === node.id);
    if (block !== undefined) changeGraph(replaceBlock(currentGraph, { ...block, position: node.position }));
  }, [changeGraph, editingDisabled]);
  const onFlowNodesDelete = useCallback((deleted: WorkflowFlowNode[]) => {
    const currentGraph = graphRef.current;
    if (currentGraph === undefined || editingDisabled) return;
    changeGraph(removeWorkflowBlocks(currentGraph, deleted.map((node) => node.id)));
    setInspectorTarget(undefined);
  }, [changeGraph, editingDisabled]);
  const onFlowEdgesDelete = useCallback((deleted: Edge[]) => {
    const currentGraph = graphRef.current;
    if (currentGraph === undefined || editingDisabled) return;
    const deletedIds = new Set(deleted.map((item) => item.id));
    changeGraph({ ...currentGraph, edges: currentGraph.edges.filter((edge) => !deletedIds.has(edge.edgeId)) });
  }, [changeGraph, editingDisabled]);
  const miniMapNodeColor = useCallback((node: WorkflowFlowNode) => {
    const status = blockStatuses.get(node.id);
    return status === "succeeded" ? "var(--ui-success-dot)" : status === "failed" ? "var(--ui-danger-dot)" : status === "running" ? "var(--ui-info-dot)" : "var(--ui-subtle)";
  }, [blockStatuses]);

  return <section className="workflow-studio" hidden={!visible} aria-labelledby="workflow-title" data-empty={loading || graphLoadError !== undefined || graph === undefined ? true : undefined}>
    <header className="workflow-toolbar">
      <h1 id="workflow-title">Workflow Builder</h1>
      <div className="workflow-graph-controls">
        <label>Graph<select name="workflow-graph" disabled={hasUnsavedChanges || busy !== undefined || graphs.length === 0} value={graph?.graphId ?? ""} onChange={(event) => {
          const selected = graphs.find((candidate) => candidate.graphId === event.target.value);
          setGraph(selected);
          setSelectedBlockId(initialBlockId(selected));
          setRun(undefined);
          setEvents([]);
          setRunFamily([]);
          setComparison(undefined);
        }}>{graphs.map((candidate, index) => <option key={candidate.graphId} value={candidate.graphId}>Workflow {index + 1} · v{candidate.version}</option>)}</select></label>
        {graph === undefined || selectedBlock !== undefined ? null : <button ref={runToggle} className="workflow-run-toggle" type="button"
          aria-controls="workflow-inspector" aria-expanded={runInspectorOpen} aria-label={runInspectorOpen ? "Hide run status" : "Show run status"}
          onClick={() => setInspectorTarget(runInspectorOpen ? undefined : "run")}>
          {runInspectorOpen ? <X size={14} /> : visibleRunUpdateError || recoveryError ? <AlertTriangle size={14} /> : activeRun(run) || restoringRun ? <LoaderCircle className="spin" size={14} /> : <ListChecks size={14} />}
          Run status
        </button>}
      </div>
      <div className="workflow-toolbar-actions">
        <button type="button" aria-label="New" title={hasUnsavedChanges ? "Save changes before creating a workflow" : "New workflow"} disabled={editingDisabled || hasUnsavedChanges} onClick={() => void createGraph()}><Plus size={14} /><span>New</span></button>
        <button type="button" aria-label="Save" title="Save workflow" disabled={!hasUnsavedChanges || editingDisabled} onMouseDown={() => draftRegistry.flushAll()} onClick={() => void saveOnly()}><Save size={14} /><span>Save</span></button>
        <button type="button" aria-label="Schedule" title="Schedule workflow" aria-expanded={scheduleOpen} disabled={graph === undefined || (busy !== undefined && busy !== "schedule")} onMouseDown={() => draftRegistry.flushAll()} onClick={() => setScheduleOpen((current) => !current)}><CalendarClock size={14} /><span>Schedule</span></button>
        <button className="run" type="button" aria-label="Run" title={runIssue ?? "Run workflow"} disabled={readOnly || graph === undefined || runIssue !== undefined || busy !== undefined || activeRun(run)} onMouseDown={() => draftRegistry.flushAll()} onClick={() => void start()}>{busy === "run" ? <LoaderCircle className="spin" size={14} /> : <Play size={14} />}<span>Run</span></button>
      </div>
    </header>
    {scheduleOpen ? <WorkflowSchedulePanel key={JSON.stringify([projectId, graph?.graphId])} projectId={projectId} graph={graph} api={api} visible={visible} readOnly={readOnly} runIssue={runIssue} creating={busy === "schedule"} onCreate={createSchedule} onClose={() => setScheduleOpen(false)} /> : null}
    <aside className="workflow-palette" aria-label="Workflow block palette"><header><h2>Block library</h2></header><div>{WORKFLOW_BLOCK_KINDS.map((kind) => {
      const Icon = BLOCK_ICONS[kind];
      return <button type="button" key={kind} disabled={graph === undefined || editingDisabled} onClick={() => {
        if (graph === undefined) return;
        const block = createWorkflowBlock(kind, nextClientId(`workflow-${kind}`), graph.blocks.length);
        changeGraph({ ...graph, blocks: [...graph.blocks, block] });
        setSelectedBlockId(block.blockId);
      }}><span><Icon size={15} /></span><div><strong>{workflowBlockLabel(kind)}</strong><small>{WORKFLOW_BLOCK_PORTS[kind].inputs.length} in · {WORKFLOW_BLOCK_PORTS[kind].outputs.length} out</small></div><Plus size={13} /></button>;
    })}</div><footer><GitBranch size={13} /><span>Connect compatible ports. Cycles and invalid context are blocked before save.</span></footer></aside>
    <section className="workflow-canvas" aria-label="Workflow graph canvas">
      {loading ? <div className="workflow-empty" role="status"><LoaderCircle className="spin" size={22} /><strong>Loading workflows</strong></div> : graphLoadError !== undefined ? <div className="workflow-empty" role="alert">
        <AlertTriangle size={32} />
        <strong>Could not load workflows</strong>
        <p>{graphLoadError}</p>
        <button type="button" onClick={() => setGraphLoadAttempt(attempt => attempt + 1)}><RefreshCcw size={16} />Retry loading workflows</button>
      </div> : graph === undefined ? <div className="workflow-empty">
        <CanvasFocusMark size={48} />
        <strong>{error ? "Could not create workflow" : "No workflow yet"}</strong>
        <p>{readOnly ? "Saved workflows will appear here." : "Start with an input, then connect blocks to create a workflow."}</p>
        {readOnly ? null : <button type="button" disabled={editingDisabled} onClick={() => void createGraph()}><Plus size={16} />Create workflow</button>}
      </div> : <ReactFlow<WorkflowFlowNode, Edge>
        nodes={nodes}
        onNodesChange={onNodesChange}
        edges={flowEdges}
        nodeTypes={WORKFLOW_NODE_TYPES}
        fitView
        fitViewOptions={WORKFLOW_FIT_VIEW_OPTIONS}
        onInit={setFlow}
        minZoom={0.2}
        maxZoom={1.8}
        nodesDraggable={!editingDisabled}
        nodesConnectable={!editingDisabled}
        elementsSelectable
        deleteKeyCode={editingDisabled ? null : WORKFLOW_DELETE_KEY_CODES}
        onNodeClick={onFlowNodeClick}
        onPaneClick={onFlowPaneClick}
        onNodeDragStop={onFlowNodeDragStop}
        onNodesDelete={onFlowNodesDelete}
        onEdgesDelete={onFlowEdgesDelete}
        onConnect={connect}
      >
        <Background variant={BackgroundVariant.Dots} gap={20} size={1} color="var(--ui-line-strong)" />
        {nodes.length > 1 ? <MiniMap pannable zoomable style={{ width: 144, height: 108 }} maskColor="rgb(246 246 247 / 72%)" nodeColor={miniMapNodeColor} /> : null}
        <Controls showInteractive={false} />
      </ReactFlow>}
      {graph === undefined ? null : <div className={`workflow-save-state${hasUnsavedChanges ? " dirty" : ""}`}><i />{hasUnsavedChanges ? "Unsaved changes" : `Saved · v${graph.version}`}</div>}
      {workflowError === undefined ? null : <div className="workflow-error" role="alert"><AlertTriangle size={14} /><span>{workflowError}</span><button type="button" onClick={() => { setError(undefined); setModelError(undefined); setResearchError(undefined); }} aria-label="Dismiss workflow error">×</button></div>}
    </section>
    <aside ref={inspector} id="workflow-inspector" tabIndex={-1} className={`workflow-inspector${selectedBlock === undefined ? " empty" : ""}`} data-run-open={runInspectorOpen || undefined} aria-label="Workflow inspector">
      {restoringRun ? <section className="workflow-inspector-section" role="status"><LoaderCircle className="spin" size={14} /><p>Loading previous run…</p></section> : recoveryError === undefined ? null : <section className="workflow-inspector-section workflow-run-recovery" role="alert"><strong>Previous run could not be loaded</strong><p>{recoveryError}</p><p>The saved run is still remembered. Retry to restore its status and controls.</p><button type="button" disabled={busy !== undefined} onClick={() => setRecoveryAttempt(value => value + 1)}><RefreshCcw size={14} />Retry loading run</button></section>}
      {visibleRunUpdateError === undefined ? null : <section className="workflow-inspector-section" role="alert"><strong>Run updates delayed</strong><p>{visibleRunUpdateError}</p><p>Showing the last received status and events. Retrying automatically.</p></section>}
      {selectedBlock === undefined ? <section className="workflow-inspector-section inspector-empty"><GitBranch size={20} /><strong>Select a block</strong><p>Edit its inputs and view the latest output here.</p></section> : <WorkflowBlockInspector block={selectedBlock} graph={graph} disabled={editingDisabled} run={run} models={models} projectId={projectId} imageCapability={imageCapability} uploadingImage={busy === "upload"} researchSources={researchSources} nativeTargets={nativeTargets} draftRegistry={draftRegistry} onBufferedDirtyChange={onBufferedFieldDirty} onClose={() => setSelectedBlockId(undefined)} onChange={updateGraphBlock} onDelete={() => {
        if (graph === undefined) return;
        changeGraph(removeWorkflowBlocks(graph, [selectedBlock.blockId]));
        setSelectedBlockId(undefined);
      }} onExpandList={(target) => void expandList(target)} onUploadImage={(role, file) => void uploadImage(selectedBlock.blockId, role, file)} />}
      <RunPanel run={run} events={events} blockLabels={blockLabels} busy={busy} recoveryStatus={restoringRun ? "loading" : recoveryError === undefined ? undefined : "failed"} mutationDisabled={readOnly || recoveryBlocked} selectedBlockId={selectedBlockId} models={models} runFamily={runFamily} comparison={comparison} onCancel={() => void cancel()} onRetry={() => void retry()} onRerun={(mode) => void rerunBranch(mode)} onVariants={() => void generateModelVariants()} onSelectBranch={(member) => {
        rememberRun(projectId, member);
        setRun(undefined);
        setEvents([]);
        setComparison(undefined);
        // Use the same scoped read and retry path as restored history. Keeping
        // the family visible lets users choose another branch while it loads.
        setRecoveryAttempt(value => value + 1);
      }} onCompare={() => void compareBranch()} onDecide={(decision) => void decideBranch(decision)} />
      {graph === undefined || runIssue === undefined ? null : <section className="workflow-inspector-section run-warning"><AlertTriangle size={14} /><div><strong>Run preflight</strong><p>{runIssue}</p></div></section>}
      {run?.status === "succeeded" ? <section className="workflow-inspector-section run-success"><Check size={14} /><div><strong>Run complete</strong><p>All block outputs and events are durable.</p></div></section> : null}
    </aside>
  </section>;
}
