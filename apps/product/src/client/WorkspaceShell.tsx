import { useEffect, useMemo, useState, type Dispatch, type FormEvent, type ReactNode } from "react";
import * as Tooltip from "@radix-ui/react-tooltip";
import { ArrowLeft, Download, Image, Link2, MousePointer2, Play, Redo2, RotateCcw, Save, Shapes, Sparkles, Trash2, Type, Undo2, X } from "lucide-react";

import "@xyflow/react/dist/style.css";
import "konsta/react/theme.css";
import "./workspace.css";
import { nextClientId } from "./client-id";
import { downloadDiagramPng, downloadDiagramSvg } from "./diagram-export";
import { InfiniteCanvas } from "./InfiniteCanvas";
import { type PromptScope, type Prototype, type UiNode } from "./model";
import { prototypePreviewHtml } from "./preview-html";
import { currentPrototype, scopeLabel, type WorkspaceAction, type WorkspaceState } from "./workspace-state";

interface WorkspaceShellProps {
  state: WorkspaceState;
  dispatch: Dispatch<WorkspaceAction>;
  onHome(): void;
  onPrompt(prompt: string): void;
  onGenerateVariants(): void;
  onKeep(): void;
  onRevert(): void;
}

function nodeTemplate(kind: UiNode["kind"]): UiNode {
  const image = kind === "image";
  const text = kind === "text";
  return {
    id: nextClientId(kind), kind, label: text ? "New text" : image ? "Asset" : "New shape",
    x: 72, y: 92, width: text ? 240 : image ? 220 : 180, height: text ? 54 : image ? 150 : 110,
    fill: image ? "#e8edf7" : text ? "transparent" : "#e8e3f8", color: "#1f2430",
    text: image ? undefined : text ? "Edit this text" : "Editable shape", borderRadius: 14,
  };
}

function RailButton({ label, active, disabled, onClick, children }: { label: string; active?: boolean; disabled?: boolean; onClick(): void; children: ReactNode }) {
  return <Tooltip.Root><Tooltip.Trigger asChild><button type="button" className={active ? "active" : ""} disabled={disabled} onClick={onClick} aria-label={label}>{children}</button></Tooltip.Trigger><Tooltip.Portal><Tooltip.Content className="rail-tooltip" side="right" sideOffset={10}>{label}<Tooltip.Arrow className="rail-tooltip-arrow" /></Tooltip.Content></Tooltip.Portal></Tooltip.Root>;
}

function PromptBar({ state, dispatch, onPrompt, onGenerateVariants, onClose }: Pick<WorkspaceShellProps, "state" | "dispatch" | "onPrompt" | "onGenerateVariants"> & { onClose(): void }) {
  const [prompt, setPrompt] = useState("");
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (prompt.trim() === "") return;
    onPrompt(prompt.trim());
    setPrompt("");
  };
  return <form className="canvas-prompt" onSubmit={submit}>
    <select value={state.promptScope} onChange={(event) => dispatch({ type: "setPromptScope", scope: event.target.value as PromptScope })} aria-label="Prompt scope">
      <option value="canvas">Canvas</option><option value="prototype">Prototype</option><option value="page">Page</option><option value="selection">Selection</option><option value="generate-here">Here</option>
    </select>
    <textarea autoFocus rows={1} value={prompt} onChange={(event) => setPrompt(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey) event.currentTarget.form?.requestSubmit(); }} placeholder={`Ask Canvas · ${scopeLabel(state)}`} />
    <button type="button" className="variants-button" onClick={onGenerateVariants} disabled={state.selection.prototypeId === undefined}>2 variants</button>
    <button type="submit" className="prompt-submit" disabled={prompt.trim() === "" || state.busyGenerationIds.length > 0}><Sparkles size={17} /></button>
    <button type="button" className="prompt-close" onClick={onClose} aria-label="Close prompt"><X size={16} /></button>
  </form>;
}

function PreviewModal({ prototype, onClose }: { prototype: Prototype; onClose(): void }) {
  const srcDoc = useMemo(() => prototypePreviewHtml(prototype), [prototype]);
  return <div className="preview-backdrop" role="dialog" aria-modal="true" aria-label={`${prototype.title} preview`}><div className="preview-modal"><header><div><span>Interactive preview</span><strong>{prototype.title}</strong></div><button type="button" onClick={onClose}>Close</button></header><iframe title={`${prototype.title} preview`} sandbox="allow-scripts" srcDoc={srcDoc} /></div></div>;
}

export function WorkspaceShell({ state, dispatch, onHome, onPrompt, onGenerateVariants, onKeep, onRevert }: WorkspaceShellProps) {
  const [promptOpen, setPromptOpen] = useState(false);
  const selected = currentPrototype(state);
  const preview = state.prototypes.find((prototype) => prototype.id === state.previewPrototypeId);
  const addNode = (kind: "text" | "shape" | "image") => dispatch({ type: "addNode", node: nodeTemplate(kind) });

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.matches("input,textarea,select,[contenteditable='true']")) return;
      if (event.key === "Escape") { if (preview !== undefined) dispatch({ type: "closePreview" }); else if (promptOpen) setPromptOpen(false); else dispatch({ type: "focusPrototype" }); }
      if (event.key === "Enter" && state.selection.prototypeId !== undefined) dispatch({ type: "focusPrototype", prototypeId: state.selection.prototypeId });
      if (event.key === "Delete" || event.key === "Backspace") dispatch({ type: "deleteSelection" });
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "z") { event.preventDefault(); dispatch({ type: event.shiftKey ? "redo" : "undo" }); }
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "y") { event.preventDefault(); dispatch({ type: "redo" }); }
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "d") { event.preventDefault(); dispatch({ type: "duplicateSelection", idSuffix: nextClientId("copy") }); }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [dispatch, preview, promptOpen, state.selection.prototypeId]);

  return <div className="session-shell antialiased">
    <Tooltip.Provider delayDuration={250}><nav className="session-rail" aria-label="Session tools">
      <RailButton label="Back to sessions" onClick={onHome}><ArrowLeft size={19} /></RailButton>
      <span className="rail-divider" />
      <RailButton label="Select" active={state.tool === "select"} onClick={() => dispatch({ type: "setTool", tool: "select" })}><MousePointer2 size={19} /></RailButton>
      <RailButton label="Prompt" active={promptOpen} onClick={() => setPromptOpen((open) => !open)}><Sparkles size={19} /></RailButton>
      <RailButton label="Add text" onClick={() => addNode("text")}><Type size={19} /></RailButton>
      <RailButton label="Add shape" onClick={() => addNode("shape")}><Shapes size={19} /></RailButton>
      <RailButton label="Add image" onClick={() => addNode("image")}><Image size={19} /></RailButton>
      <RailButton label="Connect selected" disabled={state.selection.nodeIds.length < 2} onClick={() => dispatch({ type: "connectSelection", edgeId: nextClientId("edge") })}><Link2 size={19} /></RailButton>
      <RailButton label="Delete selection" disabled={state.selection.prototypeId === undefined} onClick={() => dispatch({ type: "deleteSelection" })}><Trash2 size={19} /></RailButton>
      <span className="rail-spacer" />
      <RailButton label="Undo" disabled={state.past.length === 0} onClick={() => dispatch({ type: "undo" })}><Undo2 size={18} /></RailButton>
      <RailButton label="Redo" disabled={state.future.length === 0} onClick={() => dispatch({ type: "redo" })}><Redo2 size={18} /></RailButton>
      <RailButton label="Preview" disabled={selected === undefined} onClick={() => selected === undefined ? undefined : dispatch({ type: "openPreview", prototypeId: selected.id })}><Play size={18} /></RailButton>
      {selected?.kind === "diagram" ? <><RailButton label="Export SVG" onClick={() => downloadDiagramSvg(selected)}><Download size={18} /></RailButton><RailButton label="Export PNG" onClick={() => void downloadDiagramPng(selected)}><Image size={18} /></RailButton></> : null}
      {selected?.status === "draft" ? <><RailButton label="Keep draft" onClick={onKeep}><Save size={18} /></RailButton><RailButton label="Discard draft" onClick={onRevert}><RotateCcw size={18} /></RailButton></> : null}
    </nav></Tooltip.Provider>
    <main className="session-canvas">
      <div className="session-meta"><strong>{state.projectName}</strong><span className={state.syncStatus}>{state.syncStatus}</span></div>
      <InfiniteCanvas state={state} dispatch={dispatch} />
      {promptOpen ? <PromptBar state={state} dispatch={dispatch} onPrompt={onPrompt} onGenerateVariants={onGenerateVariants} onClose={() => setPromptOpen(false)} /> : null}
    </main>
    {preview === undefined ? null : <PreviewModal prototype={preview} onClose={() => dispatch({ type: "closePreview" })} />}
  </div>;
}
