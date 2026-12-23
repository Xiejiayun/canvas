import { NativeArtifactCard } from "./NativeArtifactPreview";
import { countLabel } from "./count-label";
import { diagramActorParts, diagramEdgeRoute, diagramPackagePath, diagramSequenceLifelineEndY, diagramSequenceMessageY, diagramSvgBounds, isDiagramEdgeDashed, resolveUiPresentation, type UiExperience } from "@societas/prototype-artifacts/light";
import { LegacyMobileProvider, LegacyMobileWidget } from "./LegacyMobileKonsta";
import { createContext, memo, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type Dispatch, type DragEvent as ReactDragEvent, type FocusEvent as ReactFocusEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from "react";
import { applyNodeChanges, Background, BackgroundVariant, Controls, MiniMap, ReactFlow, useNodesState, useReactFlow, useStore, useStoreApi, type Node, type NodeChange, type NodeProps, type ReactFlowInstance, type Viewport as FlowViewport } from "@xyflow/react";
import { Bot, Bookmark, ChevronDown, ChevronRight, CircleAlert, Globe, ImageIcon, Layers3, MessageSquareText, MousePointer2, Smartphone, Workflow } from "lucide-react";

const EMPTY_STRING_SET: ReadonlySet<string> = new Set();
const EMPTY_SELECTED_IDS: string[] = [];
const EMPTY_PRESENCE: PresenceSelectionVisual[] = [];

import type { CanvasCommentAnchor, CanvasCommentThread } from "./canvas-comments";
import { prototypeFocusBounds } from "./canvas-viewport";
import { generationInterruptionLabel, isHtmlPrototype, isLegacyPrototype, isHistoricalPrototype, isNativePrototype, prototypeSize, surfaceKindBadgeLabel, type CanvasFrame, type DiagramNode, type DiagramPrototype, type DiagramType, type Point, type Prototype, type PrototypeKind, type Size, type UiNode, type UiPage, type UiPrototype } from "./model";
import { HtmlAppEditingActionsContext } from "./html-app-editing";
import { presenceColor, type AgentJobPresence, type ProjectMemberPresence } from "./project-presence";
import { canvasNodesInitialized, canonicalNodeChanges, consumeCanvasNavigationTarget, consumeCompletedPrototypeFit, createLatestFrameScheduler, createTransformDragPreview, exceedsNodeDragThreshold, preserveNodeMeasurements, projectNodePreview, shouldDispatchNodeSelection, shouldFitFocusedPrototype, type NodePreviewProjection } from "./react-flow-adapter";
import type { WorkspaceAction, WorkspaceState } from "./workspace-state";
import { HtmlAppCanvas } from "./HtmlAppCanvas";
import { HtmlDesignPagePicker } from "./HtmlDesignPagePicker";
import { DeviceFrame, DeviceFramePicker } from "./DeviceFrame";
import { GenerationPages } from "./GenerationPages";
import { GenerationActivity } from "./GenerationActivity";

import { parseResourceDrag, RESOURCE_DRAG_TYPE, type ResourceSource } from "./resource-library";

export interface CanvasNavigationTarget { nodeId: string; requestId: number }
interface CanvasProps {
  onOpenNative?(prototype: Prototype): void;
  onOpenNativeEditor?(prototypeId: string): void;
  keepHtmlFramesMounted?: boolean;
  state: WorkspaceState;
  dispatch: Dispatch<WorkspaceAction>;
  readOnly?: boolean;
  showMiniMap?: boolean;
  navigationTarget?: CanvasNavigationTarget;
  onToggleFrame(frame: CanvasFrame): void;
  onBookmarkFrame(frame: CanvasFrame): void;
  onMoveFrame(frame: CanvasFrame, x: number, y: number): void;
  onDropResource?(source: ResourceSource, anchor: Point): void;
  onMovePrototype?(prototype: Prototype, x: number, y: number): void;
  comments?: CanvasCommentThread[];
  activeCommentId?: string;
  commentPlacementActive?: boolean;
  canComment?: boolean;
  onPlaceComment?(anchor: CanvasCommentAnchor): void;
  onSelectComment?(threadId: string): void;
  presence?: ProjectMemberPresence[];
  selfActorId?: string;
  presenceStatus?: "disabled" | "connecting" | "live" | "retrying";
  agentJobs?: AgentJobPresence[];
  onPresenceCursor?(point?: Point): void;
  onPresenceViewport?(viewport: FlowViewport): void;
}
interface PresenceSelectionVisual {
  actorId: string;
  displayName: string;
  color: string;
  nodeCount: number;
}
type StartNodeDragHandler = (event: ReactPointerEvent, prototypeId: string, pageId: string | undefined, node: { id: string; x: number; y: number }, coordinateScale?: number) => void;
const NOOP_START_NODE_DRAG: StartNodeDragHandler = () => undefined;
const StartNodeDragContext = createContext<StartNodeDragHandler>(NOOP_START_NODE_DRAG);

interface PrototypeNodeData extends Record<string, unknown> {
  onOpenNative?: (prototype: Prototype) => void;
  onOpenNativeEditor?: (prototypeId: string) => void;
  prototype: Prototype;
  focused: boolean;
  selectedNodeIds: string[];
  nodePreview: Record<string, Point>;
  readOnly: boolean;
  dispatch: Dispatch<WorkspaceAction>;
  presenceSelections: PresenceSelectionVisual[];
  startNodeDrag?: StartNodeDragHandler;
}
type PrototypeFlowNode = Node<PrototypeNodeData, "prototype">;
interface FrameNodeData extends Record<string, unknown> {
  frame: CanvasFrame;
  readOnly: boolean;
  onToggle(frame: CanvasFrame): void;
  onBookmark(frame: CanvasFrame): void;
}
type FrameFlowNode = Node<FrameNodeData, "frame">;
interface CommentNodeData extends Record<string, unknown> {
  thread: CanvasCommentThread;
  sequence: number;
  active: boolean;
  onSelect(threadId: string): void;
}
type CommentFlowNode = Node<CommentNodeData, "comment">;
interface PresenceCursorNodeData extends Record<string, unknown> {
  actorId: string;
  displayName: string;
  role: ProjectMemberPresence["role"];
  color: string;
}
type PresenceCursorFlowNode = Node<PresenceCursorNodeData, "presence">;
type CanvasFlowNode = PrototypeFlowNode | FrameFlowNode | CommentFlowNode | PresenceCursorFlowNode;

function isPrototypeFlowNode(node: CanvasFlowNode): node is PrototypeFlowNode {
  return node.type === "prototype";
}

const EMPTY_PRESENCE_MAP: ReadonlyMap<string, PresenceSelectionVisual[]> = new Map();

function CanvasInitializationState({ initialViewportReady, virtualizationEnabled }: { initialViewportReady: boolean; virtualizationEnabled: boolean }) {
  // React Flow's cached nodesInitialized flag can be true before handle bounds exist.
  // Cache the last nodeLookup identity so 60fps pan/zoom ticks do zero O(N) scans.
  const store = useStoreApi();
  const cacheRef = useRef<{ lookup: unknown; initialized: boolean }>({ lookup: undefined, initialized: false });
  const subscribe = useCallback((listener: () => void) => store.subscribe(listener), [store]);
  const getSnapshot = useCallback(() => {
    const lookup = store.getState().nodeLookup;
    if (cacheRef.current.lookup === lookup && cacheRef.current.initialized) return true;
    const next = canvasNodesInitialized(lookup.values());
    cacheRef.current = { lookup, initialized: next };
    return next;
  }, [store]);
  const nodesInitialized = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const { viewportInitialized } = useReactFlow();
  const paneSized = useStore((state) => state.width > 0 && state.height > 0);
  return <span hidden data-canvas-initialized={initialViewportReady && nodesInitialized && viewportInitialized && paneSized} data-canvas-virtualization-enabled={virtualizationEnabled} />;
}

async function fitReadableBounds(instance: ReactFlowInstance<CanvasFlowNode>, bounds: ReturnType<typeof prototypeFocusBounds>, padding: number, maxZoom: number): Promise<void> {
  await instance.fitBounds(bounds, { padding });
  if (instance.getViewport().zoom <= maxZoom) return;
  await instance.setCenter(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2, { zoom: maxZoom });
}

function nodeStyle(node: UiNode, preview?: Point, experience?: UiExperience): CSSProperties {
  if (node.controlType === "input") {
    return { left: preview?.x ?? node.x, top: preview?.y ?? node.y, width: node.width, height: node.height };
  }
  const presentation = resolveUiPresentation({ background: node.fill, color: node.color, ...node.presentation }, experience);
  const fontSize = presentation.fontSize ?? node.fontSize ?? 16;
  const lineClamp = Math.max(1, Math.floor((node.height + .5) / (fontSize * (presentation.lineHeight ?? 1.3))));
  return { left: preview?.x ?? node.x, top: preview?.y ?? node.y, width: node.width, height: node.height, background: presentation.background ?? node.fill, color: presentation.color ?? node.color, fontSize, borderRadius: presentation.radius ?? node.borderRadius ?? 10, fontFamily: presentation.fontFamily, fontWeight: presentation.fontWeight, lineHeight: presentation.lineHeight, textAlign: presentation.align, ...(presentation.borderColor === undefined ? {} : { border: `1px solid ${presentation.borderColor}` }), "--node-line-clamp": lineClamp } as CSSProperties;
}

function readEditableText(element: HTMLElement): string {
  if (typeof element.innerText === "string" && element.innerText.includes("\n")) {
    return element.innerText.replaceAll("\r\n", "\n");
  }
  if (element.querySelector("br, div, p") !== null) {
    const lines: string[] = [];
    let current = "";
    const flush = () => {
      lines.push(current);
      current = "";
    };
    for (const child of Array.from(element.childNodes)) {
      if (child.nodeType === 3) {
        current += child.textContent ?? "";
      } else if (child instanceof HTMLElement) {
        if (child.tagName === "BR") {
          flush();
        } else {
          if (current.length > 0) flush();
          lines.push((child.textContent ?? "").replaceAll("\r\n", "\n"));
        }
      }
    }
    if (current.length > 0 || lines.length === 0) lines.push(current);
    return lines.join("\n").replace(/\n$/u, "");
  }
  return (element.textContent ?? "").replaceAll("\r\n", "\n");
}

interface UiNodeViewProps {
  node: UiNode; prototypeId: string; pageId?: string; root?: boolean; selected: boolean; preview?: Point;
  mobile?: boolean; readOnly: boolean;
  experience?: UiExperience;
  onPointerDown(event: ReactPointerEvent, node: UiNode): void; dispatch: Dispatch<WorkspaceAction>;
}

function UiNodeViewComponent({ node, prototypeId, pageId, root, mobile, selected, preview, readOnly, experience, onPointerDown, dispatch }: UiNodeViewProps) {
  const editable = !readOnly && (node.kind === "text" || node.kind === "component" || node.kind === "shape");
  const fallbackText = node.label || (node.kind === "shape" ? "Editable shape" : "Text");
  const text = <span contentEditable={editable && selected} suppressContentEditableWarning onPointerDown={(event) => { if (editable && selected) event.stopPropagation(); }} onBlur={(event) => {
    if (!editable) return;
    const raw = readEditableText(event.currentTarget);
    if (raw.trim() === "") {
      event.currentTarget.textContent = node.text ?? fallbackText;
      return;
    }
    dispatch({ type: "updateNode", prototypeId, ...(pageId === undefined ? {} : { pageId }), nodeId: node.id, fields: { text: raw } });
  }}>{node.text ?? node.label}</span>;
  const legacyMobile = mobile && experience === undefined;
  const inputStyle = node.controlType === "input" ? resolveUiPresentation({ background: node.fill, color: node.color, ...node.presentation }, experience) : undefined;
  const controlStyle: CSSProperties | undefined = inputStyle === undefined ? undefined : { background: inputStyle.background, color: inputStyle.color, borderColor: inputStyle.borderColor, borderRadius: inputStyle.radius, fontSize: inputStyle.fontSize, fontFamily: inputStyle.fontFamily, fontWeight: inputStyle.fontWeight, lineHeight: inputStyle.lineHeight, textAlign: inputStyle.align };
  const initialFieldValue = node.controlType === "input" ? (experience?.initialState?.[node.fieldName ?? node.id] ?? "") : "";
  const hasEmptySelectOption = node.options?.some((option) => option.value === "") ?? false;
  const selectValue = node.controlType === "input" && node.inputType === "select"
    ? (node.options?.some((option) => option.value === initialFieldValue)
        ? initialFieldValue
        : !hasEmptySelectOption && initialFieldValue === ""
          ? ""
          : (node.options?.[0]?.value ?? ""))
    : "";
  const content = node.kind === "image" ? <span className="image-placeholder" role="img" aria-label={`Image placeholder: ${node.alt ?? node.label}`}><ImageIcon aria-hidden="true" /><small>Image placeholder · {node.alt ?? node.label}</small></span>
    : node.controlType === "input" ? <label className="canvas-input-preview"><span>{node.inputLabel ?? node.label}{node.required ? " *" : ""}</span>{node.inputType === "select" ? <select style={controlStyle} aria-label={node.inputLabel ?? node.label} tabIndex={-1} value={selectValue} onChange={() => undefined}>{hasEmptySelectOption ? null : <option value="">{node.text ?? node.label}</option>}{node.options?.map((option) => <option value={option.value} key={option.value}>{option.label}</option>)}</select> : <input style={controlStyle} aria-label={node.inputLabel ?? node.label} placeholder={node.text ?? node.label} value={initialFieldValue} type={node.inputType ?? "text"} readOnly tabIndex={-1} />}{node.helpText === undefined ? null : <small>{node.helpText}</small>}</label>
    : node.kind === "container" ? legacyMobile && root !== true ? <LegacyMobileWidget variant="card" /> : null
      : legacyMobile && node.kind === "component" ? <LegacyMobileWidget variant="button">{text}</LegacyMobileWidget>
        : mobile && node.kind === "icon" ? <LegacyMobileWidget variant="chip">{text}</LegacyMobileWidget>
          : mobile && node.kind === "text" && (node.fontSize ?? 0) >= 20 ? <LegacyMobileWidget variant="title">{text}</LegacyMobileWidget>
            : text;
  const draggableHandle = !readOnly && selected && (editable || (node.kind === "container" && root !== true));
  return <div className={`ui-node nodrag ${node.kind}${legacyMobile ? " mobile-library" : ""}${node.controlType === "input" ? " input-control" : ""}${root === true ? " root-container" : ""}${selected ? " selected" : ""}${node.locked === true ? " locked" : ""}`} style={nodeStyle(node, preview, experience)} data-render-object={node.id} data-control-type={node.controlType} onPointerDown={(event) => onPointerDown(event, node)}>
    {content}
    {draggableHandle ? <span className="node-drag-handle" title="Drag to move" /> : null}
    {node.targetPageId === undefined ? null : <span className="interaction-dot" title="Interactive page link" />}
  </div>;
}

// eslint-disable-next-line react-refresh/only-export-components -- regression-tested memo boundary for drag performance
export function uiNodeViewPropsEqual(previous: UiNodeViewProps, next: UiNodeViewProps): boolean {
  return previous.node === next.node
    && previous.prototypeId === next.prototypeId
    && previous.pageId === next.pageId
    && previous.root === next.root
    && previous.mobile === next.mobile
    && previous.experience === next.experience
    && previous.selected === next.selected
    && previous.preview === next.preview
    && previous.readOnly === next.readOnly
    && previous.onPointerDown === next.onPointerDown
    && previous.dispatch === next.dispatch;
}

const UiNodeView = memo(UiNodeViewComponent, uiNodeViewPropsEqual);

const UiPageView = memo(function UiPageView({ page, prototype, focused, selectedNodeIds, nodePreview, readOnly, startNodeDrag, dispatch }: {
  page: UiPage; prototype: UiPrototype; focused: boolean; selectedNodeIds: string[]; nodePreview: Record<string, Point>;
  readOnly: boolean;
  startNodeDrag(event: ReactPointerEvent, prototypeId: string, pageId: string | undefined, node: { id: string; x: number; y: number }, coordinateScale?: number): void; dispatch: Dispatch<WorkspaceAction>;
}) {
  const selectedNodeIdsRef = useRef(selectedNodeIds);
  useLayoutEffect(() => { selectedNodeIdsRef.current = selectedNodeIds; }, [selectedNodeIds]);
  const selectedSet = useMemo(() => selectedNodeIds.length === 0 ? EMPTY_STRING_SET : new Set(selectedNodeIds), [selectedNodeIds]);
  const rootSet = useMemo(() => page.rootNodeIds === undefined ? undefined : new Set(page.rootNodeIds), [page.rootNodeIds]);
  const onNodePointerDown = useCallback((event: ReactPointerEvent, selectedNode: UiNode) => {
    if (selectedNode.locked === true) return;
    event.stopPropagation();
    const additive = event.metaKey || event.ctrlKey || event.shiftKey;
    if (shouldDispatchNodeSelection(selectedNodeIdsRef.current, selectedNode.id, additive)) {
      dispatch({ type: "selectNode", prototypeId: prototype.id, pageId: page.id, nodeId: selectedNode.id, additive });
    }
    if (!readOnly) startNodeDrag(event, prototype.id, page.id, selectedNode);
  }, [dispatch, page.id, prototype.id, readOnly, startNodeDrag]);
  return <DeviceFrame deviceFrame={prototype.deviceFrame} viewport={{ width: page.width, height: page.height }}><article className={`page-frame nodrag ${prototype.kind}${prototype.activePageId === page.id ? " active" : ""}`} style={{ width: page.width, height: page.height, background: page.background }} onPointerDown={(event) => {
    if (!focused || event.target !== event.currentTarget) return;
    event.stopPropagation();
    dispatch({ type: "setActivePage", prototypeId: prototype.id, pageId: page.id });
    dispatch({ type: "clearNodeSelection" });
  }}>
    <div className="page-label">{page.name}</div>
    {page.nodes.map((node) => <UiNodeView key={node.id} node={node} prototypeId={prototype.id} pageId={page.id} mobile={prototype.kind === "mobile"} experience={prototype.experience} root={rootSet !== undefined ? rootSet.has(node.id) : (node.parentId === undefined && node.kind === "container")} selected={selectedSet.has(node.id)} preview={nodePreview[node.id]} readOnly={readOnly} dispatch={dispatch} onPointerDown={onNodePointerDown} />)}
  </article></DeviceFrame>;
});

export function DiagramNodeShape({ node, maxSequenceMessageY = 0 }: { node: DiagramNode; maxSequenceMessageY?: number }) {
  const centerX = node.x + node.width / 2;
  const centerY = node.y + node.height / 2;
  if (node.shape === "boundary") return <rect className="diagram-boundary-shape" x={node.x} y={node.y} width={node.width} height={node.height} rx={16} />;
  if (node.shape === "ellipse") return <ellipse cx={node.x + node.width / 2} cy={node.y + node.height / 2} rx={node.width / 2} ry={node.height / 2} />;
  if (node.shape === "diamond") return <polygon points={`${centerX},${node.y} ${node.x + node.width},${centerY} ${centerX},${node.y + node.height} ${node.x},${centerY}`} />;
  if (node.shape === "database") return <><rect x={node.x} y={node.y + 8} width={node.width} height={Math.max(0, node.height - 16)} /><ellipse cx={node.x + node.width / 2} cy={node.y + 8} rx={node.width / 2} ry={8} /><ellipse cx={node.x + node.width / 2} cy={node.y + node.height - 8} rx={node.width / 2} ry={8} /></>;
  if (node.shape === "lifeline") {
    const x = node.x + node.width / 2;
    const headerHeight = Math.min(42, node.height);
    const endY = diagramSequenceLifelineEndY(node, maxSequenceMessageY);
    return <><rect x={node.x} y={node.y} width={node.width} height={headerHeight} rx={8} /><line className="lifeline" x1={x} y1={node.y + headerHeight} x2={x} y2={endY} /></>;
  }
  if (node.shape === "actor") {
    const actor = diagramActorParts(node);
    return <g className="actor-symbol" style={{ "--actor-stroke-width": actor.strokeWidth } as CSSProperties}>
      <circle cx={actor.head.cx} cy={actor.head.cy} r={actor.head.r} />
      <line x1={actor.body.x1} y1={actor.body.y1} x2={actor.body.x2} y2={actor.body.y2} />
      <line x1={actor.arms.x1} y1={actor.arms.y1} x2={actor.arms.x2} y2={actor.arms.y2} />
      <line x1={actor.leftLeg.x1} y1={actor.leftLeg.y1} x2={actor.leftLeg.x2} y2={actor.leftLeg.y2} />
      <line x1={actor.rightLeg.x1} y1={actor.rightLeg.y1} x2={actor.rightLeg.x2} y2={actor.rightLeg.y2} />
    </g>;
  }
  if (node.shape === "initial") return <circle className="uml-initial" cx={centerX} cy={centerY} r={Math.min(node.width, node.height) * .22} />;
  if (node.shape === "final") return <g className="uml-final"><circle cx={centerX} cy={centerY} r={Math.min(node.width, node.height) * .25} /><circle cx={centerX} cy={centerY} r={Math.min(node.width, node.height) * .13} /></g>;
  if (node.shape === "class" || node.shape === "object") {
    const dividerY = node.y + Math.min(42, node.height / 2);
    return <><rect x={node.x} y={node.y} width={node.width} height={node.height} rx={7} /><line className="classifier-divider" x1={node.x} y1={dividerY} x2={node.x + node.width} y2={dividerY} /></>;
  }
  if (node.shape === "component") return <><rect x={node.x} y={node.y} width={node.width} height={node.height} rx={8} /><g className="component-glyph"><rect x={node.x + node.width - 34} y={node.y + 15} width={18} height={12} rx={2} /><rect x={node.x + node.width - 39} y={node.y + 18} width={9} height={5} rx={1} /><rect x={node.x + node.width - 39} y={node.y + 26} width={9} height={5} rx={1} /></g></>;
  if (node.shape === "artifact" || node.shape === "document") { const fold = Math.min(18, node.width / 3, node.height / 3); return <><path d={`M ${node.x} ${node.y} H ${node.x + node.width - fold} L ${node.x + node.width} ${node.y + fold} V ${node.y + node.height} H ${node.x} Z`} /><path className="artifact-fold" d={`M ${node.x + node.width - fold} ${node.y} V ${node.y + fold} H ${node.x + node.width}`} /></>; }
  if (node.shape === "device") { const depth = Math.min(12, node.width / 4, node.height / 4); return <><path d={`M ${node.x + depth} ${node.y} H ${node.x + node.width} V ${node.y + node.height - depth} L ${node.x + node.width - depth} ${node.y + node.height} H ${node.x} V ${node.y + depth} Z`} /><path className="device-depth" d={`M ${node.x} ${node.y + depth} L ${node.x + depth} ${node.y} M ${node.x + node.width - depth} ${node.y + node.height} L ${node.x + node.width} ${node.y + node.height - depth}`} /></>; }
  if (node.shape === "package") return <path d={diagramPackagePath(node)} />;
  if (node.shape === "port") return <rect x={node.x} y={node.y} width={node.width} height={node.height} rx={3} />;
  if (node.shape === "topic") return <rect x={node.x} y={node.y} width={node.width} height={node.height} rx={Math.min(28, node.height / 2)} />;
  if (node.shape === "start") return <rect x={node.x} y={node.y} width={node.width} height={node.height} rx={node.height / 2} />;
  return <rect x={node.x} y={node.y} width={node.width} height={node.height} rx={node.shape === "rounded" ? 8 : 3} />;
}

export function DiagramNodeLabel({ node, editing, onBlur }: { node: DiagramNode; editing: boolean; onBlur(label: string): void }) {
  if (node.shape === "initial" || node.shape === "final" || node.shape === "port") return null;
  const commitBlur = (element: HTMLDivElement) => {
    const nextLabel = readEditableText(element);
    if (nextLabel.trim().length === 0) {
      element.textContent = node.label;
      return;
    }
    onBlur(nextLabel);
  };
  if ((node.shape === "class" || node.shape === "object") && !editing) {
    const [headerLine = "", ...bodyLines] = node.label.split("\n");
    const headerHeight = Math.min(42, node.height / 2);
    const bodyHeight = Math.max(0, node.height - headerHeight);
    return <>
      <foreignObject className="diagram-label-object classifier-header-object nodrag" x={node.x} y={node.y} width={node.width} height={headerHeight}>
        <div className="classifier-header">{headerLine}</div>
      </foreignObject>
      {bodyHeight > 0 && bodyLines.length > 0 ? <foreignObject className="diagram-label-object classifier-body-object nodrag" x={node.x} y={node.y + headerHeight} width={node.width} height={bodyHeight}>
        <div className="classifier-body">{bodyLines.join("\n")}</div>
      </foreignObject> : null}
    </>;
  }
  const boundary = node.shape === "boundary";
  const actor = node.shape === "actor";
  const lifeline = node.shape === "lifeline";
  const pkg = node.shape === "package";
  const actorParts = actor ? diagramActorParts(node) : undefined;
  const tabHeight = pkg ? Math.min(18, Math.max(0, node.height) * 0.35) : 0;
  const x = boundary ? node.x + 16 : actorParts ? actorParts.labelBox.x : node.x;
  const y = boundary ? node.y + 10 : actorParts ? actorParts.labelBox.y : lifeline ? node.y + 4 : pkg ? node.y + tabHeight : node.y;
  const width = boundary ? Math.max(0, node.width - 32) : actorParts ? actorParts.labelBox.width : node.width;
  const height = boundary ? Math.min(24, node.height) : actorParts ? actorParts.labelBox.height : lifeline ? Math.min(34, node.height) : pkg ? Math.max(12, node.height - tabHeight) : node.height;
  return <foreignObject className="diagram-label-object nodrag" x={x} y={y} width={width} height={height}><div contentEditable={editing} suppressContentEditableWarning style={actorParts === undefined ? undefined : { fontSize: `${actorParts.labelBox.fontSize}px` }} onPointerDown={(event) => { if (editing) event.stopPropagation(); }} onBlur={(event) => commitBlur(event.currentTarget)}>{node.label}</div></foreignObject>;
}

function positionedDiagramNode(node: DiagramNode, preview?: Point): DiagramNode {
  return preview === undefined ? node : { ...node, x: preview.x, y: preview.y };
}

const DiagramNodeView = memo(function DiagramNodeView({ node, preview, selected, editing, maxSequenceMessageY, onPointerDown, onBlurLabel }: {
  node: DiagramNode;
  preview?: Point;
  selected: boolean;
  editing: boolean;
  maxSequenceMessageY: number;
  onPointerDown(event: ReactPointerEvent, node: DiagramNode): void;
  onBlurLabel(nodeId: string, label: string): void;
}) {
  const positioned = positionedDiagramNode(node, preview);
  return <g className={`diagram-node ${node.semanticType} nodrag${selected ? " selected" : ""}`} style={{ "--diagram-node-fill": node.fill, "--diagram-node-stroke": node.stroke, "--diagram-node-color": node.color } as CSSProperties} data-render-object={node.id} onPointerDown={(event) => onPointerDown(event, node)}>
    <title>{node.label}</title>
    <DiagramNodeShape node={positioned} maxSequenceMessageY={maxSequenceMessageY} />
    <DiagramNodeLabel node={positioned} editing={editing} onBlur={(label) => onBlurLabel(node.id, label)} />
  </g>;
});

const DiagramEdgeView = memo(function DiagramEdgeView({ edge, index, diagramType, source, target, sourcePreview, targetPreview, selected, markerId, prototypeId, dispatch }: {
  edge: DiagramPrototype["edges"][number];
  index: number;
  diagramType: DiagramPrototype["diagramType"];
  source: DiagramNode;
  target: DiagramNode;
  sourcePreview?: Point;
  targetPreview?: Point;
  selected: boolean;
  markerId: string;
  prototypeId: string;
  dispatch: Dispatch<WorkspaceAction>;
}) {
  const positionedSource = positionedDiagramNode(source, sourcePreview);
  const positionedTarget = positionedDiagramNode(target, targetPreview);
  const route = diagramEdgeRoute(diagramType, positionedSource, positionedTarget, index);
  const dashed = isDiagramEdgeDashed(edge);
  const labelAnchorStart = positionedSource.id === positionedTarget.id && diagramType === "sequence";
  return <g className={selected ? "selected" : ""} data-render-object={edge.id} onPointerDown={(event) => {
    event.stopPropagation();
    dispatch({ type: "selectNode", prototypeId, nodeId: edge.id, additive: event.metaKey || event.ctrlKey || event.shiftKey });
  }}>
    <path className="diagram-edge-hit" d={route.path} />
    <path className={`diagram-edge${dashed ? " dashed" : ""}`} d={route.path} markerEnd={edge.kind === "association" ? undefined : `url(#${markerId})`} />
    {edge.label === undefined ? null : <text className={`edge-label${labelAnchorStart ? " start" : ""}`} x={route.label.x} y={route.label.y}>{edge.label}</text>}
  </g>;
});

export const DiagramView = memo(function DiagramView({ prototype, focused, selectedNodeIds, nodePreview, readOnly, startNodeDrag, dispatch }: {
  prototype: DiagramPrototype; focused: boolean; selectedNodeIds: string[]; nodePreview: Record<string, Point>;
  readOnly: boolean;
  startNodeDrag(event: ReactPointerEvent, prototypeId: string, pageId: string | undefined, node: { id: string; x: number; y: number }, coordinateScale?: number): void; dispatch: Dispatch<WorkspaceAction>;
}) {
  const nodes = useMemo(() => new Map(prototype.nodes.map((node) => [node.id, node])), [prototype.nodes]);
  const { boundaries, foreground } = useMemo(() => {
    const boundaryList: DiagramNode[] = [];
    const foregroundList: DiagramNode[] = [];
    for (let i = 0; i < prototype.nodes.length; i += 1) {
      const node = prototype.nodes[i]!;
      if (node.shape === "boundary") boundaryList.push(node);
      else foregroundList.push(node);
    }
    return { boundaries: boundaryList, foreground: foregroundList };
  }, [prototype.nodes]);
  const { bounds, maxSequenceMessageY } = useMemo(() => {
    const positionedNodes = prototype.nodes.map((node) => positionedDiagramNode(node, nodePreview[node.id]));
    const positionedMap = new Map(positionedNodes.map((node) => [node.id, node]));
    let maxMsgY = 0;
    if (prototype.diagramType === "sequence") {
      for (let index = 0; index < prototype.edges.length; index += 1) {
        const edge = prototype.edges[index]!;
        const source = positionedMap.get(edge.sourceId);
        const target = positionedMap.get(edge.targetId);
        if (source === undefined || target === undefined) continue;
        const msgY = diagramSequenceMessageY(source, target, index);
        if (msgY > maxMsgY) maxMsgY = msgY;
      }
    }
    return {
      bounds: diagramSvgBounds({
        title: prototype.title,
        diagramType: prototype.diagramType,
        width: prototype.width,
        height: prototype.height,
        nodes: positionedNodes,
        edges: prototype.edges,
      }),
      maxSequenceMessageY: maxMsgY,
    };
  }, [nodePreview, prototype.diagramType, prototype.edges, prototype.height, prototype.nodes, prototype.title, prototype.width]);
  const selectedSet = useMemo(() => selectedNodeIds.length === 0 ? EMPTY_STRING_SET : new Set(selectedNodeIds), [selectedNodeIds]);
  const selectedNodeIdsRef = useRef(selectedNodeIds);
  useLayoutEffect(() => { selectedNodeIdsRef.current = selectedNodeIds; }, [selectedNodeIds]);
  const scaleX = bounds.width / Math.max(1, prototype.width);
  const scaleY = bounds.height / Math.max(1, prototype.height);
  const diagramScale = Math.max(scaleX, scaleY);
  const diagramScaleRef = useRef(diagramScale);
  useLayoutEffect(() => { diagramScaleRef.current = diagramScale; }, [diagramScale]);
  const onNodePointerDown = useCallback((event: ReactPointerEvent, node: DiagramNode) => {
    if (node.locked === true) return;
    event.stopPropagation();
    const additive = event.metaKey || event.ctrlKey || event.shiftKey;
    if (shouldDispatchNodeSelection(selectedNodeIdsRef.current, node.id, additive)) {
      dispatch({ type: "selectNode", prototypeId: prototype.id, nodeId: node.id, additive });
    }
    if (!readOnly) startNodeDrag(event, prototype.id, undefined, node, diagramScaleRef.current);
  }, [dispatch, prototype.id, readOnly, startNodeDrag]);
  const onBlurLabel = useCallback((nodeId: string, label: string) => {
    dispatch({ type: "updateDiagramNode", nodeId, label });
  }, [dispatch]);
  const markerId = useMemo(() => `arrow-${prototype.id.replaceAll(/[^a-z0-9_-]/gi, "-")}`, [prototype.id]);
  const selectedEdge = useMemo(
    () => selectedNodeIds.length === 1 ? prototype.edges.find((edge) => edge.id === selectedNodeIds[0]) : undefined,
    [prototype.edges, selectedNodeIds],
  );
  const renderNode = (node: DiagramNode) => {
    const isSelected = selectedSet.has(node.id);
    return <DiagramNodeView key={node.id} node={node} preview={nodePreview[node.id]} selected={isSelected} editing={!readOnly && focused && isSelected} maxSequenceMessageY={maxSequenceMessageY} onPointerDown={onNodePointerDown} onBlurLabel={onBlurLabel} />;
  };
  return <div className="diagram-surface-shell nodrag" style={{ width: prototype.width, height: prototype.height }}>
    <svg className="diagram-surface nodrag" width={prototype.width} height={prototype.height} viewBox={`${bounds.x} ${bounds.y} ${bounds.width} ${bounds.height}`} preserveAspectRatio="xMidYMid meet">
      <defs><marker id={markerId} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" /></marker></defs>
      {boundaries.map(renderNode)}
      {prototype.edges.map((edge, index) => {
        const source = nodes.get(edge.sourceId); const target = nodes.get(edge.targetId);
        if (source === undefined || target === undefined) return null;
        return <DiagramEdgeView key={edge.id} edge={edge} index={index} diagramType={prototype.diagramType} source={source} target={target} sourcePreview={nodePreview[source.id]} targetPreview={nodePreview[target.id]} selected={selectedSet.has(edge.id)} markerId={markerId} prototypeId={prototype.id} dispatch={dispatch} />;
      })}
      {foreground.map(renderNode)}
    </svg>
    {!readOnly && selectedEdge !== undefined ? <div className="diagram-edge-inspector nodrag" onPointerDown={(event) => event.stopPropagation()}>
      <label>Connector
        <select aria-label="Connector kind" value={selectedEdge.kind} disabled={prototype.diagramType === "sequence"} onChange={(event) => dispatch({ type: "updateDiagramEdge", edgeId: selectedEdge.id, kind: event.target.value as DiagramPrototype["edges"][number]["kind"] })}>
          {(["association", "flow", "message", "dependency"] as const).map((kind) => <option key={kind} value={kind} disabled={prototype.diagramType === "sequence" && kind !== "message"}>{kind}</option>)}
        </select>
      </label>
      <label>Label
        <input aria-label="Connector label" key={`${selectedEdge.id}:${selectedEdge.label ?? ""}`} defaultValue={selectedEdge.label ?? ""} placeholder="Optional label" onBlur={(event) => dispatch({ type: "updateDiagramEdge", edgeId: selectedEdge.id, label: event.target.value })} onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); }} />
      </label>
    </div> : null}
  </div>;
});

function resolveBlueprintVariant(kind: PrototypeKind | DiagramType | undefined, size: Size): "mobile" | "web" | "diagram" | "visual" {
  if (kind === "mobile" || (kind === undefined && size.width <= 460 && size.height >= 640)) return "mobile";
  if (kind === "web") return "web";
  if (kind === "poster" || kind === "scene") return "visual";
  return "diagram";
}

function SurfaceKindGlyph({ kind }: { kind: PrototypeKind | DiagramType }) {
  if (kind === "mobile") return <Smartphone size={13} aria-hidden="true" />;
  if (kind === "web") return <Globe size={13} aria-hidden="true" />;
  if (kind === "poster" || kind === "scene") return <Layers3 size={13} aria-hidden="true" />;
  return <Workflow size={13} aria-hidden="true" />;
}

function GenerationBlueprint({ variant }: { variant: "mobile" | "web" | "diagram" | "visual" }) {
  if (variant === "mobile") {
    return <div className="generation-blueprint mobile" aria-hidden="true">
      <div className="blueprint-device-shell">
        <div className="blueprint-island" />
        <div className="blueprint-hero-card"><span className="blueprint-pill" /><span className="blueprint-bar wide" /><span className="blueprint-bar medium" /></div>
        <div className="blueprint-stat-grid"><div /><div /></div>
        <div className="blueprint-feed-card"><span className="blueprint-bar short" /><span className="blueprint-bar full" /></div>
        <div className="blueprint-tabbar"><i /><i /><i /><i /></div>
      </div>
    </div>;
  }
  if (variant === "web") {
    return <div className="generation-blueprint web" aria-hidden="true">
      <div className="blueprint-browser-shell">
        <div className="blueprint-browser-bar"><i /><i /><i /><span /></div>
        <div className="blueprint-web-body">
          <div className="blueprint-web-sidebar"><span /><span /><span /><span /></div>
          <div className="blueprint-web-main">
            <div className="blueprint-hero-card"><span className="blueprint-pill" /><span className="blueprint-bar wide" /></div>
            <div className="blueprint-stat-grid three"><div /><div /><div /></div>
          </div>
        </div>
      </div>
    </div>;
  }
  if (variant === "visual") {
    return <div className="generation-blueprint visual" aria-hidden="true">
      <div className="blueprint-visual-frame"><div className="blueprint-orbit" /><div className="blueprint-focal-ring" /></div>
    </div>;
  }
  return <div className="generation-blueprint diagram" aria-hidden="true">
    <div className="blueprint-node-cluster">
      <div className="blueprint-node top" /><div className="blueprint-connector vertical" />
      <div className="blueprint-node-row"><div className="blueprint-node" /><div className="blueprint-connector horizontal" /><div className="blueprint-node accent" /><div className="blueprint-connector horizontal" /><div className="blueprint-node" /></div>
    </div>
  </div>;
}

export const BlankView = memo(function BlankView({ prototype, selectedNodeIds = EMPTY_SELECTED_IDS, nodePreview = EMPTY_NODE_PREVIEW, readOnly = false, startNodeDrag, dispatch }: {
  prototype: Prototype; focused?: boolean; selectedNodeIds?: string[]; nodePreview?: Record<string, Point>;
  readOnly?: boolean;
  startNodeDrag?: PrototypeNodeData["startNodeDrag"]; dispatch?: Dispatch<WorkspaceAction>;
}) {
  const size = prototypeSize(prototype);
  const selectedNodeIdsRef = useRef(selectedNodeIds);
  useLayoutEffect(() => { selectedNodeIdsRef.current = selectedNodeIds; }, [selectedNodeIds]);
  const selectedSet = useMemo(() => selectedNodeIds.length === 0 ? EMPTY_STRING_SET : new Set(selectedNodeIds), [selectedNodeIds]);
  const onNodePointerDown = useCallback((event: ReactPointerEvent, selectedNode: UiNode) => {
    if (selectedNode.locked === true || dispatch === undefined || startNodeDrag === undefined) return;
    event.stopPropagation();
    const additive = event.metaKey || event.ctrlKey || event.shiftKey;
    if (shouldDispatchNodeSelection(selectedNodeIdsRef.current, selectedNode.id, additive)) {
      dispatch({ type: "selectNode", prototypeId: prototype.id, nodeId: selectedNode.id, additive });
    }
    if (!readOnly) startNodeDrag(event, prototype.id, undefined, selectedNode);
  }, [dispatch, prototype.id, readOnly, startNodeDrag]);
  if ((prototype.status === "generating" || prototype.status === "failed" || prototype.status === "interrupted") && prototype.generationPages?.length) return <GenerationPages prototype={prototype} />;
  if (prototype.status === "generating" || prototype.status === "failed" || prototype.status === "interrupted") {
    const failed = prototype.status !== "generating";
    const blueprintVariant = resolveBlueprintVariant(prototype.placeholderKind ?? (prototype.kind === "blank" ? undefined : prototype.kind), size);
    return <div className={`blank-surface generation-surface nodrag ${prototype.status} blueprint-${blueprintVariant}`} style={{ width: size.width, height: size.height }}>
      <GenerationBlueprint variant={blueprintVariant} />
      <section className="canvas-generation-placeholder" role={failed ? "alert" : "status"}>
        {failed ? <CircleAlert className="canvas-generation-error" size={32} aria-hidden="true" /> : <span className="canvas-generation-spinner" aria-hidden="true" />}
        <div><strong>{failed ? generationInterruptionLabel(prototype) : "Creating"}</strong><p>{prototype.generationLabel ?? (failed ? "The request could not be completed." : "Analyzing your request")}</p></div>
        <GenerationActivity prototype={prototype} />
      </section>
    </div>;
  }
  if (prototype.kind !== "blank") return <div className="blank-surface nodrag" style={{ width: size.width, height: size.height }}><span>{prototype.generationLabel ?? "Blank canvas"}</span></div>;
  return <div className="blank-surface editable nodrag" style={{ width: size.width, height: size.height }}>{prototype.nodes.length === 0 ? <span>Blank canvas</span> : null}{prototype.nodes.map((node) => <UiNodeView key={node.id} node={node} prototypeId={prototype.id} selected={selectedSet.has(node.id)} preview={nodePreview[node.id]} readOnly={readOnly} dispatch={dispatch as Dispatch<WorkspaceAction>} onPointerDown={onNodePointerDown} />)}</div>;
});

export function PrototypeNodeComponent({ data, selected }: NodeProps<PrototypeFlowNode>) {
  const contextStartNodeDrag = useContext(StartNodeDragContext);
  const { prototype, focused, selectedNodeIds, nodePreview, readOnly, dispatch, startNodeDrag: dataStartNodeDrag, presenceSelections, onOpenNative, onOpenNativeEditor } = data;
  const startNodeDrag = dataStartNodeDrag ?? contextStartNodeDrag;
  const showGenerationState = prototype.status === "generating" || prototype.status === "failed" || prototype.status === "interrupted";
  const handleOpenNative = useMemo(
    () => onOpenNativeEditor !== undefined
      ? () => onOpenNativeEditor(prototype.id)
      : onOpenNative === undefined
        ? undefined
        : () => onOpenNative(prototype),
    [onOpenNative, onOpenNativeEditor, prototype],
  );
  const handleHtmlInteract = useCallback(() => {
    dispatch({ type: "selectPrototype", prototypeId: prototype.id });
    dispatch({ type: "focusPrototype", prototypeId: prototype.id });
  }, [dispatch, prototype.id]);
  const handleDoubleClick = useCallback((event: ReactMouseEvent) => {
    event.stopPropagation();
    if (isNativePrototype(prototype)) {
      if (onOpenNativeEditor !== undefined) {
        onOpenNativeEditor(prototype.id);
        return;
      }
      if (onOpenNative !== undefined) {
        onOpenNative(prototype);
        return;
      }
    }
    dispatch({ type: "focusPrototype", prototypeId: prototype.id });
  }, [dispatch, onOpenNative, onOpenNativeEditor, prototype]);
  const surfaceKind = prototype.placeholderKind ?? (prototype.kind === "diagram" ? prototype.diagramType : prototype.kind);
  const frameSize = showGenerationState ? prototypeSize(prototype) : undefined;
  const placeholderKindBadge = surfaceKindBadgeLabel(surfaceKind);
  return <article className={`prototype-frame ${prototype.kind} ${prototype.status}${selected ? " selected" : ""}${focused ? " focused" : ""}`} data-prototype={prototype.id} onDoubleClick={handleDoubleClick}>
    {presenceSelections.length === 0 ? null : <div className="remote-selection-stack" role="group" aria-label={`${countLabel(presenceSelections.length, "collaborator")} selecting this surface`}>{presenceSelections.slice(0, 3).map((presence) => <span key={presence.actorId} style={{ "--presence-color": presence.color } as CSSProperties} title={`${presence.displayName} selected ${presence.nodeCount === 0 ? "this surface" : countLabel(presence.nodeCount, "object")}`}>{presence.displayName.slice(0, 1).toUpperCase()}</span>)}</div>}
    <header className="prototype-chrome" title="Drag boundary"><div><i className="prototype-kind-icon" aria-hidden="true"><SurfaceKindGlyph kind={surfaceKind} /></i><strong>{prototype.title}</strong>{showGenerationState ? <span className="prototype-meta-tag">{placeholderKindBadge !== prototype.title ? `${placeholderKindBadge} · ` : ""}{frameSize!.width}×{frameSize!.height}</span> : <span>{prototype.kind} · v{prototype.version}{prototype.variantModelRoute === undefined ? "" : ` · ${prototype.variantModelRoute.displayName}`}</span>}</div>{!showGenerationState && (prototype.kind === "mobile" || prototype.kind === "web") && prototype.html?.purpose === "design" ? <HtmlDesignPagePicker html={prototype.html} selected={prototype.activePageId} onChange={(pageId) => { dispatch({ type: "setActivePage", prototypeId: prototype.id, pageId }); dispatch({ type: "focusPrototype", prototypeId: prototype.id }); }} /> : null}{!showGenerationState && prototype.kind === "mobile" ? <DeviceFramePicker compact value={prototype.deviceFrame} disabled={readOnly || prototype.locked} onChange={(deviceFrame) => dispatch({ type: "setDeviceFrame", prototypeId: prototype.id, deviceFrame })} /> : null}<div className="prototype-status"><span>{prototype.status === "generating" ? "Creating" : prototype.status === "failed" && prototype.retainedSubmissionId === prototype.id ? "unconfirmed" : prototype.status}</span>{prototype.variantBranchId === undefined ? null : <span>Variant</span>}{prototype.locked ? <span>Locked</span> : null}</div></header>
    {prototype.kind === "poster" || prototype.kind === "scene" || prototype.kind === "unsupported" ? <NativeArtifactCard prototype={prototype} onOpen={handleOpenNative} /> : showGenerationState ? <BlankView prototype={prototype} /> : prototype.kind === "mobile" || prototype.kind === "web" ? (prototype.html !== undefined ? <HtmlAppCanvas prototype={prototype} focused={focused || readOnly} onInteract={handleHtmlInteract} /> : prototype.kind === "mobile" ? <LegacyMobileProvider><div className={`prototype-pages${focused ? " interactive" : ""}${prototype.deviceFrame ? " device-framed-pages" : ""}`}>{prototype.pages.map((page) => <UiPageView key={page.id} page={page} prototype={prototype} focused={focused} selectedNodeIds={selectedNodeIds} nodePreview={nodePreview} readOnly={readOnly} startNodeDrag={startNodeDrag} dispatch={dispatch} />)}</div></LegacyMobileProvider> : <div className={`prototype-pages${focused ? " interactive" : ""}${prototype.deviceFrame ? " device-framed-pages" : ""}`}>{prototype.pages.map((page) => <UiPageView key={page.id} page={page} prototype={prototype} focused={focused} selectedNodeIds={selectedNodeIds} nodePreview={nodePreview} readOnly={readOnly} startNodeDrag={startNodeDrag} dispatch={dispatch} />)}</div>) : prototype.kind === "diagram" ? <DiagramView prototype={prototype} focused={focused} selectedNodeIds={selectedNodeIds} nodePreview={nodePreview} readOnly={readOnly} startNodeDrag={startNodeDrag} dispatch={dispatch} /> : <BlankView prototype={prototype} focused={focused} selectedNodeIds={selectedNodeIds} nodePreview={nodePreview} readOnly={readOnly} startNodeDrag={startNodeDrag} dispatch={dispatch} />}
  </article>;
}

function presenceSelectionsEqual(before: PresenceSelectionVisual[], after: PresenceSelectionVisual[]): boolean {
  if (before === after) return true;
  if (before.length !== after.length) return false;
  for (let i = 0; i < before.length; i += 1) {
    const prev = before[i]!;
    const next = after[i]!;
    if (prev.actorId !== next.actorId || prev.displayName !== next.displayName || prev.color !== next.color || prev.nodeCount !== next.nodeCount) return false;
  }
  return true;
}

interface PrototypeFlowNodeCacheSlot {
  node: PrototypeFlowNode;
}
interface FrameFlowNodeCacheSlot {
  node: FrameFlowNode;
}

const PrototypeNode = memo(PrototypeNodeComponent, (previous, next) => {
  if (previous.selected !== next.selected) return false;
  const before = previous.data;
  const after = next.data;
  return before.prototype === after.prototype
    && before.focused === after.focused
    && before.selectedNodeIds === after.selectedNodeIds
    && before.nodePreview === after.nodePreview
    && before.readOnly === after.readOnly
    && before.onOpenNative === after.onOpenNative
    && before.onOpenNativeEditor === after.onOpenNativeEditor
    && before.dispatch === after.dispatch
    && before.startNodeDrag === after.startNodeDrag
    && presenceSelectionsEqual(before.presenceSelections, after.presenceSelections);
});

const FrameNode = memo(function FrameNode({ data }: NodeProps<FrameFlowNode>) {
  const { frame } = data;
  return <section className={`canvas-frame-node${frame.collapsed ? " collapsed" : ""}`} style={{ width: frame.width, height: frame.collapsed ? 64 : frame.height }}>
    <header className="canvas-frame-chrome" title="Drag Frame">
      <button type="button" disabled={data.readOnly} aria-label={frame.collapsed ? `Expand ${frame.name}` : `Collapse ${frame.name}`} onClick={(event) => { event.stopPropagation(); data.onToggle(frame); }}>{frame.collapsed ? <ChevronRight size={14} /> : <ChevronDown size={14} />}</button>
      <div><strong>{frame.name}</strong><span>{countLabel(frame.childElementIds.length, "surface")}</span></div>
      <button type="button" disabled={data.readOnly} className={frame.bookmarked ? "active" : ""} aria-label={frame.bookmarked ? `Remove bookmark from ${frame.name}` : `Bookmark ${frame.name}`} onClick={(event) => { event.stopPropagation(); data.onBookmark(frame); }}><Bookmark size={14} fill={frame.bookmarked ? "currentColor" : "none"} /></button>
    </header>
  </section>;
});

const CommentNode = memo(function CommentNode({ data }: NodeProps<CommentFlowNode>) {
  const { thread } = data;
  return <button type="button" className={`canvas-comment-marker${data.active ? " active" : ""}${thread.status === "resolved" ? " resolved" : ""}`} aria-label={`Open comment ${data.sequence}`} onClick={(event) => { event.stopPropagation(); data.onSelect(thread.threadId); }}>
    <MessageSquareText size={14} /><span>{data.sequence}</span>
  </button>;
});

const PresenceCursorNode = memo(function PresenceCursorNode({ data }: NodeProps<PresenceCursorFlowNode>) {
  return <div className="remote-cursor" style={{ "--presence-color": data.color } as CSSProperties} aria-label={`${data.displayName} cursor`}><MousePointer2 size={20} fill="currentColor" /><span>{data.displayName}<small>{data.role}</small></span></div>;
});

// eslint-disable-next-line react-refresh/only-export-components -- shared with the focused minimap regression test
export function canvasMiniMapNodeColor(node: Pick<Node, "type" | "data">): string {
  if (node.type === "frame") return "#dde6df";
  if (node.type === "comment") return (node.data as CommentNodeData).thread.status === "open" ? "#1f3a2e" : "#848e87";
  if (node.type === "presence") return (node.data as PresenceCursorNodeData).color;
  const prototype = (node.data as PrototypeNodeData).prototype;
  if (prototype.kind === "diagram") return "#7fa696";
  if (prototype.kind === "mobile") return "#5f8c78";
  if (prototype.kind === "poster") return "#c78b59";
  if (prototype.kind === "scene") return "#5e86b8";
  if (prototype.kind === "blank") return "#a3ada6";
  if (prototype.kind === "unsupported") return "#9b8b9e";
  return "#8db099";
}

// eslint-disable-next-line react-refresh/only-export-components -- visible collaboration chrome has a focused regression test
export function shouldShowPresenceTray(status: NonNullable<CanvasProps["presenceStatus"]>, collaboratorCount: number, agentJobCount: number): boolean {
  return status === "retrying" || collaboratorCount > 0 || agentJobCount > 0;
}

const nodeTypes = { prototype: PrototypeNode, frame: FrameNode, comment: CommentNode, presence: PresenceCursorNode };
const EMPTY_NODE_PREVIEW: Record<string, Point> = {};
const EMPTY_COMMENTS: CanvasCommentThread[] = [];
const EMPTY_PRESENCE_MEMBERS: ProjectMemberPresence[] = [];
const EMPTY_AGENT_JOBS: AgentJobPresence[] = [];
const NOOP_SELECT_COMMENT = () => undefined;

function canvasPropsEqual(previous: CanvasProps, next: CanvasProps): boolean {
  return previous.state.prototypes === next.state.prototypes
    && previous.state.frames === next.state.frames
    && previous.state.selection.prototypeId === next.state.selection.prototypeId
    && previous.state.selection.nodeIds === next.state.selection.nodeIds
    && previous.state.focusedPrototypeId === next.state.focusedPrototypeId
    && previous.state.focusRequestId === next.state.focusRequestId
    && previous.state.busyGenerationIds === next.state.busyGenerationIds
    && previous.dispatch === next.dispatch
    && previous.readOnly === next.readOnly
    && previous.showMiniMap === next.showMiniMap
    && previous.navigationTarget === next.navigationTarget
    && previous.onOpenNative === next.onOpenNative
    && previous.onOpenNativeEditor === next.onOpenNativeEditor
    && previous.keepHtmlFramesMounted === next.keepHtmlFramesMounted
    && previous.onDropResource === next.onDropResource
    && previous.onToggleFrame === next.onToggleFrame
    && previous.onBookmarkFrame === next.onBookmarkFrame
    && previous.onMoveFrame === next.onMoveFrame
    && previous.onMovePrototype === next.onMovePrototype
    && previous.comments === next.comments
    && previous.activeCommentId === next.activeCommentId
    && previous.commentPlacementActive === next.commentPlacementActive
    && previous.canComment === next.canComment
    && previous.onPlaceComment === next.onPlaceComment
    && previous.onSelectComment === next.onSelectComment
    && previous.presence === next.presence
    && previous.selfActorId === next.selfActorId
    && previous.presenceStatus === next.presenceStatus
    && previous.agentJobs === next.agentJobs
    && previous.onPresenceCursor === next.onPresenceCursor
    && previous.onPresenceViewport === next.onPresenceViewport;
}

export const InfiniteCanvas = memo(function InfiniteCanvas({ onOpenNative, onOpenNativeEditor, keepHtmlFramesMounted, onDropResource, state, dispatch, readOnly = false, showMiniMap = false, navigationTarget, onToggleFrame, onBookmarkFrame, onMoveFrame, onMovePrototype, comments = EMPTY_COMMENTS, activeCommentId, commentPlacementActive = false, canComment = false, onPlaceComment, onSelectComment, presence = EMPTY_PRESENCE_MEMBERS, selfActorId, presenceStatus = "disabled", agentJobs = EMPTY_AGENT_JOBS, onPresenceCursor, onPresenceViewport }: CanvasProps) {
  const htmlEditing = useContext(HtmlAppEditingActionsContext);
  const [nodePreview, setNodePreview] = useState<NodePreviewProjection>();
  const [editorActive, setEditorActive] = useState(false);
  const keepHtmlMounted = useMemo(() => {
    if (keepHtmlFramesMounted !== undefined) return keepHtmlFramesMounted;
    if (htmlEditing?.prototypeId !== undefined) return true;
    for (let i = 0; i < state.prototypes.length; i += 1) {
      const candidate = state.prototypes[i]!;
      if (isHtmlPrototype(candidate) && (candidate.id === state.selection.prototypeId || candidate.id === state.focusedPrototypeId)) {
        return true;
      }
    }
    return false;
  }, [htmlEditing?.prototypeId, keepHtmlFramesMounted, state.focusedPrototypeId, state.prototypes, state.selection.prototypeId]);
  const virtualizationEnabled = !editorActive && !keepHtmlMounted;
  const [initialViewportReady, setInitialViewportReady] = useState(false);
  const zoom = useRef(state.viewport.zoom);
  const flow = useRef<ReactFlowInstance<CanvasFlowNode> | undefined>(undefined);
  const activeNodeDragCleanup = useRef<(() => void) | undefined>(undefined);
  const lastPresenceCursorAt = useRef(0);
  const lastPresenceViewportAt = useRef(0);
  const lastFittedPrototypeId = useRef<string | undefined>(undefined);
  const lastFocusRequestId = useRef(state.focusRequestId);
  const lastFittedGenerationId = useRef<string | undefined>(undefined);
  const lastResolvedPrototypeId = useRef<string | undefined>(undefined);
  const lastNavigationRequest = useRef<number | undefined>(undefined);
  const [prototypeFlowNodeCache] = useState(() => new WeakMap<Prototype, PrototypeFlowNodeCacheSlot>());
  const [frameFlowNodeCache] = useState(() => new WeakMap<CanvasFrame, FrameFlowNodeCacheSlot>());
  useEffect(() => () => activeNodeDragCleanup.current?.(), []);
  const startNodeDrag = useCallback((event: ReactPointerEvent, prototypeId: string, pageId: string | undefined, node: { id: string; x: number; y: number }, coordinateScale = 1) => {
    if (readOnly || event.button !== 0) return;
    if (activeNodeDragCleanup.current !== undefined) {
      activeNodeDragCleanup.current();
    }
    const start = { x: event.clientX, y: event.clientY };
    const position = (pointer: PointerEvent): Point => ({ x: node.x + ((pointer.clientX - start.x) / zoom.current) * coordinateScale, y: node.y + ((pointer.clientY - start.y) / zoom.current) * coordinateScale });
    const transformPreview = event.currentTarget instanceof HTMLElement
      ? createTransformDragPreview(event.currentTarget.style, node)
      : undefined;
    const previewScheduler = createLatestFrameScheduler<Point>(
      (next) => {
        if (transformPreview !== undefined) transformPreview.move(next);
        else setNodePreview({ prototypeId, positions: { [node.id]: next } });
      },
      (callback) => window.requestAnimationFrame(callback),
      (frameId) => window.cancelAnimationFrame(frameId),
    );
    let dragged = false;
    function cleanup() {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", cancel);
      previewScheduler.cancel();
      if (transformPreview !== undefined) transformPreview.restore();
      else setNodePreview(undefined);
      if (activeNodeDragCleanup.current === cleanup) activeNodeDragCleanup.current = undefined;
    }
    function move(pointer: PointerEvent) {
      if (!dragged && !exceedsNodeDragThreshold(start, pointer)) return;
      dragged = true;
      previewScheduler.schedule(position(pointer));
    }
    function finish(pointer: PointerEvent) {
      const next = position(pointer);
      cleanup();
      if (dragged || exceedsNodeDragThreshold(start, pointer)) {
        dispatch({ type: "moveNode", prototypeId, ...(pageId === undefined ? {} : { pageId }), nodeId: node.id, ...next });
      }
    }
    function cancel() {
      cleanup();
    }
    activeNodeDragCleanup.current = cleanup;
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", finish, { once: true });
    window.addEventListener("pointercancel", cancel, { once: true });
  }, [dispatch, readOnly]);
  const collaborators = useMemo(
    () => presence.length === 0 ? EMPTY_PRESENCE_MEMBERS : presence.filter((member) => member.actorId !== selfActorId),
    [presence, selfActorId],
  );
  const selectionSignature = useMemo(() => {
    if (collaborators.length === 0) return "";
    const parts: string[] = [];
    for (let i = 0; i < collaborators.length; i += 1) {
      const member = collaborators[i]!;
      const prototypeId = member.selection.prototypeId;
      if (prototypeId === undefined) continue;
      parts.push(`${prototypeId}\u0000${member.actorId}\u0000${member.displayName}\u0000${member.selection.nodeIds.length}`);
    }
    return parts.join("\u0001");
  }, [collaborators]);
  const presenceSelectionsByPrototype = useMemo<ReadonlyMap<string, PresenceSelectionVisual[]>>(() => {
    if (selectionSignature === "") return EMPTY_PRESENCE_MAP;
    const grouped = new Map<string, PresenceSelectionVisual[]>();
    for (const entry of selectionSignature.split("\u0001")) {
      const [prototypeId, actorId, displayName, nodeCountRaw] = entry.split("\u0000");
      if (prototypeId === undefined || actorId === undefined || displayName === undefined) continue;
      let bucket = grouped.get(prototypeId);
      if (bucket === undefined) {
        bucket = [];
        grouped.set(prototypeId, bucket);
      }
      bucket.push({
        actorId,
        displayName,
        color: presenceColor(actorId),
        nodeCount: Number(nodeCountRaw ?? "0"),
      });
    }
    return grouped.size === 0 ? EMPTY_PRESENCE_MAP : grouped;
  }, [selectionSignature]);
  const baseNodes = useMemo<Array<FrameFlowNode | PrototypeFlowNode>>(() => {
    const frameById = state.frames.length === 0 ? undefined : new Map(state.frames.map((frame) => [frame.id, frame]));
    const frameNodes: FrameFlowNode[] = state.frames.length === 0 ? [] : state.frames.map((frame) => {
      const draggable = !readOnly && !frame.locked;
      const height = frame.collapsed ? 64 : frame.height;
      const cachedSlot = frameFlowNodeCache.get(frame);
      const cached = cachedSlot?.node;
      if (
        cached !== undefined &&
        cached.position.x === frame.x &&
        cached.position.y === frame.y &&
        cached.draggable === draggable &&
        cached.width === frame.width &&
        cached.height === height &&
        cached.data.readOnly === readOnly &&
        cached.data.onToggle === onToggleFrame &&
        cached.data.onBookmark === onBookmarkFrame
      ) {
        return cached;
      }
      const next: FrameFlowNode = {
        id: frame.id,
        type: "frame",
        position: { x: frame.x, y: frame.y },
        draggable,
        dragHandle: ".canvas-frame-chrome",
        width: frame.width,
        height,
        zIndex: 0,
        data: { frame, readOnly, onToggle: onToggleFrame, onBookmark: onBookmarkFrame },
      };
      if (cachedSlot !== undefined) {
        cachedSlot.node = next;
      } else {
        frameFlowNodeCache.set(frame, { node: next });
      }
      return next;
    });
    const prototypeNodes: PrototypeFlowNode[] = [];
    for (let i = 0; i < state.prototypes.length; i += 1) {
      const prototype = state.prototypes[i]!;
      if (prototype.frameId !== undefined && frameById?.get(prototype.frameId)?.collapsed === true) {
        continue;
      }
      const focused = state.focusedPrototypeId === prototype.id;
      const isSelected = state.selection.prototypeId === prototype.id;
      const selectedNodeIds = isSelected ? state.selection.nodeIds : EMPTY_SELECTED_IDS;
      const parentId = prototype.frameId !== undefined && frameById?.has(prototype.frameId) === true ? prototype.frameId : undefined;
      const presenceSelections = presenceSelectionsByPrototype.get(prototype.id) ?? EMPTY_PRESENCE;
      const draggable = !readOnly && !prototype.locked;
      const effectiveReadOnly = readOnly || isHistoricalPrototype(prototype);

      const cachedSlot = prototypeFlowNodeCache.get(prototype);
      const cached = cachedSlot?.node;
      if (
        cached !== undefined &&
        cached.position.x === prototype.x &&
        cached.position.y === prototype.y &&
        cached.selected === isSelected &&
        cached.draggable === draggable &&
        cached.parentId === parentId &&
        cached.data.focused === focused &&
        cached.data.selectedNodeIds === selectedNodeIds &&
        cached.data.readOnly === effectiveReadOnly &&
        cached.data.onOpenNative === onOpenNative &&
        cached.data.onOpenNativeEditor === onOpenNativeEditor &&
        cached.data.dispatch === dispatch &&
        presenceSelectionsEqual(cached.data.presenceSelections, presenceSelections)
      ) {
        prototypeNodes.push(cached);
        continue;
      }

      const size = prototypeSize(prototype);
      const next: PrototypeFlowNode = {
        id: prototype.id,
        type: "prototype",
        position: { x: prototype.x, y: prototype.y },
        selected: isSelected,
        draggable,
        dragHandle: ".prototype-chrome",
        width: size.width,
        height: size.height + 42,
        zIndex: 1,
        ...(parentId === undefined ? {} : { parentId, extent: "parent" as const }),
        data: {
          prototype,
          onOpenNative,
          onOpenNativeEditor,
          focused,
          selectedNodeIds,
          nodePreview: EMPTY_NODE_PREVIEW,
          readOnly: effectiveReadOnly,
          dispatch,
          presenceSelections,
        },
      };
      if (cachedSlot !== undefined) {
        cachedSlot.node = next;
      } else {
        prototypeFlowNodeCache.set(prototype, { node: next });
      }
      prototypeNodes.push(next);
    }
    return frameNodes.length === 0 ? prototypeNodes : [...frameNodes, ...prototypeNodes];
  }, [frameFlowNodeCache, presenceSelectionsByPrototype, dispatch, onOpenNative, onOpenNativeEditor, onBookmarkFrame, onToggleFrame, prototypeFlowNodeCache, readOnly, state.focusedPrototypeId, state.frames, state.prototypes, state.selection.nodeIds, state.selection.prototypeId]);
  const commentNodes = useMemo<CommentFlowNode[]>(() => {
    if (comments.length === 0) return [];
    const frameIds = new Set(state.frames.map((frame) => frame.id));
    const prototypeByElementId = new Map(state.prototypes.flatMap((prototype) => prototype.boardElementId === undefined ? [] : [[prototype.boardElementId, prototype] as const]));
    const selectHandler = onSelectComment ?? NOOP_SELECT_COMMENT;
    return comments.flatMap((thread, index) => {
      if (thread.orphaned) return [];
      if (thread.anchor.kind === "coordinate") {
        return [{ id: `comment:${thread.threadId}`, type: "comment", position: { x: thread.anchor.x - 16, y: thread.anchor.y - 16 }, draggable: false, selectable: false, zIndex: 4, data: { thread, sequence: index + 1, active: thread.threadId === activeCommentId, onSelect: selectHandler } }];
      }
      const prototype = prototypeByElementId.get(thread.anchor.elementId);
      if (prototype === undefined) return [];
      const size = prototypeSize(prototype);
      const point = thread.anchor.localPoint ?? { x: size.width - 18, y: 18 };
      const parentId = prototype.frameId !== undefined && frameIds.has(prototype.frameId) ? prototype.frameId : undefined;
      return [{
        id: `comment:${thread.threadId}`,
        type: "comment",
        position: { x: prototype.x + point.x - 16, y: prototype.y + point.y - 16 },
        draggable: false,
        selectable: false,
        width: 32,
        height: 32,
        zIndex: 4,
        ...(parentId === undefined ? {} : { parentId, extent: "parent" as const }),
        data: { thread, sequence: index + 1, active: thread.threadId === activeCommentId, onSelect: selectHandler },
      }];
    });
  }, [activeCommentId, comments, onSelectComment, state.frames, state.prototypes]);
  const presenceNodes = useMemo<PresenceCursorFlowNode[]>(() => {
    if (collaborators.length === 0) return [];
    return collaborators.flatMap((member) => member.cursor === undefined ? [] : [{
      id: `presence:${member.actorId}`,
      type: "presence" as const,
      position: { x: member.cursor.x, y: member.cursor.y },
      draggable: false,
      selectable: false,
      focusable: false,
      zIndex: 20,
      data: { actorId: member.actorId, displayName: member.displayName, role: member.role, color: presenceColor(member.actorId) },
    }]);
  }, [collaborators]);
  const previewedBaseNodes = useMemo(() => projectNodePreview(baseNodes, nodePreview), [baseNodes, nodePreview]);
  const mappedNodes = useMemo<CanvasFlowNode[]>(
    () => commentNodes.length === 0 && presenceNodes.length === 0 ? previewedBaseNodes : [...previewedBaseNodes, ...commentNodes, ...presenceNodes],
    [commentNodes, presenceNodes, previewedBaseNodes],
  );
  const [nodes, setNodes] = useNodesState<CanvasFlowNode>(mappedNodes);
  const onNodesChange = useCallback((changes: NodeChange<CanvasFlowNode>[]) => {
    const filtered = canonicalNodeChanges(changes);
    if (filtered.length === 0) return;
    setNodes((current) => applyNodeChanges(filtered, current));
  }, [setNodes]);

  const lastMappedNodesRef = useRef({ nodes: mappedNodes, sessionId: state.sessionId, selectedId: state.selection.prototypeId });
  useEffect(() => {
    const previous = lastMappedNodesRef.current;
    if (previous.nodes === mappedNodes && previous.sessionId === state.sessionId) return;
    lastMappedNodesRef.current = { nodes: mappedNodes, sessionId: state.sessionId, selectedId: state.selection.prototypeId };
    setNodes((current) => preserveNodeMeasurements(current, mappedNodes));
    if (previous.sessionId !== state.sessionId || previous.selectedId === undefined || state.selection.prototypeId !== undefined || state.busyGenerationIds.length > 0 || baseNodes.length === 0) return;
    const removed = previous.nodes.find(node => node.id === previous.selectedId);
    if (removed !== undefined && isPrototypeFlowNode(removed) && removed.data.prototype.status === "failed"
      && removed.data.prototype.retainedSubmissionId === removed.id && !state.prototypes.some(prototype => prototype.id === removed.id)) {
      void flow.current?.fitView({ nodes: baseNodes, padding: 0.2, maxZoom: 1 });
    }
  }, [baseNodes, mappedNodes, setNodes, state.busyGenerationIds.length, state.prototypes, state.selection.prototypeId, state.sessionId]);
  const fitPrototype = useCallback(async (prototypeNode: PrototypeFlowNode, options: { padding: number; maxZoom: number }): Promise<void> => {
    const instance = flow.current;
    if (instance === undefined) return;
    const prototype = prototypeNode.data.prototype;
    if (prototype.kind !== "mobile" && prototype.kind !== "web") {
      await instance.fitView({ nodes: [prototypeNode], ...options });
      return;
    }
    const absolutePosition = instance.getInternalNode(prototypeNode.id)?.internals.positionAbsolute ?? prototypeNode.position;
    await fitReadableBounds(instance, prototypeFocusBounds(prototype, absolutePosition), options.padding, options.maxZoom);
  }, []);
  useEffect(() => {
    if (lastFocusRequestId.current !== state.focusRequestId) {
      lastFocusRequestId.current = state.focusRequestId;
      lastFittedPrototypeId.current = undefined;
    }
    if (state.focusedPrototypeId === undefined) {
      lastFittedPrototypeId.current = undefined;
      return;
    }
    if (lastFittedPrototypeId.current === state.focusedPrototypeId || flow.current === undefined) return;
    // Fit only nodes already passed to React Flow. mappedNodes is one render
    // ahead of its controlled node list and can queue a fit for a missing id.
    const frameId = state.prototypes.find(prototype => prototype.id === state.focusedPrototypeId)?.frameId;
    const collapsed = frameId !== undefined && state.frames.some(frame => frame.id === frameId && frame.collapsed);
    const focused = nodes.find(node => collapsed ? node.id === frameId && node.type === "frame" && node.data.frame.collapsed : node.id === state.focusedPrototypeId);
    if (!shouldFitFocusedPrototype(lastFittedPrototypeId.current, state.focusedPrototypeId, focused !== undefined) || focused === undefined) return;
    lastFittedPrototypeId.current = state.focusedPrototypeId;
    if (isPrototypeFlowNode(focused)) {
      if (isLegacyPrototype(focused.data.prototype)) consumeCompletedPrototypeFit(lastResolvedPrototypeId, focused.data.prototype, state.busyGenerationIds.length > 0);
      void fitPrototype(focused, { padding: 0.18, maxZoom: 0.9 });
    } else if (focused.type === "frame") {
      void flow.current.fitView({ nodes: [focused], padding: 0.12, maxZoom: 0.85 });
    }
  }, [fitPrototype, nodes, state.busyGenerationIds.length, state.focusedPrototypeId, state.focusRequestId, state.frames, state.prototypes]);
  useEffect(() => {
    const generationId = state.busyGenerationIds.at(-1);
    if (generationId === undefined) {
      lastFittedGenerationId.current = undefined;
      return;
    }
    if (flow.current === undefined || lastFittedGenerationId.current === `${generationId}:pages`) return;
    const generating = nodes.find((node) => node.id === generationId);
    if (generating === undefined || !isPrototypeFlowNode(generating)) return;
    // Reveal the planned row once; page completions and tool updates keep the user's view.
    const fitId = `${generationId}:${generating.data.prototype.generationPages?.length ? "pages" : "placeholder"}`;
    if (lastFittedGenerationId.current === fitId) return;
    lastFittedGenerationId.current = fitId;
    void flow.current.fitView({ nodes: [generating], padding: 0.22, maxZoom: 1 });
  }, [nodes, state.busyGenerationIds]);
  useEffect(() => {
    if (flow.current === undefined || state.selection.prototypeId === undefined) return;
    if (state.busyGenerationIds.length === 0 && lastResolvedPrototypeId.current === state.selection.prototypeId) return;
    const selected = nodes.find((node) => node.id === state.selection.prototypeId);
    if (selected === undefined || !isPrototypeFlowNode(selected) || !isLegacyPrototype(selected.data.prototype)) return;
    if (!consumeCompletedPrototypeFit(lastResolvedPrototypeId, selected.data.prototype, state.busyGenerationIds.length > 0)) return;
    void fitPrototype(selected, { padding: 0.12, maxZoom: 1 });
  }, [fitPrototype, nodes, state.busyGenerationIds, state.selection.prototypeId]);

  useEffect(() => {
    if (navigationTarget === undefined || flow.current === undefined) return;
    if (lastNavigationRequest.current !== undefined && navigationTarget.requestId <= lastNavigationRequest.current) return;
    const target = consumeCanvasNavigationTarget(lastNavigationRequest, navigationTarget, nodes);
    if (target !== undefined) void flow.current.fitView({ nodes: [target], padding: target.type === "frame" ? 0.12 : 0.2, maxZoom: target.type === "frame" ? 0.85 : 1 });
  }, [nodes, navigationTarget]);

  const onPaneClick = useCallback((event: ReactMouseEvent) => {
    if (event.target instanceof Element && event.target.closest("[data-render-object]") !== null) return;
    if (commentPlacementActive && canComment && onPlaceComment !== undefined && flow.current !== undefined) {
      const point = flow.current.screenToFlowPosition({ x: event.clientX, y: event.clientY });
      onPlaceComment({ kind: "coordinate", x: point.x, y: point.y });
      return;
    }
    dispatch({ type: "selectPrototype" });
  }, [canComment, commentPlacementActive, dispatch, onPlaceComment]);
  const onNodeClick = useCallback((event: ReactMouseEvent, node: CanvasFlowNode) => {
    if (node.type === "comment") { onSelectComment?.(node.data.thread.threadId); return; }
    if (node.type === "prototype" && commentPlacementActive && canComment && onPlaceComment !== undefined) {
      const elementId = node.data.prototype.boardElementId;
      if (elementId !== undefined) onPlaceComment({ kind: "element", elementId });
      else if (flow.current !== undefined) {
        const point = flow.current.screenToFlowPosition({ x: event.clientX, y: event.clientY });
        onPlaceComment({ kind: "coordinate", x: point.x, y: point.y });
      }
      return;
    }
    if (event.target instanceof Element && event.target.closest("[data-render-object]") !== null) return;
    if (node.type === "prototype") dispatch({ type: "selectPrototype", prototypeId: node.id });
  }, [canComment, commentPlacementActive, dispatch, onPlaceComment, onSelectComment]);
  const framesRef = useRef(state.frames);
  useLayoutEffect(() => { framesRef.current = state.frames; }, [state.frames]);
  const onNodeDragStop = useCallback((_: unknown, node: CanvasFlowNode) => {
    if (readOnly) return;
    if (node.type === "frame") {
      const frame = framesRef.current.find((candidate) => candidate.id === node.id);
      if (frame !== undefined) onMoveFrame(frame, node.position.x, node.position.y);
    } else if (node.type === "prototype") {
      if (onMovePrototype !== undefined) onMovePrototype(node.data.prototype, node.position.x, node.position.y);
      else dispatch({ type: "movePrototype", prototypeId: node.id, x: node.position.x, y: node.position.y });
    }
  }, [dispatch, onMoveFrame, onMovePrototype, readOnly]);
  const onMove = useCallback((_: unknown, viewport: FlowViewport) => {
    zoom.current = viewport.zoom;
    if (presenceStatus === "disabled" || onPresenceViewport === undefined) return;
    const current = performance.now();
    if (current - lastPresenceViewportAt.current >= 120) {
      lastPresenceViewportAt.current = current;
      onPresenceViewport(viewport);
    }
  }, [onPresenceViewport, presenceStatus]);
  const onMoveEnd = useCallback((_: unknown, viewport: FlowViewport) => {
    zoom.current = viewport.zoom;
    if (presenceStatus !== "disabled") onPresenceViewport?.(viewport);
    dispatch({ type: "setViewport", viewport });
  }, [dispatch, onPresenceViewport, presenceStatus]);

  const initStateRef = useRef({ nodes, selectedPrototypeId: state.selection.prototypeId, busyCount: state.busyGenerationIds.length });
  useLayoutEffect(() => {
    initStateRef.current = { nodes, selectedPrototypeId: state.selection.prototypeId, busyCount: state.busyGenerationIds.length };
  }, [nodes, state.busyGenerationIds.length, state.selection.prototypeId]);
  const onInit = useCallback(async (instance: ReactFlowInstance<CanvasFlowNode>) => {
    flow.current = instance;
    const { nodes: currentNodes, selectedPrototypeId, busyCount } = initStateRef.current;
    const selected = currentNodes.find((node) => node.id === selectedPrototypeId);
    if (selected !== undefined && isPrototypeFlowNode(selected)) {
      lastFittedPrototypeId.current = selected.id;
      // The initial fit also consumes an already completed prototype. Otherwise
      // its viewport update can trigger a competing completed-generation fit.
      if (isLegacyPrototype(selected.data.prototype)) {
        consumeCompletedPrototypeFit(lastResolvedPrototypeId, selected.data.prototype, busyCount > 0);
      }
      await fitPrototype(selected, { padding: 0.18, maxZoom: 0.9 });
    }
    // React Flow's viewportInitialized precedes onInit and our full fit chain.
    setInitialViewportReady(true);
  }, [fitPrototype]);
  const handleDragOver = useCallback((event: ReactDragEvent<HTMLElement>) => {
    if (!readOnly && onDropResource !== undefined && event.dataTransfer.types.includes(RESOURCE_DRAG_TYPE)) { event.preventDefault(); event.dataTransfer.dropEffect = "copy"; }
  }, [onDropResource, readOnly]);
  const handleDrop = useCallback((event: ReactDragEvent<HTMLElement>) => {
    if (readOnly || onDropResource === undefined || flow.current === undefined) return;
    const source = parseResourceDrag(event.dataTransfer.getData(RESOURCE_DRAG_TYPE));
    if (source === undefined) return;
    event.preventDefault();
    onDropResource(source, flow.current.screenToFlowPosition({ x: event.clientX, y: event.clientY }));
  }, [onDropResource, readOnly]);
  const handleFocusCapture = useCallback((event: ReactFocusEvent<HTMLElement>) => {
    if (event.target instanceof HTMLElement && event.target.isContentEditable) setEditorActive(true);
  }, []);
  const handleBlurCapture = useCallback((event: ReactFocusEvent<HTMLElement>) => {
    if (event.target instanceof HTMLElement && event.target.isContentEditable) setEditorActive(false);
  }, []);
  const handlePointerMove = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    if (presenceStatus === "disabled" || onPresenceCursor === undefined || flow.current === undefined) return;
    const current = performance.now();
    if (current - lastPresenceCursorAt.current < 80) return;
    lastPresenceCursorAt.current = current;
    onPresenceCursor(flow.current.screenToFlowPosition({ x: event.clientX, y: event.clientY }));
  }, [onPresenceCursor, presenceStatus]);
  const handlePointerLeave = useCallback(() => {
    if (presenceStatus !== "disabled") onPresenceCursor?.(undefined);
  }, [onPresenceCursor, presenceStatus]);

  return <StartNodeDragContext.Provider value={startNodeDrag}><section className={`infinite-canvas${commentPlacementActive ? " placing-comment" : ""}`} aria-label="Infinite prototype canvas" onDragOver={handleDragOver} onDrop={handleDrop} onFocusCapture={handleFocusCapture} onBlurCapture={handleBlurCapture} onPointerMove={handlePointerMove} onPointerLeave={handlePointerLeave}><ReactFlow<CanvasFlowNode>
    nodes={nodes} nodeTypes={nodeTypes} onNodesChange={onNodesChange} minZoom={0.1} maxZoom={2.4} defaultViewport={state.viewport as FlowViewport} onlyRenderVisibleElements={virtualizationEnabled}
    nodesConnectable={false} elementsSelectable={false} deleteKeyCode={null} elevateNodesOnSelect selectionOnDrag={false}
    onPaneClick={onPaneClick}
    onInit={onInit}
    onNodeClick={onNodeClick}
    onNodeDragStop={onNodeDragStop}
    onMove={onMove} onMoveEnd={onMoveEnd}
  ><CanvasInitializationState initialViewportReady={initialViewportReady} virtualizationEnabled={virtualizationEnabled} /><Background variant={BackgroundVariant.Dots} gap={20} size={1} color="var(--ui-line-strong, #cdccd1)" />
    {showMiniMap ? <MiniMap pannable zoomable position="bottom-right" nodeStrokeWidth={3} nodeColor={canvasMiniMapNodeColor} maskColor="rgb(245 246 244 / 76%)" /> : null}
    <Controls showInteractive={false} position="bottom-right" />
  </ReactFlow>{shouldShowPresenceTray(presenceStatus, collaborators.length, agentJobs.length) ? <aside className="canvas-presence-tray" aria-label="Live collaboration">
    {presenceStatus === "disabled" ? null : <div className={`presence-connection ${presenceStatus}`}><i /><span>{presenceStatus === "live" ? `${presence.length} online` : presenceStatus === "retrying" ? "Reconnecting" : "Connecting"}</span></div>}
    {collaborators.length === 0 ? null : <div className="presence-members">{collaborators.slice(0, 5).map((member) => <button key={member.actorId} type="button" style={{ "--presence-color": presenceColor(member.actorId) } as CSSProperties} title={`Follow ${member.displayName}'s viewport`} onClick={() => void flow.current?.setViewport(member.viewport, { duration: 400 })}><span>{member.displayName.slice(0, 1).toUpperCase()}</span><small>{member.displayName}</small></button>)}</div>}
    {agentJobs.length === 0 ? null : <div className="presence-agent-jobs">{agentJobs.slice(0, 3).map((job) => <span key={job.jobId} title={`${job.type} · ${job.status}`}><Bot size={13} /><strong>{job.type}</strong><small>{job.status}</small></span>)}</div>}
  </aside> : null}</section></StartNodeDragContext.Provider>;
}, canvasPropsEqual);
