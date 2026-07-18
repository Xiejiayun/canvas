import { useEffect, useMemo, useState, type Dispatch, type FormEvent } from "react";
import * as Tooltip from "@radix-ui/react-tooltip";
import { Boxes, Download, History, Images, Layers3, Play, Redo2, RotateCcw, Save, SlidersHorizontal, Sparkles, Undo2, WandSparkles, type LucideIcon } from "lucide-react";

import { nextClientId } from "./client-id";
import { downloadDiagramPng, downloadDiagramSvg } from "./diagram-export";
import { InfiniteCanvas } from "./InfiniteCanvas";
import { countSelectableObjects, type PanelMode, type PromptScope, type Prototype, type UiNode } from "./model";
import { prototypePreviewHtml } from "./preview-html";
import { currentPage, currentPrototype, currentUiNodes, scopeLabel, type WorkspaceAction, type WorkspaceState } from "./workspace-state";

interface WorkspaceShellProps {
  state: WorkspaceState;
  dispatch: Dispatch<WorkspaceAction>;
  onPrompt(prompt: string): void;
  onGenerateVariants(): void;
  onKeep(): void;
  onRevert(): void;
}

const panelItems: Array<{ mode: PanelMode; label: string; icon: LucideIcon }> = [
  { mode: "prompt", label: "Prompt", icon: Sparkles },
  { mode: "tools", label: "Tools", icon: WandSparkles },
  { mode: "prototypes", label: "Prototypes", icon: Boxes },
  { mode: "assets", label: "Assets", icon: Images },
  { mode: "layers", label: "Layers", icon: Layers3 },
  { mode: "properties", label: "Properties", icon: SlidersHorizontal },
  { mode: "history", label: "History", icon: History },
];

function nodeTemplate(kind: UiNode["kind"]): UiNode {
  return {
    id: nextClientId(kind),
    kind,
    label: kind === "text" ? "New text" : kind === "image" ? "Asset" : "New shape",
    x: 72,
    y: 92,
    width: kind === "text" ? 240 : kind === "image" ? 220 : 180,
    height: kind === "text" ? 54 : kind === "image" ? 150 : 110,
    fill: kind === "image" ? "#dde8e1" : kind === "text" ? "transparent" : "#e7e0f5",
    color: "#1f2933",
    text: kind === "image" ? undefined : kind === "text" ? "Double-click or use Properties" : "Editable shape",
    borderRadius: 14,
  };
}

function PromptComposer({ state, compact, onPrompt, onGenerateVariants, dispatch }: WorkspaceShellProps & { compact?: boolean }) {
  const [prompt, setPrompt] = useState("");
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const value = prompt.trim();
    if (value === "") return;
    onPrompt(value);
    setPrompt("");
  };
  return (
    <form className={`prompt-composer${compact === true ? " compact" : ""}`} onSubmit={submit}>
      <div className="scope-row">
        <span className="scope-chip">{scopeLabel(state)}</span>
        <select value={state.promptScope} onChange={(event) => dispatch({ type: "setPromptScope", scope: event.target.value as PromptScope })} aria-label="Prompt scope">
          <option value="canvas">Entire canvas</option>
          <option value="prototype">Current prototype</option>
          <option value="page">Current page</option>
          <option value="selection">Selection</option>
          <option value="generate-here">Generate here</option>
        </select>
      </div>
      <textarea rows={compact === true ? 2 : 4} value={prompt} onChange={(event) => setPrompt(event.target.value)} placeholder="Describe a new prototype or modify the current selection…" />
      <div className="prompt-actions">
        <button className="primary-button" type="submit" disabled={state.busyGenerationIds.length > 0}>Generate</button>
        <button type="button" className="quiet-button" onClick={onGenerateVariants} disabled={state.selection.prototypeId === undefined || state.busyGenerationIds.length > 0}>2 variants</button>
      </div>
    </form>
  );
}

function PromptPanel(props: WorkspaceShellProps) {
  return (
    <div className="panel-content prompt-panel">
      <div className="panel-heading"><span>Conversation</span><strong>{props.state.conversations.length}</strong></div>
      <div className="conversation-list">
        {props.state.conversations.length === 0 ? <p className="panel-empty">Your requests and generated results appear here.</p> : props.state.conversations.map((entry) => (
          <article className={`conversation ${entry.role}`} key={entry.id}><span>{entry.role}</span><p>{entry.text}</p></article>
        ))}
      </div>
      <PromptComposer {...props} />
    </div>
  );
}

function ToolsPanel({ state, dispatch }: Pick<WorkspaceShellProps, "state" | "dispatch">) {
  const selectedCount = state.selection.nodeIds.length;
  return (
    <div className="panel-content">
      <div className="panel-heading"><span>Canvas tools</span><strong>{selectedCount} selected</strong></div>
      <div className="tool-grid">
        <button type="button" onClick={() => dispatch({ type: "setTool", tool: "select" })}>↖ Select</button>
        <button type="button" onClick={() => dispatch({ type: "addNode", node: nodeTemplate("text") })}>T Text</button>
        <button type="button" onClick={() => dispatch({ type: "addNode", node: nodeTemplate("shape") })}>□ Shape</button>
        <button type="button" onClick={() => dispatch({ type: "connectSelection", edgeId: nextClientId("edge") })} disabled={selectedCount < 2}>↗ Connect</button>
        <button type="button" onClick={() => dispatch({ type: "addNode", node: nodeTemplate("image") })}>▧ Asset</button>
        <button type="button" onClick={() => dispatch({ type: "duplicateSelection", idSuffix: nextClientId("copy") })}>⧉ Duplicate</button>
      </div>
      <div className="tool-section"><span>Arrange</span><div className="button-row">
        <button type="button" onClick={() => dispatch({ type: "alignSelection" })} disabled={selectedCount < 2}>Align left</button>
        <button type="button" onClick={() => dispatch({ type: "distributeSelection" })} disabled={selectedCount < 3}>Distribute</button>
      </div></div>
      <div className="tool-section"><span>Structure</span><div className="button-row">
        <button type="button" onClick={() => dispatch({ type: "groupSelection", groupId: nextClientId("group") })} disabled={selectedCount < 2}>Group</button>
        <button type="button" onClick={() => dispatch({ type: "ungroupSelection" })} disabled={selectedCount === 0}>Ungroup</button>
        <button type="button" onClick={() => dispatch({ type: "togglePrototypeLock" })} disabled={state.selection.prototypeId === undefined}>Lock</button>
      </div></div>
      <button className="danger-button" type="button" onClick={() => dispatch({ type: "deleteSelection" })} disabled={state.selection.prototypeId === undefined}>Delete selection</button>
    </div>
  );
}

function PrototypePanel({ state, dispatch }: Pick<WorkspaceShellProps, "state" | "dispatch">) {
  return (
    <div className="panel-content">
      <div className="panel-heading"><span>Prototypes</span><strong>{state.prototypes.length}</strong></div>
      <div className="navigator-list">
        {state.prototypes.map((prototype) => (
          <article className={`navigator-item${state.selection.prototypeId === prototype.id ? " selected" : ""}`} key={prototype.id}>
            <button type="button" onClick={() => dispatch({ type: "selectPrototype", prototypeId: prototype.id })} onDoubleClick={() => dispatch({ type: "focusPrototype", prototypeId: prototype.id })}>
              <span className={`prototype-icon ${prototype.kind}`}>{prototype.kind === "diagram" ? "◇" : prototype.kind === "mobile" ? "▯" : "▭"}</span>
              <span><strong>{prototype.title}</strong><small>{prototype.kind} · {prototype.status}</small></span>
            </button>
            {prototype.kind === "mobile" || prototype.kind === "web" ? <div className="page-tree">{prototype.pages.map((page) => (
              <button type="button" key={page.id} onClick={() => { dispatch({ type: "selectPrototype", prototypeId: prototype.id }); dispatch({ type: "setActivePage", prototypeId: prototype.id, pageId: page.id }); }}>{page.name}</button>
            ))}</div> : null}
          </article>
        ))}
      </div>
    </div>
  );
}

function AssetsPanel({ dispatch }: Pick<WorkspaceShellProps, "dispatch">) {
  return <div className="panel-content"><div className="panel-heading"><span>Assets</span><strong>Local</strong></div><div className="asset-grid">
    {["#dde8e1", "#e9e1f5", "#f1e5da", "#dfe8f6"].map((color, index) => <button type="button" key={color} style={{ background: color }} onClick={() => dispatch({ type: "addNode", node: { ...nodeTemplate("image"), id: nextClientId("asset"), fill: color, label: `Asset ${index + 1}` } })}>Asset {index + 1}</button>)}
  </div><p className="panel-note">The client adapter keeps assets typed; backend upload/search lands later without changing this panel.</p></div>;
}

function LayersPanel({ state, dispatch }: Pick<WorkspaceShellProps, "state" | "dispatch">) {
  const prototype = currentPrototype(state);
  const uiNodes = currentUiNodes(state);
  const diagramNodes = prototype?.kind === "diagram" ? prototype.nodes : [];
  const nodes = uiNodes.length > 0 ? uiNodes : diagramNodes;
  return <div className="panel-content"><div className="panel-heading"><span>Layers</span><strong>{nodes.length}</strong></div><div className="layer-list">
    {nodes.map((node) => <button type="button" className={state.selection.nodeIds.includes(node.id) ? "selected" : ""} key={node.id} onClick={() => dispatch({ type: "selectNode", prototypeId: prototype?.id ?? "", ...(currentPage(state)?.id === undefined ? {} : { pageId: currentPage(state)?.id }), nodeId: node.id, additive: false })}><span>{"kind" in node ? node.kind : node.shape}</span><strong>{"text" in node ? node.text ?? node.label : node.label}</strong></button>)}
  </div></div>;
}

function PropertiesPanel({ state, dispatch }: Pick<WorkspaceShellProps, "state" | "dispatch">) {
  const prototype = currentPrototype(state);
  const uiNode = currentUiNodes(state).find((node) => state.selection.nodeIds.includes(node.id));
  const diagramNode = prototype?.kind === "diagram" ? prototype.nodes.find((node) => state.selection.nodeIds.includes(node.id)) : undefined;
  if (prototype === undefined) return <div className="panel-content"><p className="panel-empty">Select a Prototype or object to edit its properties.</p></div>;
  return <div className="panel-content properties-panel"><div className="panel-heading"><span>Properties</span><strong>{prototype.kind}</strong></div>
    <label><span>Prototype name</span><input value={prototype.title} onChange={(event) => dispatch({ type: "renamePrototype", value: event.target.value })} /></label>
    {uiNode === undefined ? null : <>
      <label><span>Text</span><textarea rows={3} value={uiNode.text ?? ""} onChange={(event) => dispatch({ type: "updateSelectedNode", fields: { text: event.target.value } })} /></label>
      <div className="field-pair"><label><span>X</span><input type="number" value={uiNode.x} onChange={(event) => dispatch({ type: "updateSelectedNode", fields: { x: Number(event.target.value) } })} /></label><label><span>Y</span><input type="number" value={uiNode.y} onChange={(event) => dispatch({ type: "updateSelectedNode", fields: { y: Number(event.target.value) } })} /></label></div>
      <label><span>Fill</span><input type="color" value={uiNode.fill === "transparent" ? "#ffffff" : uiNode.fill} onChange={(event) => dispatch({ type: "updateSelectedNode", fields: { fill: event.target.value } })} /></label>
    </>}
    {diagramNode === undefined ? null : <><label><span>Node label</span><textarea rows={3} value={diagramNode.label} onChange={(event) => dispatch({ type: "updateDiagramNode", nodeId: diagramNode.id, label: event.target.value })} /></label><label><span>Fill</span><input type="color" value={diagramNode.fill} onChange={(event) => dispatch({ type: "updateDiagramNode", nodeId: diagramNode.id, fill: event.target.value })} /></label></>}
    {uiNode === undefined && diagramNode === undefined ? <p className="panel-note">Double-click the Prototype to edit Pages and Nodes. Escape returns to Prototype-level selection.</p> : null}
  </div>;
}

function HistoryPanel({ state }: Pick<WorkspaceShellProps, "state">) {
  return <div className="panel-content"><div className="panel-heading"><span>History</span><strong>{state.history.length}</strong></div><ol className="history-list">{state.history.length === 0 ? <li className="panel-empty">Edits and generated versions appear here.</li> : state.history.map((item) => <li key={item.id}><span>{item.label}</span><time>{new Date(item.createdAt).toLocaleTimeString()}</time></li>)}</ol></div>;
}

function Panel({ state, dispatch, onPrompt, onGenerateVariants, onKeep, onRevert }: WorkspaceShellProps) {
  const promptEmpty = state.activePanel === "prompt" && state.conversations.length === 0;
  let content;
  if (state.activePanel === "prompt") content = <PromptPanel state={state} dispatch={dispatch} onPrompt={onPrompt} onGenerateVariants={onGenerateVariants} onKeep={onKeep} onRevert={onRevert} />;
  else if (state.activePanel === "tools") content = <ToolsPanel state={state} dispatch={dispatch} />;
  else if (state.activePanel === "prototypes") content = <PrototypePanel state={state} dispatch={dispatch} />;
  else if (state.activePanel === "assets") content = <AssetsPanel dispatch={dispatch} />;
  else if (state.activePanel === "layers") content = <LayersPanel state={state} dispatch={dispatch} />;
  else if (state.activePanel === "properties") content = <PropertiesPanel state={state} dispatch={dispatch} />;
  else content = <HistoryPanel state={state} />;
  return <aside className={`context-drawer${promptEmpty ? " prompt-empty" : ""}`}><div className="drawer-title"><span>{state.activePanel}</span><small>{scopeLabel(state)}</small></div>{content}{state.activePanel === "prompt" ? null : <PromptComposer compact state={state} dispatch={dispatch} onPrompt={onPrompt} onGenerateVariants={onGenerateVariants} onKeep={onKeep} onRevert={onRevert} />}</aside>;
}

function PreviewModal({ prototype, onClose }: { prototype: Prototype; onClose(): void }) {
  const srcDoc = useMemo(() => prototypePreviewHtml(prototype), [prototype]);
  return <div className="preview-backdrop" role="dialog" aria-modal="true" aria-label={`${prototype.title} preview`}><div className="preview-modal"><header><div><span>Interactive preview</span><strong>{prototype.title}</strong></div><button type="button" onClick={onClose}>Close</button></header><iframe title={`${prototype.title} preview`} sandbox="allow-scripts" srcDoc={srcDoc} /></div></div>;
}

export function WorkspaceShell({ state, dispatch, onPrompt, onGenerateVariants, onKeep, onRevert }: WorkspaceShellProps) {
  const selected = currentPrototype(state);
  const preview = state.prototypes.find((prototype) => prototype.id === state.previewPrototypeId);
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.matches("input,textarea,select,[contenteditable='true']")) return;
      if (event.key === "Escape") { if (state.previewPrototypeId !== undefined) dispatch({ type: "closePreview" }); else dispatch({ type: "focusPrototype" }); }
      if (event.key === "Enter" && state.selection.prototypeId !== undefined) dispatch({ type: "focusPrototype", prototypeId: state.selection.prototypeId });
      if (event.key === "Delete" || event.key === "Backspace") dispatch({ type: "deleteSelection" });
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "z") { event.preventDefault(); dispatch({ type: event.shiftKey ? "redo" : "undo" }); }
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "y") { event.preventDefault(); dispatch({ type: "redo" }); }
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "d") { event.preventDefault(); dispatch({ type: "duplicateSelection", idSuffix: nextClientId("copy") }); }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [dispatch, state.previewPrototypeId, state.selection.prototypeId]);

  return (
    <div className="workspace-shell antialiased">
      <header className="workspace-header">
        <div className="workspace-brand"><span className="brand-symbol">S</span><input aria-label="Project name" value={state.projectName} onChange={(event) => dispatch({ type: "setProjectName", value: event.target.value })} /></div>
        <div className="header-actions">
          <button className="icon-button" type="button" onClick={() => dispatch({ type: "undo" })} disabled={state.past.length === 0} title="Undo" aria-label="Undo"><Undo2 size={16} /></button>
          <button className="icon-button" type="button" onClick={() => dispatch({ type: "redo" })} disabled={state.future.length === 0} title="Redo" aria-label="Redo"><Redo2 size={16} /></button>
          <button type="button" onClick={() => selected === undefined ? undefined : dispatch({ type: "openPreview", prototypeId: selected.id })} disabled={selected === undefined || selected.status === "generating"}><Play size={15} />Preview</button>
          {selected?.kind === "diagram" ? <><button type="button" onClick={() => downloadDiagramSvg(selected)}><Download size={15} />SVG</button><button type="button" onClick={() => void downloadDiagramPng(selected)}><Download size={15} />PNG</button></> : <button type="button" disabled><Download size={15} />Export</button>}
          {selected?.status === "draft" ? <><button className="keep-button" type="button" onClick={onKeep}><Save size={15} />Keep</button><button type="button" onClick={onRevert}><RotateCcw size={15} />Revert</button></> : null}
          <span className={`sync-status ${state.syncStatus}`}><i />{state.syncStatus}</span>
        </div>
      </header>
      <div className="workspace-body">
        <Tooltip.Provider delayDuration={250}><nav className="tool-rail" aria-label="Workspace modes">{panelItems.map((item) => {
          const Icon = item.icon;
          return <Tooltip.Root key={item.mode}><Tooltip.Trigger asChild><button type="button" className={state.activePanel === item.mode ? "active" : ""} onClick={() => dispatch({ type: "setPanel", panel: item.mode })} aria-label={item.label}><Icon size={18} strokeWidth={1.8} /><small>{item.label}</small></button></Tooltip.Trigger><Tooltip.Portal><Tooltip.Content className="rail-tooltip" side="right" sideOffset={10}>{item.label}<Tooltip.Arrow className="rail-tooltip-arrow" /></Tooltip.Content></Tooltip.Portal></Tooltip.Root>;
        })}</nav></Tooltip.Provider>
        <Panel state={state} dispatch={dispatch} onPrompt={onPrompt} onGenerateVariants={onGenerateVariants} onKeep={onKeep} onRevert={onRevert} />
        <main className="canvas-region"><InfiniteCanvas state={state} dispatch={dispatch} /><div className="renderer-stats" title="Renderer fixture evidence">{state.prototypes.length} prototypes · {countSelectableObjects(state.prototypes)} objects</div></main>
      </div>
      {preview === undefined ? null : <PreviewModal prototype={preview} onClose={() => dispatch({ type: "closePreview" })} />}
    </div>
  );
}
