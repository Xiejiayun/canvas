import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type CSSProperties,
} from "react";
import {
  Background,
  BackgroundVariant,
  Controls,
  Handle,
  MarkerType,
  MiniMap,
  Position,
  ReactFlow,
  type Connection,
  type Edge,
  type Node,
  type NodeProps,
} from "@xyflow/react";
import {
  WORKFLOW_BLOCK_KINDS,
  WORKFLOW_BLOCK_PORTS,
  type WorkflowBlock,
  type WorkflowBlockKind,
  type WorkflowBlockRunStatus,
  type WorkflowGraphDocument,
  type WorkflowRunEvent,
  type WorkflowRunSnapshot,
} from "@societas/workflow-graph/client";
import {
  AlertTriangle,
  Braces,
  Check,
  CircleStop,
  Database,
  Download,
  FileCheck2,
  GitBranch,
  LoaderCircle,
  MessageSquareText,
  Network,
  PanelTop,
  Play,
  Plus,
  RefreshCcw,
  Save,
  Search,
  Trash2,
} from "lucide-react";

import "./workflow.css";
import { nextClientId } from "./client-id";
import {
  connectWorkflowGraph,
  createWorkflowBlock,
  removeWorkflowBlocks,
  workflowBlockLabel,
  workflowConfigSummary,
  workflowRunIssue,
  workflowStarterBlocks,
} from "./workflow-editor";
import { createWorkflowApi, type WorkflowApi } from "./workflow-api";

type WorkflowBusy = "create" | "save" | "run" | "cancel" | "retry";
type WorkflowNodeData = {
  block: WorkflowBlock;
  status: WorkflowBlockRunStatus;
};
type WorkflowFlowNode = Node<WorkflowNodeData, "workflowBlock">;

const BLOCK_ICONS: Readonly<Record<WorkflowBlockKind, typeof Braces>> = {
  input: Braces,
  source: Database,
  prompt: MessageSquareText,
  research: Search,
  prototype: PanelTop,
  diagram: Network,
  review: FileCheck2,
  export: Download,
};

const ACTIVE_RUN_STATUSES = new Set(["queued", "running"]);

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Workflow operation failed.";
}

function activeRun(run: WorkflowRunSnapshot | undefined): boolean {
  return run !== undefined && ACTIVE_RUN_STATUSES.has(run.status);
}

function runStorageKey(projectId: string, graphId: string): string {
  return `canvas.workflow.lastRun.${projectId}.${graphId}`;
}

function rememberRun(projectId: string, run: WorkflowRunSnapshot): void {
  if (typeof window !== "undefined") {
    window.localStorage.setItem(runStorageKey(projectId, run.run.graphId), run.run.runId);
  }
}

async function loadRememberedRun(
  api: WorkflowApi,
  projectId: string,
  graphId: string,
): Promise<{ run: WorkflowRunSnapshot; events: WorkflowRunEvent[] } | undefined> {
  if (typeof window === "undefined") return undefined;
  const key = runStorageKey(projectId, graphId);
  const runId = window.localStorage.getItem(key);
  if (runId === null) return undefined;
  try {
    const [run, events] = await Promise.all([
      api.getRun(projectId, runId),
      api.listRunEvents(projectId, runId),
    ]);
    return { run, events };
  } catch (error) {
    window.localStorage.removeItem(key);
    throw error;
  }
}

function handleOffset(index: number, count: number): CSSProperties {
  return { top: `${((index + 1) / (count + 1)) * 100}%` };
}

export function WorkflowBlockNode({ data, selected }: NodeProps<WorkflowFlowNode>) {
  const { block, status } = data;
  const Icon = BLOCK_ICONS[block.kind];
  const ports = WORKFLOW_BLOCK_PORTS[block.kind];
  return <article className={`workflow-block kind-${block.kind} status-${status}${selected ? " selected" : ""}`}>
    {ports.inputs.map((port, index) => <span className="workflow-port input" style={handleOffset(index, ports.inputs.length)} key={port.portId}>
      <Handle type="target" position={Position.Left} id={`in:${port.portId}`} title={`${port.portId} · accepts ${port.accepts.join(", ")}`} />
      <i>{port.portId}{port.required ? " *" : ""}</i>
    </span>)}
    <header><span><Icon size={15} /></span><div><small>{workflowBlockLabel(block.kind)}</small><strong>{block.label}</strong></div><em>{status}</em></header>
    <p>{workflowConfigSummary(block)}</p>
    <footer><span>{ports.inputs.length} in</span><span>{ports.outputs.length} out</span></footer>
    {ports.outputs.map((port, index) => <span className="workflow-port output" style={handleOffset(index, ports.outputs.length)} key={port.portId}>
      <i>{port.portId}</i>
      <Handle type="source" position={Position.Right} id={`out:${port.portId}`} title={`${port.portId} · provides ${port.provides}`} />
    </span>)}
  </article>;
}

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
  if (block.kind === "prototype" || block.kind === "diagram") return { ...block, config: { intent: value } };
  if (block.kind === "review") return { ...block, config: { rubric: value } };
  return block;
}

export function WorkflowBlockInspector({
  block,
  disabled,
  run,
  onChange,
  onDelete,
}: {
  block: WorkflowBlock;
  disabled: boolean;
  run?: WorkflowRunSnapshot;
  onChange(block: WorkflowBlock): void;
  onDelete(): void;
}) {
  const field = configField(block);
  const blockRun = run?.blocks.find((candidate) => candidate.blockId === block.blockId);
  const attempt = blockRun?.attempts.at(-1);
  return <section className="workflow-inspector-section block-editor" aria-label="Selected workflow block">
    <header><div><small>Selected block</small><strong>{workflowBlockLabel(block.kind)}</strong></div><button type="button" disabled={disabled} onClick={onDelete} aria-label="Delete selected block"><Trash2 size={14} /></button></header>
    <label>Label<input disabled={disabled} value={block.label} onChange={(event) => onChange({ ...block, label: event.target.value })} /></label>
    {field === undefined ? <label>Export format<select disabled={disabled} value={block.kind === "export" ? block.config.format : "png"} onChange={(event) => {
      if (block.kind === "export") onChange({ ...block, config: { format: event.target.value as "json" | "svg" | "png" } });
    }}><option value="json">JSON</option><option value="svg">SVG</option><option value="png">PNG</option></select></label> : <label>{field.label}<textarea disabled={disabled} rows={5} value={field.value} onChange={(event) => onChange(withConfigValue(block, event.target.value))} /></label>}
    {blockRun === undefined ? null : <div className={`workflow-block-result status-${blockRun.status}`}><strong>{blockRun.status}</strong><span>{attempt === undefined ? "Not attempted" : `Attempt ${attempt.attemptNumber}`}</span>{attempt?.error === undefined ? null : <p>{attempt.error.message}</p>}{attempt?.outputs?.map((output) => <details key={output.portId}><summary>{output.portId} · {output.context.kind}</summary><pre>{JSON.stringify(output.context.value, null, 2)}</pre></details>)}</div>}
  </section>;
}

function eventLabel(event: WorkflowRunEvent, blockLabels: ReadonlyMap<string, string>): string {
  if (event.type === "block_started") return `${blockLabels.get(event.blockId) ?? event.blockId} started`;
  if (event.type === "block_succeeded") return `${blockLabels.get(event.blockId) ?? event.blockId} succeeded`;
  if (event.type === "block_failed") return `${blockLabels.get(event.blockId) ?? event.blockId} failed`;
  return event.type.replaceAll("_", " ");
}

function RunPanel({
  run,
  events,
  blockLabels,
  busy,
  onCancel,
  onRetry,
}: {
  run?: WorkflowRunSnapshot;
  events: WorkflowRunEvent[];
  blockLabels: ReadonlyMap<string, string>;
  busy?: WorkflowBusy;
  onCancel(): void;
  onRetry(): void;
}) {
  return <section className="workflow-inspector-section run-panel" aria-label="Workflow run status">
    <header><div><small>Latest run</small><strong>{run?.status ?? "Not started"}</strong></div>{run === undefined ? null : <span>#{run.run.runId.slice(-6)}</span>}</header>
    {run === undefined ? <p>Save a runnable graph, then start it to see live block status and durable events.</p> : <>
      <div className="run-progress"><i style={{ width: `${run.blocks.length === 0 ? 0 : (run.blocks.filter((block) => block.status === "succeeded").length / run.blocks.length) * 100}%` }} /></div>
      <div className="run-counts"><span>{run.blocks.filter((block) => block.status === "succeeded").length}/{run.blocks.length} complete</span><span>{run.highWaterSequence} events</span></div>
      {activeRun(run) ? <button type="button" disabled={busy !== undefined} onClick={onCancel}><CircleStop size={13} />Cancel run</button> : null}
      {run.status === "failed" || run.status === "cancelled" ? <button type="button" disabled={busy !== undefined} onClick={onRetry}><RefreshCcw size={13} />Retry as new run</button> : null}
    </>}
    {events.length === 0 ? null : <ol className="workflow-events">{events.slice(-12).reverse().map((event) => <li key={event.eventId}><i /><div><strong>{eventLabel(event, blockLabels)}</strong><small>sequence {event.sequence}</small></div></li>)}</ol>}
  </section>;
}

export interface WorkflowStudioProps {
  projectId: string;
  api?: WorkflowApi;
}

export function WorkflowStudio({ projectId, api: injectedApi }: WorkflowStudioProps) {
  const api = useMemo(() => injectedApi ?? createWorkflowApi(), [injectedApi]);
  const [graphs, setGraphs] = useState<WorkflowGraphDocument[]>([]);
  const [graph, setGraph] = useState<WorkflowGraphDocument>();
  const [selectedBlockId, setSelectedBlockId] = useState<string>();
  const [dirty, setDirty] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<WorkflowBusy>();
  const [error, setError] = useState<string>();
  const [run, setRun] = useState<WorkflowRunSnapshot>();
  const [events, setEvents] = useState<WorkflowRunEvent[]>([]);

  useEffect(() => {
    let disposed = false;
    void api.listGraphs(projectId).then((loaded) => {
      if (disposed) return;
      setGraphs(loaded);
      setGraph(loaded[0]);
      setSelectedBlockId(loaded[0]?.blocks[0]?.blockId);
      setError(undefined);
      const first = loaded[0];
      if (first !== undefined) {
        void loadRememberedRun(api, projectId, first.graphId).then((remembered) => {
          if (disposed || remembered === undefined) return;
          setRun(remembered.run);
          setEvents(remembered.events);
        }, () => undefined);
      }
    }, (reason: unknown) => {
      if (!disposed) setError(errorMessage(reason));
    }).finally(() => {
      if (!disposed) setLoading(false);
    });
    return () => { disposed = true; };
  }, [api, projectId]);

  const monitoredRunId = run?.run.runId;
  const runIsActive = activeRun(run);
  const eventCursor = events.at(-1)?.sequence ?? 0;
  useEffect(() => {
    if (!runIsActive || monitoredRunId === undefined) return;
    let disposed = false;
    let timer: number | undefined;
    const poll = async (): Promise<void> => {
      try {
        const [nextRun, nextEvents] = await Promise.all([
          api.getRun(projectId, monitoredRunId),
          api.listRunEvents(projectId, monitoredRunId, eventCursor),
        ]);
        if (disposed) return;
        setRun(nextRun);
        setEvents((current) => [
          ...current,
          ...nextEvents.filter(
            (event) => !current.some((candidate) => candidate.eventId === event.eventId),
          ),
        ]);
        if (activeRun(nextRun)) timer = window.setTimeout(() => void poll(), 300);
      } catch (reason) {
        if (!disposed) setError(errorMessage(reason));
      }
    };
    timer = window.setTimeout(() => void poll(), 100);
    return () => {
      disposed = true;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [api, eventCursor, monitoredRunId, projectId, runIsActive]);

  const selectedBlock = graph?.blocks.find((block) => block.blockId === selectedBlockId);
  const editingDisabled = busy !== undefined || activeRun(run);
  const runIssue = graph === undefined ? "Create a workflow first." : workflowRunIssue(graph);

  const changeGraph = useCallback((next: WorkflowGraphDocument) => {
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
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setBusy(undefined);
    }
  };

  const save = async (): Promise<WorkflowGraphDocument | undefined> => {
    if (graph === undefined) return undefined;
    if (!dirty) return graph;
    const saved = await api.saveGraph(projectId, graph, nextClientId("workflow-save"));
    setGraph(saved);
    setGraphs((current) => current.map((candidate) => candidate.graphId === saved.graphId ? saved : candidate));
    setDirty(false);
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
      setEvents([]);
    } catch (reason) {
      setError(errorMessage(reason));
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
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setBusy(undefined);
    }
  };

  const blockStatuses = new Map(run?.blocks.map((block) => [block.blockId, block.status]) ?? []);
  const blockLabels = new Map(graph?.blocks.map((block) => [block.blockId, block.label]) ?? []);
  const nodes: WorkflowFlowNode[] = (graph?.blocks ?? []).map((block) => ({
    id: block.blockId,
    type: "workflowBlock",
    position: block.position,
    selected: block.blockId === selectedBlockId,
    data: { block, status: blockStatuses.get(block.blockId) ?? "pending" },
  }));
  const flowEdges: Edge[] = (graph?.edges ?? []).map((edge) => ({
    id: edge.edgeId,
    source: edge.sourceBlockId,
    sourceHandle: `out:${edge.sourcePortId}`,
    target: edge.targetBlockId,
    targetHandle: `in:${edge.targetPortId}`,
    markerEnd: { type: MarkerType.ArrowClosed },
    animated: blockStatuses.get(edge.sourceBlockId) === "running",
  }));

  const connect = (connection: Connection): void => {
    if (
      graph === undefined
      || editingDisabled
      || connection.source === null
      || connection.target === null
      || !connection.sourceHandle?.startsWith("out:")
      || !connection.targetHandle?.startsWith("in:")
    ) return;
    try {
      changeGraph(connectWorkflowGraph(graph, {
        edgeId: nextClientId("workflow-edge"),
        sourceBlockId: connection.source,
        sourcePortId: connection.sourceHandle.slice(4),
        targetBlockId: connection.target,
        targetPortId: connection.targetHandle.slice(3),
      }));
    } catch (reason) {
      setError(errorMessage(reason));
    }
  };

  return <section className="workflow-studio" aria-label="Workflow builder">
    <header className="workflow-toolbar">
      <div><span><GitBranch size={16} /></span><div><small>Durable workflow graph</small><strong>Workflow builder</strong></div></div>
      <label>Graph<select disabled={dirty || busy !== undefined || graphs.length === 0} value={graph?.graphId ?? ""} onChange={(event) => {
        const selected = graphs.find((candidate) => candidate.graphId === event.target.value);
        setGraph(selected);
        setSelectedBlockId(selected?.blocks[0]?.blockId);
        setRun(undefined);
        setEvents([]);
        if (selected !== undefined) {
          void loadRememberedRun(api, projectId, selected.graphId).then((remembered) => {
            if (remembered !== undefined) {
              setRun(remembered.run);
              setEvents(remembered.events);
            }
          }, (reason: unknown) => setError(errorMessage(reason)));
        }
      }}>{graphs.map((candidate, index) => <option key={candidate.graphId} value={candidate.graphId}>Workflow {index + 1} · v{candidate.version}</option>)}</select></label>
      <div className="workflow-toolbar-actions"><button type="button" disabled={busy !== undefined || activeRun(run)} onClick={() => void createGraph()}><Plus size={14} />New</button><button type="button" disabled={!dirty || busy !== undefined || activeRun(run)} onClick={() => void saveOnly()}><Save size={14} />Save</button><button className="run" type="button" title={runIssue} disabled={graph === undefined || runIssue !== undefined || busy !== undefined || activeRun(run)} onClick={() => void start()}>{busy === "run" ? <LoaderCircle className="spin" size={14} /> : <Play size={14} />}Run</button></div>
    </header>
    <aside className="workflow-palette" aria-label="Workflow block palette"><header><small>Block library</small><strong>Add to graph</strong></header><div>{WORKFLOW_BLOCK_KINDS.map((kind) => {
      const Icon = BLOCK_ICONS[kind];
      return <button type="button" key={kind} disabled={graph === undefined || editingDisabled} onClick={() => {
        if (graph === undefined) return;
        const block = createWorkflowBlock(kind, nextClientId(`workflow-${kind}`), graph.blocks.length);
        changeGraph({ ...graph, blocks: [...graph.blocks, block] });
        setSelectedBlockId(block.blockId);
      }}><span><Icon size={15} /></span><div><strong>{workflowBlockLabel(kind)}</strong><small>{WORKFLOW_BLOCK_PORTS[kind].inputs.length} in · {WORKFLOW_BLOCK_PORTS[kind].outputs.length} out</small></div><Plus size={13} /></button>;
    })}</div><footer><GitBranch size={13} /><span>Connect compatible ports. Cycles and invalid context are blocked before save.</span></footer></aside>
    <main className="workflow-canvas">
      {loading ? <div className="workflow-empty"><LoaderCircle className="spin" size={22} /><strong>Loading workflows</strong></div> : graph === undefined ? <div className="workflow-empty"><GitBranch size={28} /><strong>No workflow yet</strong><p>Create a durable graph with a starter Input block.</p><button type="button" disabled={busy !== undefined} onClick={() => void createGraph()}><Plus size={14} />Create workflow</button></div> : <ReactFlow<WorkflowFlowNode, Edge>
        nodes={nodes}
        edges={flowEdges}
        nodeTypes={{ workflowBlock: WorkflowBlockNode }}
        fitView
        fitViewOptions={{ padding: 0.28, maxZoom: 1.15 }}
        minZoom={0.2}
        maxZoom={1.8}
        nodesDraggable={!editingDisabled}
        nodesConnectable={!editingDisabled}
        elementsSelectable
        deleteKeyCode={["Backspace", "Delete"]}
        onNodeClick={(_event, node) => setSelectedBlockId(node.id)}
        onPaneClick={() => setSelectedBlockId(undefined)}
        onNodeDragStop={(_event, node) => {
          if (graph === undefined || editingDisabled) return;
          const block = graph.blocks.find((candidate) => candidate.blockId === node.id);
          if (block !== undefined) changeGraph(replaceBlock(graph, { ...block, position: node.position }));
        }}
        onNodesDelete={(deleted) => {
          if (graph === undefined || editingDisabled) return;
          changeGraph(removeWorkflowBlocks(graph, deleted.map((node) => node.id)));
          setSelectedBlockId(undefined);
        }}
        onEdgesDelete={(deleted) => {
          if (graph !== undefined && !editingDisabled) changeGraph({ ...graph, edges: graph.edges.filter((edge) => !deleted.some((item) => item.id === edge.edgeId)) });
        }}
        onConnect={connect}
      ><Background variant={BackgroundVariant.Dots} gap={22} size={1.2} /><MiniMap pannable zoomable maskColor="rgb(226 232 240 / 55%)" nodeColor={(node) => blockStatuses.get(node.id) === "succeeded" ? "#34d399" : blockStatuses.get(node.id) === "failed" ? "#f87171" : blockStatuses.get(node.id) === "running" ? "#60a5fa" : "#94a3b8"} /><Controls showInteractive={false} /></ReactFlow>}
      <div className={`workflow-save-state${dirty ? " dirty" : ""}`}><i />{dirty ? "Unsaved changes" : graph === undefined ? "No graph" : `Saved · v${graph.version}`}</div>
      {error === undefined ? null : <div className="workflow-error" role="alert"><AlertTriangle size={14} /><span>{error}</span><button type="button" onClick={() => setError(undefined)} aria-label="Dismiss workflow error">×</button></div>}
    </main>
    <aside className="workflow-inspector" aria-label="Workflow inspector">
      {selectedBlock === undefined ? <section className="workflow-inspector-section inspector-empty"><GitBranch size={20} /><strong>Select a block</strong><p>Configure its durable input and inspect the latest Attempt output.</p></section> : <WorkflowBlockInspector block={selectedBlock} disabled={editingDisabled} run={run} onChange={(block) => graph === undefined ? undefined : changeGraph(replaceBlock(graph, block))} onDelete={() => {
        if (graph === undefined) return;
        changeGraph(removeWorkflowBlocks(graph, [selectedBlock.blockId]));
        setSelectedBlockId(undefined);
      }} />}
      <RunPanel run={run} events={events} blockLabels={blockLabels} busy={busy} onCancel={() => void cancel()} onRetry={() => void retry()} />
      {graph === undefined || runIssue === undefined ? null : <section className="workflow-inspector-section run-warning"><AlertTriangle size={14} /><div><strong>Run preflight</strong><p>{runIssue}</p></div></section>}
      {run?.status === "succeeded" ? <section className="workflow-inspector-section run-success"><Check size={14} /><div><strong>Run complete</strong><p>All block outputs and events are durable.</p></div></section> : null}
    </aside>
  </section>;
}
