import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type Dispatch, type PointerEvent as ReactPointerEvent } from "react";
import { applyNodeChanges, Background, BackgroundVariant, Controls, ReactFlow, useNodesState, type Node, type NodeChange, type NodeProps, type ReactFlowInstance, type Viewport as FlowViewport } from "@xyflow/react";
import { BlockTitle as MobileTitle, Button as MobileButton, Card as MobileCard, Chip as MobileChip, KonstaProvider } from "konsta/react";

import { prototypeSize, type DiagramNode, type DiagramPrototype, type Point, type Prototype, type UiNode, type UiPage, type UiPrototype } from "./model";
import { canonicalNodeChanges, shouldFitFocusedPrototype } from "./react-flow-adapter";
import type { WorkspaceAction, WorkspaceState } from "./workspace-state";

interface CanvasProps { state: WorkspaceState; dispatch: Dispatch<WorkspaceAction> }
interface PrototypeNodeData extends Record<string, unknown> {
  prototype: Prototype;
  focused: boolean;
  selectedNodeIds: string[];
  nodePreview: Record<string, Point>;
  dispatch: Dispatch<WorkspaceAction>;
  startNodeDrag(event: ReactPointerEvent, prototypeId: string, pageId: string | undefined, node: { id: string; x: number; y: number }): void;
}
type PrototypeFlowNode = Node<PrototypeNodeData, "prototype">;

function nodeStyle(node: UiNode, preview?: Point): CSSProperties {
  const fontSize = node.fontSize ?? 14;
  const lineClamp = Math.max(1, Math.floor(node.height / (fontSize * 1.3)));
  return { left: preview?.x ?? node.x, top: preview?.y ?? node.y, width: node.width, height: node.height, background: node.fill, color: node.color, fontSize: node.fontSize, borderRadius: node.borderRadius ?? 10, "--node-line-clamp": lineClamp } as CSSProperties;
}

function UiNodeView({ node, prototypeId, pageId, root, mobile, selected, preview, onPointerDown, dispatch }: {
  node: UiNode; prototypeId: string; pageId?: string; root?: boolean; selected: boolean; preview?: Point;
  mobile?: boolean;
  onPointerDown(event: ReactPointerEvent, node: UiNode): void; dispatch: Dispatch<WorkspaceAction>;
}) {
  const editable = node.kind === "text" || node.kind === "component";
  const text = <span contentEditable={editable && selected} suppressContentEditableWarning onPointerDown={(event) => { if (editable && selected) event.stopPropagation(); }} onBlur={(event) => { if (editable) dispatch({ type: "updateNode", prototypeId, ...(pageId === undefined ? {} : { pageId }), nodeId: node.id, fields: { text: event.currentTarget.textContent ?? "" } }); }}>{node.text ?? node.label}</span>;
  const content = node.kind === "image" ? <span className="image-placeholder">{node.alt ?? node.label}</span>
    : node.kind === "container" ? mobile && root !== true ? <MobileCard className="mobile-card" contentWrap={false} /> : null
      : mobile && node.kind === "component" ? <MobileButton component="div" className="mobile-button" largeIos>{text}</MobileButton>
        : mobile && node.kind === "icon" ? <MobileChip className="mobile-chip">{text}</MobileChip>
          : mobile && node.kind === "text" && (node.fontSize ?? 0) >= 20 ? <MobileTitle className="mobile-title">{text}</MobileTitle>
            : text;
  return <div className={`ui-node nodrag ${node.kind}${mobile === true ? " mobile-library" : ""}${root === true ? " root-container" : ""}${selected ? " selected" : ""}${node.locked === true ? " locked" : ""}`} style={nodeStyle(node, preview)} data-render-object={node.id} onPointerDown={(event) => onPointerDown(event, node)}>
    {content}
    {editable && selected ? <span className="node-drag-handle" title="Drag to move" /> : null}
    {node.targetPageId === undefined ? null : <span className="interaction-dot" title="Interactive page link" />}
  </div>;
}

function UiPageView({ page, prototype, focused, selectedNodeIds, nodePreview, startNodeDrag, dispatch }: {
  page: UiPage; prototype: UiPrototype; focused: boolean; selectedNodeIds: string[]; nodePreview: Record<string, Point>;
  startNodeDrag(event: ReactPointerEvent, prototypeId: string, pageId: string | undefined, node: { id: string; x: number; y: number }): void; dispatch: Dispatch<WorkspaceAction>;
}) {
  return <article className={`page-frame nodrag ${prototype.kind}${prototype.activePageId === page.id ? " active" : ""}`} style={{ width: page.width, height: page.height, background: page.background }} onPointerDown={(event) => {
    if (!focused || event.target !== event.currentTarget) return;
    event.stopPropagation();
    dispatch({ type: "setActivePage", prototypeId: prototype.id, pageId: page.id });
    dispatch({ type: "clearNodeSelection" });
  }}>
    <div className="page-label">{page.name}</div>
    {page.nodes.map((node) => <UiNodeView key={node.id} node={node} prototypeId={prototype.id} pageId={page.id} mobile={prototype.kind === "mobile"} root={page.rootNodeIds?.includes(node.id) ?? (node.parentId === undefined && node.kind === "container")} selected={selectedNodeIds.includes(node.id)} preview={nodePreview[node.id]} dispatch={dispatch} onPointerDown={(event, selectedNode) => {
      if (!focused || selectedNode.locked === true) return;
      event.stopPropagation();
      dispatch({ type: "selectNode", prototypeId: prototype.id, pageId: page.id, nodeId: selectedNode.id, additive: event.metaKey || event.ctrlKey || event.shiftKey });
      startNodeDrag(event, prototype.id, page.id, selectedNode);
    }} />)}
  </article>;
}

function DiagramNodeShape({ node }: { node: DiagramNode }) {
  if (node.shape === "ellipse") return <ellipse cx={node.x + node.width / 2} cy={node.y + node.height / 2} rx={node.width / 2} ry={node.height / 2} />;
  if (node.shape === "diamond") { const x = node.x + node.width / 2; const y = node.y + node.height / 2; return <polygon points={`${x},${node.y} ${node.x + node.width},${y} ${x},${node.y + node.height} ${node.x},${y}`} />; }
  if (node.shape === "lifeline") { const x = node.x + node.width / 2; return <><rect x={node.x} y={node.y} width={node.width} height={42} rx={12} /><line className="lifeline" x1={x} y1={node.y + 42} x2={x} y2={node.y + node.height} /></>; }
  return <rect x={node.x} y={node.y} width={node.width} height={node.height} rx={node.shape === "rounded" ? 16 : 3} />;
}

function DiagramView({ prototype, focused, selectedNodeIds, nodePreview, startNodeDrag, dispatch }: {
  prototype: DiagramPrototype; focused: boolean; selectedNodeIds: string[]; nodePreview: Record<string, Point>;
  startNodeDrag(event: ReactPointerEvent, prototypeId: string, pageId: string | undefined, node: { id: string; x: number; y: number }): void; dispatch: Dispatch<WorkspaceAction>;
}) {
  const nodes = useMemo(() => new Map(prototype.nodes.map((node) => [node.id, node])), [prototype.nodes]);
  return <svg className="diagram-surface nodrag" width={prototype.width} height={prototype.height} viewBox={`0 0 ${prototype.width} ${prototype.height}`}>
    <defs><marker id={`arrow-${prototype.id}`} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" /></marker></defs>
    {prototype.edges.map((edge) => {
      const source = nodes.get(edge.sourceId); const target = nodes.get(edge.targetId);
      if (source === undefined || target === undefined) return null;
      const sourcePreview = nodePreview[source.id]; const targetPreview = nodePreview[target.id];
      const x1 = (sourcePreview?.x ?? source.x) + source.width / 2; const y1 = (sourcePreview?.y ?? source.y) + source.height / 2;
      const x2 = (targetPreview?.x ?? target.x) + target.width / 2; const y2 = (targetPreview?.y ?? target.y) + target.height / 2;
      const selected = selectedNodeIds.includes(edge.id);
      return <g key={edge.id} className={selected ? "selected" : ""} data-render-object={edge.id} onPointerDown={(event) => {
        if (!focused) return;
        event.stopPropagation();
        dispatch({ type: "selectNode", prototypeId: prototype.id, nodeId: edge.id, additive: event.metaKey || event.ctrlKey || event.shiftKey });
      }}><line className="diagram-edge-hit" x1={x1} y1={y1} x2={x2} y2={y2} /><line className={`diagram-edge${edge.dashed === true ? " dashed" : ""}`} x1={x1} y1={y1} x2={x2} y2={y2} markerEnd={`url(#arrow-${prototype.id})`} />{edge.label === undefined ? null : <text className="edge-label" x={(x1 + x2) / 2} y={(y1 + y2) / 2 - 8}>{edge.label}</text>}</g>;
    })}
    {prototype.nodes.map((node) => {
      const preview = nodePreview[node.id]; const transform = preview === undefined ? undefined : `translate(${preview.x - node.x} ${preview.y - node.y})`;
      return <g key={node.id} className={`diagram-node${selectedNodeIds.includes(node.id) ? " selected" : ""}`} style={{ color: node.fill }} transform={transform} data-render-object={node.id} onPointerDown={(event) => {
        if (!focused || node.locked === true) return;
        event.stopPropagation();
        dispatch({ type: "selectNode", prototypeId: prototype.id, nodeId: node.id, additive: event.metaKey || event.ctrlKey || event.shiftKey });
        startNodeDrag(event, prototype.id, undefined, node);
      }}><DiagramNodeShape node={node} /><foreignObject className="diagram-label-object nodrag" x={node.x} y={node.shape === "lifeline" ? node.y + 8 : node.y + node.height / 2 - 16} width={node.width} height={32}><div contentEditable={focused && selectedNodeIds.includes(node.id)} suppressContentEditableWarning onPointerDown={(event) => event.stopPropagation()} onBlur={(event) => dispatch({ type: "updateDiagramNode", nodeId: node.id, label: event.currentTarget.textContent ?? "" })}>{node.label}</div></foreignObject></g>;
    })}
  </svg>;
}

function BlankView({ prototype, focused = false, selectedNodeIds = [], nodePreview = {}, startNodeDrag, dispatch }: {
  prototype: Prototype; focused?: boolean; selectedNodeIds?: string[]; nodePreview?: Record<string, Point>;
  startNodeDrag?: PrototypeNodeData["startNodeDrag"]; dispatch?: Dispatch<WorkspaceAction>;
}) {
  const size = prototypeSize(prototype);
  if (prototype.kind !== "blank" || prototype.status === "generating" || prototype.status === "failed") return <div className="blank-surface nodrag" style={{ width: size.width, height: size.height }}><span>{prototype.generationLabel ?? "Blank canvas"}</span></div>;
  return <div className="blank-surface editable nodrag" style={{ width: size.width, height: size.height }}><span>Blank canvas</span>{prototype.nodes.map((node) => <UiNodeView key={node.id} node={node} prototypeId={prototype.id} selected={selectedNodeIds.includes(node.id)} preview={nodePreview[node.id]} dispatch={dispatch as Dispatch<WorkspaceAction>} onPointerDown={(event, selectedNode) => {
    if (!focused || selectedNode.locked === true || dispatch === undefined || startNodeDrag === undefined) return;
    event.stopPropagation();
    dispatch({ type: "selectNode", prototypeId: prototype.id, nodeId: selectedNode.id, additive: event.metaKey || event.ctrlKey || event.shiftKey });
    startNodeDrag(event, prototype.id, undefined, selectedNode);
  }} />)}</div>;
}

function PrototypeNode({ data, selected }: NodeProps<PrototypeFlowNode>) {
  const { prototype, focused, selectedNodeIds, nodePreview, dispatch, startNodeDrag } = data;
  return <article className={`prototype-frame ${prototype.kind} ${prototype.status}${selected ? " selected" : ""}${focused ? " focused" : ""}`} data-prototype={prototype.id} onDoubleClick={(event) => { event.stopPropagation(); dispatch({ type: "focusPrototype", prototypeId: prototype.id }); }}>
    <header className="prototype-chrome"><div><strong>{prototype.title}</strong><span>{prototype.kind} · v{prototype.version}</span></div><div className="prototype-status"><span>{prototype.status}</span>{prototype.locked ? <span>Locked</span> : null}</div></header>
    {prototype.status === "generating" || prototype.status === "failed" ? <BlankView prototype={prototype} /> : prototype.kind === "mobile" || prototype.kind === "web" ? (prototype.kind === "mobile" ? <KonstaProvider theme="ios"><div className={`prototype-pages${focused ? " interactive" : ""}`}>{prototype.pages.map((page) => <UiPageView key={page.id} page={page} prototype={prototype} focused={focused} selectedNodeIds={selectedNodeIds} nodePreview={nodePreview} startNodeDrag={startNodeDrag} dispatch={dispatch} />)}</div></KonstaProvider> : <div className={`prototype-pages${focused ? " interactive" : ""}`}>{prototype.pages.map((page) => <UiPageView key={page.id} page={page} prototype={prototype} focused={focused} selectedNodeIds={selectedNodeIds} nodePreview={nodePreview} startNodeDrag={startNodeDrag} dispatch={dispatch} />)}</div>) : prototype.kind === "diagram" ? <DiagramView prototype={prototype} focused={focused} selectedNodeIds={selectedNodeIds} nodePreview={nodePreview} startNodeDrag={startNodeDrag} dispatch={dispatch} /> : <BlankView prototype={prototype} focused={focused} selectedNodeIds={selectedNodeIds} nodePreview={nodePreview} startNodeDrag={startNodeDrag} dispatch={dispatch} />}
  </article>;
}

const nodeTypes = { prototype: PrototypeNode };

export function InfiniteCanvas({ state, dispatch }: CanvasProps) {
  const [nodePreview, setNodePreview] = useState<Record<string, Point>>({});
  const zoom = useRef(state.viewport.zoom);
  const flow = useRef<ReactFlowInstance<PrototypeFlowNode> | undefined>(undefined);
  const lastFittedPrototypeId = useRef<string | undefined>(undefined);
  const startNodeDrag = useCallback((event: ReactPointerEvent, prototypeId: string, pageId: string | undefined, node: { id: string; x: number; y: number }) => {
    if (event.button !== 0) return;
    const start = { x: event.clientX, y: event.clientY };
    const position = (pointer: PointerEvent): Point => ({ x: node.x + (pointer.clientX - start.x) / zoom.current, y: node.y + (pointer.clientY - start.y) / zoom.current });
    const move = (pointer: PointerEvent) => setNodePreview({ [node.id]: position(pointer) });
    const finish = (pointer: PointerEvent) => {
      const next = position(pointer);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", finish);
      dispatch({ type: "moveNode", prototypeId, ...(pageId === undefined ? {} : { pageId }), nodeId: node.id, ...next });
      setNodePreview({});
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", finish, { once: true });
    window.addEventListener("pointercancel", finish, { once: true });
  }, [dispatch]);
  const mappedNodes = useMemo<PrototypeFlowNode[]>(() => state.prototypes.map((prototype) => {
    const size = prototypeSize(prototype); const focused = state.focusedPrototypeId === prototype.id;
    return { id: prototype.id, type: "prototype", position: { x: prototype.x, y: prototype.y }, selected: state.selection.prototypeId === prototype.id, draggable: !prototype.locked && !focused, dragHandle: ".prototype-chrome", width: size.width, height: size.height + 42, data: { prototype, focused, selectedNodeIds: state.selection.nodeIds, nodePreview, dispatch, startNodeDrag } };
  }), [dispatch, nodePreview, startNodeDrag, state.focusedPrototypeId, state.prototypes, state.selection.nodeIds, state.selection.prototypeId]);
  const [nodes, setNodes] = useNodesState<PrototypeFlowNode>(mappedNodes);
  const onNodesChange = useCallback((changes: NodeChange<PrototypeFlowNode>[]) => {
    setNodes((current) => applyNodeChanges(canonicalNodeChanges(changes), current));
  }, [setNodes]);

  useEffect(() => setNodes(mappedNodes), [mappedNodes, setNodes]);
  useEffect(() => {
    if (state.focusedPrototypeId === undefined) {
      lastFittedPrototypeId.current = undefined;
      return;
    }
    const focused = mappedNodes.find((node) => node.id === state.focusedPrototypeId);
    if (!shouldFitFocusedPrototype(lastFittedPrototypeId.current, state.focusedPrototypeId, focused !== undefined) || focused === undefined || flow.current === undefined) return;
    lastFittedPrototypeId.current = focused.id;
    void flow.current.fitView({ nodes: [focused], padding: 0.18, maxZoom: 0.9 });
  }, [mappedNodes, state.focusedPrototypeId]);

  return <section className="infinite-canvas" aria-label="Infinite prototype canvas"><ReactFlow<PrototypeFlowNode>
    nodes={nodes} nodeTypes={nodeTypes} onNodesChange={onNodesChange} minZoom={0.1} maxZoom={2.4} defaultViewport={state.viewport as FlowViewport}
    nodesConnectable={false} elementsSelectable={false} deleteKeyCode={null} elevateNodesOnSelect selectionOnDrag={false}
    onPaneClick={(event) => {
      if (event.target instanceof Element && event.target.closest("[data-render-object]") !== null) return;
      dispatch({ type: "selectPrototype" });
    }}
    onInit={(instance) => {
      flow.current = instance;
      const selected = nodes.find((node) => node.id === state.selection.prototypeId);
      if (selected !== undefined) {
        lastFittedPrototypeId.current = selected.id;
        void instance.fitView({ nodes: [selected], padding: 0.18, maxZoom: 0.9 });
      }
    }}
    onNodeClick={(event, node) => {
      if (event.target instanceof Element && event.target.closest("[data-render-object]") !== null) return;
      dispatch({ type: "selectPrototype", prototypeId: node.id });
    }}
    onNodeDragStop={(_, node) => dispatch({ type: "movePrototype", prototypeId: node.id, x: node.position.x, y: node.position.y })}
    onMove={(_, viewport) => { zoom.current = viewport.zoom; }} onMoveEnd={(_, viewport) => dispatch({ type: "setViewport", viewport })}
  ><Background variant={BackgroundVariant.Dots} gap={22} size={1} color="#c5cad6" /><Controls showInteractive={false} position="bottom-right" /></ReactFlow></section>;
}
