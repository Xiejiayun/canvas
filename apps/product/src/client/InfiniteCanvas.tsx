import { useEffect, useMemo, useRef, useState, type CSSProperties, type Dispatch, type PointerEvent as ReactPointerEvent, type WheelEvent } from "react";

import { clampZoom, fitViewport } from "./canvas-viewport";
import { prototypeSize, type DiagramNode, type DiagramPrototype, type Point, type Prototype, type UiNode, type UiPage, type UiPrototype, type Viewport } from "./model";
import type { WorkspaceAction, WorkspaceState } from "./workspace-state";

type DragState =
  | { kind: "pan"; client: Point; viewport: Viewport }
  | { kind: "prototype"; prototypeId: string; client: Point; origin: Point }
  | { kind: "node"; prototypeId: string; pageId?: string; nodeId: string; client: Point; origin: Point };

interface CanvasProps {
  state: WorkspaceState;
  dispatch: Dispatch<WorkspaceAction>;
}

function nodeStyle(node: UiNode, preview?: Point): CSSProperties {
  return {
    left: preview?.x ?? node.x,
    top: preview?.y ?? node.y,
    width: node.width,
    height: node.height,
    background: node.fill,
    color: node.color,
    fontSize: node.fontSize,
    borderRadius: node.borderRadius ?? 10,
  };
}

function UiNodeView({
  node,
  prototypeId,
  pageId,
  root,
  selected,
  preview,
  onPointerDown,
  dispatch,
}: {
  node: UiNode;
  prototypeId: string;
  pageId?: string;
  root?: boolean;
  selected: boolean;
  preview?: Point;
  onPointerDown(event: ReactPointerEvent, node: UiNode): void;
  dispatch: Dispatch<WorkspaceAction>;
}) {
  const editable = node.kind === "text" || node.kind === "component";
  return (
    <div
      className={`ui-node ${node.kind}${root === true ? " root-container" : ""}${selected ? " selected" : ""}${node.locked === true ? " locked" : ""}`}
      style={nodeStyle(node, preview)}
      data-render-object={node.id}
      onPointerDown={(event) => onPointerDown(event, node)}
    >
      {node.kind === "image" ? <span className="image-placeholder">{node.alt ?? node.label}</span> : node.kind === "container" ? null : (
        <span
          contentEditable={editable && selected}
          suppressContentEditableWarning
          onPointerDown={(event) => { if (editable && selected) event.stopPropagation(); }}
          onBlur={(event) => {
            if (!editable) return;
            dispatch({ type: "updateNode", prototypeId, ...(pageId === undefined ? {} : { pageId }), nodeId: node.id, fields: { text: event.currentTarget.textContent ?? "" } });
          }}
        >{node.text ?? node.label}</span>
      )}
      {node.targetPageId === undefined ? null : <span className="interaction-dot" title="Interactive page link" />}
    </div>
  );
}

function UiPageView({
  page,
  prototype,
  focused,
  selectedNodeIds,
  nodePreview,
  startNodeDrag,
  dispatch,
}: {
  page: UiPage;
  prototype: UiPrototype;
  focused: boolean;
  selectedNodeIds: string[];
  nodePreview: Record<string, Point>;
  startNodeDrag(event: ReactPointerEvent, prototypeId: string, pageId: string | undefined, node: { id: string; x: number; y: number }): void;
  dispatch: Dispatch<WorkspaceAction>;
}) {
  return (
    <article
      className={`page-frame ${prototype.kind}${prototype.activePageId === page.id ? " active" : ""}`}
      style={{ width: page.width, height: page.height, background: page.background }}
      onPointerDown={(event) => {
        if (!focused || event.target !== event.currentTarget) return;
        event.stopPropagation();
        dispatch({ type: "setActivePage", prototypeId: prototype.id, pageId: page.id });
        dispatch({ type: "clearNodeSelection" });
      }}
    >
      <div className="page-label">{page.name}</div>
      {page.nodes.map((node) => (
        <UiNodeView
          key={node.id}
          node={node}
          prototypeId={prototype.id}
          pageId={page.id}
          root={page.rootNodeIds?.includes(node.id) ?? (node.parentId === undefined && node.kind === "container")}
          selected={selectedNodeIds.includes(node.id)}
          preview={nodePreview[node.id]}
          dispatch={dispatch}
          onPointerDown={(event, selectedNode) => {
            if (!focused || selectedNode.locked === true) return;
            event.stopPropagation();
            dispatch({ type: "selectNode", prototypeId: prototype.id, pageId: page.id, nodeId: selectedNode.id, additive: event.metaKey || event.ctrlKey || event.shiftKey });
            startNodeDrag(event, prototype.id, page.id, selectedNode);
          }}
        />
      ))}
    </article>
  );
}

function DiagramNodeShape({ node }: { node: DiagramNode }) {
  if (node.shape === "ellipse") return <ellipse cx={node.x + node.width / 2} cy={node.y + node.height / 2} rx={node.width / 2} ry={node.height / 2} />;
  if (node.shape === "diamond") {
    const centerX = node.x + node.width / 2;
    const centerY = node.y + node.height / 2;
    return <polygon points={`${centerX},${node.y} ${node.x + node.width},${centerY} ${centerX},${node.y + node.height} ${node.x},${centerY}`} />;
  }
  if (node.shape === "lifeline") {
    const centerX = node.x + node.width / 2;
    return <><rect x={node.x} y={node.y} width={node.width} height={42} rx={12} /><line className="lifeline" x1={centerX} y1={node.y + 42} x2={centerX} y2={node.y + node.height} /></>;
  }
  return <rect x={node.x} y={node.y} width={node.width} height={node.height} rx={node.shape === "rounded" ? 16 : 3} />;
}

function DiagramView({
  prototype,
  focused,
  selectedNodeIds,
  nodePreview,
  startNodeDrag,
  dispatch,
}: {
  prototype: DiagramPrototype;
  focused: boolean;
  selectedNodeIds: string[];
  nodePreview: Record<string, Point>;
  startNodeDrag(event: ReactPointerEvent, prototypeId: string, pageId: string | undefined, node: { id: string; x: number; y: number }): void;
  dispatch: Dispatch<WorkspaceAction>;
}) {
  const nodes = useMemo(() => new Map(prototype.nodes.map((node) => [node.id, node])), [prototype.nodes]);
  return (
    <svg className="diagram-surface" width={prototype.width} height={prototype.height} viewBox={`0 0 ${prototype.width} ${prototype.height}`}>
      <defs><marker id={`arrow-${prototype.id}`} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" /></marker></defs>
      {prototype.edges.map((edge) => {
        const source = nodes.get(edge.sourceId);
        const target = nodes.get(edge.targetId);
        if (source === undefined || target === undefined) return null;
        const sourcePreview = nodePreview[source.id];
        const targetPreview = nodePreview[target.id];
        const x1 = (sourcePreview?.x ?? source.x) + source.width / 2;
        const y1 = (sourcePreview?.y ?? source.y) + source.height / 2;
        const x2 = (targetPreview?.x ?? target.x) + target.width / 2;
        const y2 = (targetPreview?.y ?? target.y) + target.height / 2;
        return <g key={edge.id} data-render-object={edge.id}><line className="diagram-edge-hit" x1={x1} y1={y1} x2={x2} y2={y2} /><line className={`diagram-edge${edge.dashed === true ? " dashed" : ""}`} x1={x1} y1={y1} x2={x2} y2={y2} markerEnd={`url(#arrow-${prototype.id})`} />{edge.label === undefined ? null : <text className="edge-label" x={(x1 + x2) / 2} y={(y1 + y2) / 2 - 8}>{edge.label}</text>}</g>;
      })}
      {prototype.nodes.map((node) => {
        const preview = nodePreview[node.id];
        const translated = preview === undefined ? undefined : `translate(${preview.x - node.x} ${preview.y - node.y})`;
        return (
          <g
            key={node.id}
            className={`diagram-node${selectedNodeIds.includes(node.id) ? " selected" : ""}`}
            style={{ color: node.fill }}
            transform={translated}
            data-render-object={node.id}
            onPointerDown={(event) => {
              if (!focused || node.locked === true) return;
              event.stopPropagation();
              dispatch({ type: "selectNode", prototypeId: prototype.id, nodeId: node.id, additive: event.metaKey || event.ctrlKey || event.shiftKey });
              startNodeDrag(event, prototype.id, undefined, node);
            }}
          >
            <DiagramNodeShape node={node} />
            <text x={node.x + node.width / 2} y={node.shape === "lifeline" ? node.y + 27 : node.y + node.height / 2 + 5}>{node.label}</text>
          </g>
        );
      })}
    </svg>
  );
}

function BlankView({ prototype, focused, selectedNodeIds = [], nodePreview = {}, startNodeDrag, dispatch }: {
  prototype: Prototype;
  focused?: boolean;
  selectedNodeIds?: string[];
  nodePreview?: Record<string, Point>;
  startNodeDrag?: (event: ReactPointerEvent, prototypeId: string, pageId: string | undefined, node: { id: string; x: number; y: number }) => void;
  dispatch?: Dispatch<WorkspaceAction>;
}) {
  const size = prototypeSize(prototype);
  if (prototype.kind !== "blank" || prototype.status === "generating" || prototype.status === "failed") {
    return <div className="blank-surface" style={{ width: size.width, height: size.height }}><span>{prototype.generationLabel ?? "Blank canvas"}</span></div>;
  }
  return (
    <div className="blank-surface editable" style={{ width: size.width, height: size.height }}>
      <span>Blank canvas</span>
      {prototype.nodes.map((node) => (
        <UiNodeView
          key={node.id}
          node={node}
          prototypeId={prototype.id}
          selected={selectedNodeIds.includes(node.id)}
          preview={nodePreview[node.id]}
          dispatch={dispatch as Dispatch<WorkspaceAction>}
          onPointerDown={(event, selectedNode) => {
            if (focused !== true || selectedNode.locked === true || dispatch === undefined || startNodeDrag === undefined) return;
            event.stopPropagation();
            dispatch({ type: "selectNode", prototypeId: prototype.id, nodeId: selectedNode.id, additive: event.metaKey || event.ctrlKey || event.shiftKey });
            startNodeDrag(event, prototype.id, undefined, selectedNode);
          }}
        />
      ))}
    </div>
  );
}

export function InfiniteCanvas({ state, dispatch }: CanvasProps) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const initialFitDone = useRef(false);
  const [drag, setDrag] = useState<DragState>();
  const [prototypePreview, setPrototypePreview] = useState<Record<string, Point>>({});
  const [nodePreview, setNodePreview] = useState<Record<string, Point>>({});
  const promptEmpty = state.activePanel === "prompt" && state.conversations.length === 0;
  const safeInsets = useMemo(() => promptEmpty ? { left: 24, top: 24, right: 24, bottom: 220 } : { left: 340, top: 24, right: 24, bottom: 72 }, [promptEmpty]);

  useEffect(() => {
    if (initialFitDone.current || state.prototypes.length === 0 || state.busyGenerationIds.length > 0) return;
    const frame = window.requestAnimationFrame(() => {
      const element = viewportRef.current;
      if (element === null || initialFitDone.current) return;
      const selected = state.prototypes.find((prototype) => prototype.id === state.selection.prototypeId) ?? state.prototypes[0];
      initialFitDone.current = true;
      dispatch({ type: "setViewport", viewport: fitViewport(selected === undefined ? state.prototypes : [selected], element.clientWidth, element.clientHeight, safeInsets) });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [dispatch, safeInsets, state.busyGenerationIds.length, state.prototypes, state.selection.prototypeId]);

  useEffect(() => {
    if (drag === undefined) return;
    const move = (event: PointerEvent) => {
      if (drag.kind === "pan") {
        dispatch({ type: "setViewport", viewport: { ...drag.viewport, x: drag.viewport.x + event.clientX - drag.client.x, y: drag.viewport.y + event.clientY - drag.client.y } });
      } else {
        const point = { x: drag.origin.x + (event.clientX - drag.client.x) / state.viewport.zoom, y: drag.origin.y + (event.clientY - drag.client.y) / state.viewport.zoom };
        if (drag.kind === "prototype") setPrototypePreview({ [drag.prototypeId]: point });
        else setNodePreview({ [drag.nodeId]: point });
      }
    };
    const up = (event: PointerEvent) => {
      if (drag.kind === "prototype") {
        const point = { x: drag.origin.x + (event.clientX - drag.client.x) / state.viewport.zoom, y: drag.origin.y + (event.clientY - drag.client.y) / state.viewport.zoom };
        dispatch({ type: "movePrototype", prototypeId: drag.prototypeId, ...point });
      }
      if (drag.kind === "node") {
        const point = { x: drag.origin.x + (event.clientX - drag.client.x) / state.viewport.zoom, y: drag.origin.y + (event.clientY - drag.client.y) / state.viewport.zoom };
        dispatch({ type: "moveNode", prototypeId: drag.prototypeId, ...(drag.pageId === undefined ? {} : { pageId: drag.pageId }), nodeId: drag.nodeId, ...point });
      }
      setPrototypePreview({});
      setNodePreview({});
      setDrag(undefined);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up, { once: true });
    return () => { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); };
  }, [dispatch, drag, state.viewport.zoom]);

  const zoomAt = (event: WheelEvent<HTMLDivElement>) => {
    event.preventDefault();
    const rect = viewportRef.current?.getBoundingClientRect();
    if (rect === undefined) return;
    const nextZoom = clampZoom(state.viewport.zoom * (event.deltaY > 0 ? 0.9 : 1.1));
    const clientX = event.clientX - rect.left;
    const clientY = event.clientY - rect.top;
    const worldX = (clientX - state.viewport.x) / state.viewport.zoom;
    const worldY = (clientY - state.viewport.y) / state.viewport.zoom;
    dispatch({ type: "setViewport", viewport: { zoom: nextZoom, x: clientX - worldX * nextZoom, y: clientY - worldY * nextZoom } });
  };

  const setZoom = (zoom: number) => {
    const element = viewportRef.current;
    if (element === null) return;
    const nextZoom = clampZoom(zoom);
    const centerX = element.clientWidth / 2;
    const centerY = element.clientHeight / 2;
    const worldX = (centerX - state.viewport.x) / state.viewport.zoom;
    const worldY = (centerY - state.viewport.y) / state.viewport.zoom;
    dispatch({ type: "setViewport", viewport: { zoom: nextZoom, x: centerX - worldX * nextZoom, y: centerY - worldY * nextZoom } });
  };

  const fitAll = () => {
    const element = viewportRef.current;
    if (element !== null) dispatch({ type: "setViewport", viewport: fitViewport(state.prototypes, element.clientWidth, element.clientHeight, safeInsets) });
  };

  const fitSelection = () => {
    const selected = state.prototypes.find((prototype) => prototype.id === state.selection.prototypeId);
    const element = viewportRef.current;
    if (selected === undefined || element === null) return;
    const size = prototypeSize(selected);
    const availableWidth = element.clientWidth - safeInsets.left - safeInsets.right;
    const availableHeight = element.clientHeight - safeInsets.top - safeInsets.bottom;
    const zoom = clampZoom(Math.min((availableWidth - 80) / size.width, (availableHeight - 80) / (size.height + 42)));
    dispatch({ type: "setViewport", viewport: { zoom, x: safeInsets.left + availableWidth / 2 - (selected.x + size.width / 2) * zoom, y: safeInsets.top + availableHeight / 2 - (selected.y + size.height / 2) * zoom } });
  };

  const startNodeDrag = (event: ReactPointerEvent, prototypeId: string, pageId: string | undefined, node: { id: string; x: number; y: number }) => {
    if (event.button !== 0) return;
    setDrag({ kind: "node", prototypeId, ...(pageId === undefined ? {} : { pageId }), nodeId: node.id, client: { x: event.clientX, y: event.clientY }, origin: { x: node.x, y: node.y } });
  };

  return (
    <section
      ref={viewportRef}
      className="infinite-canvas"
      aria-label="Infinite prototype canvas"
      onWheel={zoomAt}
      onPointerDown={(event) => {
        if (event.button !== 0 || event.target !== event.currentTarget) return;
        dispatch({ type: "selectPrototype" });
        setDrag({ kind: "pan", client: { x: event.clientX, y: event.clientY }, viewport: state.viewport });
      }}
    >
      <div className="canvas-grid" aria-hidden />
      <div className="canvas-world" style={{ transform: `translate(${state.viewport.x}px, ${state.viewport.y}px) scale(${state.viewport.zoom})` }}>
        {state.prototypes.map((prototype) => {
          const size = prototypeSize(prototype);
          const preview = prototypePreview[prototype.id];
          const focused = state.focusedPrototypeId === prototype.id;
          const selected = state.selection.prototypeId === prototype.id;
          return (
            <article
              key={prototype.id}
              className={`prototype-frame ${prototype.kind} ${prototype.status}${selected ? " selected" : ""}${focused ? " focused" : ""}`}
              style={{ left: preview?.x ?? prototype.x, top: preview?.y ?? prototype.y, width: size.width, minHeight: size.height + 42 }}
              data-prototype={prototype.id}
              onPointerDown={(event) => {
                event.stopPropagation();
                dispatch({ type: "selectPrototype", prototypeId: prototype.id });
              }}
              onDoubleClick={(event) => {
                event.stopPropagation();
                dispatch({ type: "focusPrototype", prototypeId: prototype.id });
              }}
            >
              <header
                className="prototype-chrome"
                onPointerDown={(event) => {
                  if (event.button !== 0 || prototype.locked || focused) return;
                  event.stopPropagation();
                  setDrag({ kind: "prototype", prototypeId: prototype.id, client: { x: event.clientX, y: event.clientY }, origin: { x: prototype.x, y: prototype.y } });
                }}
              >
                <div><strong>{prototype.title}</strong><span>{prototype.kind} · v{prototype.version}</span></div>
                <div className="prototype-status"><span>{prototype.status}</span>{prototype.locked ? <span>Locked</span> : null}</div>
              </header>
              {prototype.status === "generating" || prototype.status === "failed" ? (
                <BlankView prototype={prototype} />
              ) : prototype.kind === "mobile" || prototype.kind === "web" ? (
                <div className={`prototype-pages${focused ? " interactive" : ""}`}>
                  {prototype.pages.map((page) => <UiPageView key={page.id} page={page} prototype={prototype} focused={focused} selectedNodeIds={state.selection.nodeIds} nodePreview={nodePreview} startNodeDrag={startNodeDrag} dispatch={dispatch} />)}
                </div>
              ) : prototype.kind === "diagram" ? (
                <DiagramView prototype={prototype} focused={focused} selectedNodeIds={state.selection.nodeIds} nodePreview={nodePreview} startNodeDrag={startNodeDrag} dispatch={dispatch} />
              ) : <BlankView prototype={prototype} focused={focused} selectedNodeIds={state.selection.nodeIds} nodePreview={nodePreview} startNodeDrag={startNodeDrag} dispatch={dispatch} />}
            </article>
          );
        })}
      </div>
      <div className="canvas-zoom-controls" aria-label="Canvas zoom controls">
        <button type="button" onClick={() => setZoom(state.viewport.zoom / 1.2)} aria-label="Zoom out">−</button>
        <label><span className="sr-only">Zoom percentage</span><input value={`${Math.round(state.viewport.zoom * 100)}%`} onChange={(event) => setZoom(Number.parseFloat(event.target.value) / 100)} /></label>
        <button type="button" onClick={() => setZoom(state.viewport.zoom * 1.2)} aria-label="Zoom in">+</button>
        <button type="button" onClick={fitAll}>Fit all</button>
        <button type="button" onClick={fitSelection} disabled={state.selection.prototypeId === undefined}>Fit selection</button>
      </div>
      <div className="canvas-breadcrumb">Canvas{state.selection.prototypeId === undefined ? "" : ` / ${state.prototypes.find((prototype) => prototype.id === state.selection.prototypeId)?.title ?? "Prototype"}`}{state.focusedPrototypeId === undefined ? "" : " / Edit"}</div>
    </section>
  );
}
