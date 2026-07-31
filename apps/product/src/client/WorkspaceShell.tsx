import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type FormEvent, type ReactNode, type RefObject } from "react";
import * as Tooltip from "@radix-ui/react-tooltip";
import { ArrowLeft, ArrowUpRight, Check, ChevronDown, Circle, Command, Cpu, Download, Image, Layers3, Link2, LoaderCircle, MessageSquareText, MousePointer2, Play, Radio, Redo2, RotateCcw, Save, Shapes, Sparkles, Trash2, Type, Undo2, X } from "lucide-react";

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

function primaryModifierLabel(): string {
  if (typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform)) return "⌘";
  return "Ctrl";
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

function RailButton({ label, shortcut, active, disabled, onClick, children }: { label: string; shortcut?: string; active?: boolean; disabled?: boolean; onClick(): void; children: ReactNode }) {
  return <Tooltip.Root><Tooltip.Trigger asChild><button type="button" className={active ? "active" : ""} disabled={disabled} onClick={onClick} aria-label={label}>{children}</button></Tooltip.Trigger><Tooltip.Portal><Tooltip.Content className="rail-tooltip" side="right" sideOffset={12}><span>{label}</span>{shortcut === undefined ? null : <kbd>{shortcut}</kbd>}<Tooltip.Arrow className="rail-tooltip-arrow" /></Tooltip.Content></Tooltip.Portal></Tooltip.Root>;
}

function CanvasChatbox({ state, dispatch, onPrompt, onGenerateVariants, inputRef }: Pick<WorkspaceShellProps, "state" | "dispatch" | "onPrompt" | "onGenerateVariants"> & { inputRef: RefObject<HTMLTextAreaElement | null> }) {
  const [prompt, setPrompt] = useState("");
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (prompt.trim() === "") return;
    onPrompt(prompt.trim());
    setPrompt("");
  };
  return <form className="canvas-chatbox" onSubmit={submit}>
    <div className="chatbox-input">
      <textarea ref={inputRef} rows={3} value={prompt} onChange={(event) => setPrompt(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey) event.currentTarget.form?.requestSubmit(); }} placeholder="Ask Canvas to create or change something…" aria-label={`Ask Canvas · ${scopeLabel(state)}`} />
      <button type="submit" className="prompt-submit" disabled={prompt.trim() === "" || state.busyGenerationIds.length > 0} aria-label="Send prompt"><ArrowUpRight size={16} /></button>
    </div>
    <footer>
      <label className="prompt-scope"><select value={state.promptScope} onChange={(event) => dispatch({ type: "setPromptScope", scope: event.target.value as PromptScope })} aria-label="Prompt scope">
        <option value="canvas">Canvas</option><option value="prototype">Prototype</option><option value="page">Page</option><option value="selection">Selection</option><option value="generate-here">Here</option>
      </select><ChevronDown size={13} /></label>
      <button type="button" className="variants-button" onClick={onGenerateVariants} disabled={state.selection.prototypeId === undefined}><Layers3 size={14} />2 variants</button>
      <small>Enter to send · Shift Enter for a new line</small>
    </footer>
  </form>;
}

function CodexProgress({ prototype }: { prototype: Prototype }) {
  const steps = prototype.generationSteps ?? [];
  const completed = steps.filter((step) => step.status === "complete").length;
  const failed = prototype.status === "failed";
  return <section className={`codex-progress${failed ? " failed" : ""}`} aria-live="polite">
    <header><span className="codex-progress-mark">{failed ? <X size={14} /> : <LoaderCircle size={14} />}</span><div><strong>{failed ? "Generation stopped" : "Working"}</strong><small>{completed} of {steps.length} steps</small></div></header>
    <ol>{steps.map((step) => <li key={step.id} className={step.status}>
      <span aria-hidden="true">{step.status === "complete" ? <Check size={13} /> : step.status === "active" ? <LoaderCircle size={13} /> : step.status === "failed" ? <X size={13} /> : <Circle size={10} />}</span>
      <span>{step.label}</span>
    </li>)}</ol>
    <p>{prototype.generationLabel}</p>
  </section>;
}

export function CanvasAssistant({ state, dispatch, onPrompt, onGenerateVariants, inputRef }: Pick<WorkspaceShellProps, "state" | "dispatch" | "onPrompt" | "onGenerateVariants"> & { inputRef: RefObject<HTMLTextAreaElement | null> }) {
  const activeId = state.busyGenerationIds.at(-1);
  const activeGeneration = state.prototypes.find((prototype) => prototype.id === activeId);
  const messages = state.conversations.slice(-8);
  return <aside className="canvas-assistant" aria-label="Canvas chat">
    <header className="assistant-header"><span><MessageSquareText size={16} /></span><div><strong>Canvas Chat</strong><small>Structured creation with Canvas Agent</small></div><i title="Canvas runtime available" /></header>
    <div className="assistant-thread">
      {messages.length === 0 && activeGeneration === undefined ? <div className="assistant-empty"><Sparkles size={18} /><strong>Build with Canvas</strong><p>Describe the result you want. Canvas will clarify the intent, generate validated data, and render it as editable objects.</p></div> : messages.map((message) => <article key={message.id} className={`assistant-message ${message.role}`}><small>{message.role === "user" ? "You" : "Canvas"}</small><p>{message.text}</p></article>)}
      {activeGeneration === undefined ? null : <CodexProgress prototype={activeGeneration} />}
    </div>
    <CanvasChatbox state={state} dispatch={dispatch} onPrompt={onPrompt} onGenerateVariants={onGenerateVariants} inputRef={inputRef} />
  </aside>;
}

function PreviewModal({ prototype, onClose }: { prototype: Prototype; onClose(): void }) {
  const srcDoc = useMemo(() => prototypePreviewHtml(prototype), [prototype]);
  return <div className="preview-backdrop" role="dialog" aria-modal="true" aria-label={`${prototype.title} preview`}><div className="preview-modal"><header><div className="preview-window-controls" aria-hidden="true"><i /><i /><i /></div><div className="preview-title"><span>Interactive preview</span><strong>{prototype.title}</strong></div><button type="button" onClick={onClose} aria-label="Close preview"><X size={16} /></button></header><iframe title={`${prototype.title} preview`} sandbox="allow-scripts" srcDoc={srcDoc} /></div></div>;
}

export function WorkspaceShell({ state, dispatch, onHome, onPrompt, onGenerateVariants, onKeep, onRevert }: WorkspaceShellProps) {
  const promptRef = useRef<HTMLTextAreaElement>(null);
  const modifierLabel = primaryModifierLabel();
  const selected = currentPrototype(state);
  const draftActionPending = state.saveInFlight !== undefined || state.pendingSavePrototypeIds.length > 0;
  const preview = state.prototypes.find((prototype) => prototype.id === state.previewPrototypeId);
  const addNode = (kind: "text" | "shape" | "image") => dispatch({ type: "addNode", node: nodeTemplate(kind) });
  const focusPrompt = useCallback(() => promptRef.current?.focus(), []);

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.matches("input,textarea,select,[contenteditable='true']")) return;
      if (event.key === "Escape") { if (preview !== undefined) dispatch({ type: "closePreview" }); else dispatch({ type: "focusPrototype" }); }
      if (event.key === "Enter" && state.selection.prototypeId !== undefined) dispatch({ type: "focusPrototype", prototypeId: state.selection.prototypeId });
      if (event.key === "Delete" || event.key === "Backspace") dispatch({ type: "deleteSelection" });
      if (!event.metaKey && !event.ctrlKey && !event.altKey && event.key.toLowerCase() === "v") dispatch({ type: "setTool", tool: "select" });
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") { event.preventDefault(); focusPrompt(); }
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "z") { event.preventDefault(); dispatch({ type: event.shiftKey ? "redo" : "undo" }); }
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "y") { event.preventDefault(); dispatch({ type: "redo" }); }
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "d") { event.preventDefault(); dispatch({ type: "duplicateSelection", idSuffix: nextClientId("copy") }); }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [dispatch, focusPrompt, preview, state.selection.prototypeId]);

  return <div className="session-shell canvas-skill-shell antialiased">
    <Tooltip.Provider delayDuration={250}><nav className="session-rail" aria-label="Session tools">
      <span className="rail-brand"><Sparkles size={17} /></span>
      <RailButton label="Back to sessions" onClick={onHome}><ArrowLeft size={18} /></RailButton>
      <span className="rail-divider" />
      <span className="rail-section-label">Create</span>
      <RailButton label="Select" shortcut="V" active={state.tool === "select"} onClick={() => dispatch({ type: "setTool", tool: "select" })}><MousePointer2 size={19} /></RailButton>
      <RailButton label="Ask Canvas" shortcut={`${modifierLabel} K`} active onClick={focusPrompt}><Sparkles size={19} /></RailButton>
      <RailButton label="Add text" onClick={() => addNode("text")}><Type size={19} /></RailButton>
      <RailButton label="Add shape" onClick={() => addNode("shape")}><Shapes size={19} /></RailButton>
      <RailButton label="Add image" onClick={() => addNode("image")}><Image size={19} /></RailButton>
      <RailButton label="Connect selected" disabled={state.selection.nodeIds.length < 2} onClick={() => dispatch({ type: "connectSelection", edgeId: nextClientId("edge") })}><Link2 size={19} /></RailButton>
      <RailButton label="Delete selection" disabled={state.selection.prototypeId === undefined} onClick={() => dispatch({ type: "deleteSelection" })}><Trash2 size={19} /></RailButton>
      <span className="rail-spacer" />
      <RailButton label="Undo" shortcut={`${modifierLabel} Z`} disabled={state.past.length === 0} onClick={() => dispatch({ type: "undo" })}><Undo2 size={18} /></RailButton>
      <RailButton label="Redo" shortcut={`Shift ${modifierLabel} Z`} disabled={state.future.length === 0} onClick={() => dispatch({ type: "redo" })}><Redo2 size={18} /></RailButton>
      <RailButton label="Preview" disabled={selected === undefined} onClick={() => selected === undefined ? undefined : dispatch({ type: "openPreview", prototypeId: selected.id })}><Play size={18} /></RailButton>
      {selected?.kind === "diagram" ? <><RailButton label="Export SVG" onClick={() => downloadDiagramSvg(selected)}><Download size={18} /></RailButton><RailButton label="Export PNG" onClick={() => void downloadDiagramPng(selected)}><Image size={18} /></RailButton></> : null}
      {selected?.status === "draft" ? <><RailButton label="Keep draft" disabled={draftActionPending} onClick={onKeep}><Save size={18} /></RailButton><RailButton label="Discard draft" disabled={draftActionPending} onClick={onRevert}><RotateCcw size={18} /></RailButton></> : null}
    </nav></Tooltip.Provider>
    <main className="session-canvas">
      <section className="canvas-workspace">
        <header className="workspace-topbar">
          <div className="session-meta"><span className="workspace-symbol"><Command size={15} /></span><div><small>Canvas / editable workspace</small><strong>{state.projectName}</strong></div><span className={`sync-badge ${state.syncStatus}`} aria-live="polite"><i />{state.syncStatus}</span></div>
          <div className="workspace-telemetry"><span><Cpu size={13} />Canvas runtime</span><span><Layers3 size={13} />{state.prototypes.length} surfaces</span><button type="button" onClick={focusPrompt}><Sparkles size={14} />Ask Canvas<kbd>{modifierLabel} K</kbd></button></div>
        </header>
        <InfiniteCanvas state={state} dispatch={dispatch} />
        <aside className={`selection-hud${selected === undefined ? " empty" : ""}`} aria-live="polite"><span className="selection-signal"><Radio size={14} /></span><div><small>{selected === undefined ? "No active surface" : "Active surface"}</small><strong>{selected?.title ?? "Select an object to inspect"}</strong></div>{selected === undefined ? null : <kbd>↵ Focus</kbd>}</aside>
      </section>
      <CanvasAssistant state={state} dispatch={dispatch} onPrompt={onPrompt} onGenerateVariants={onGenerateVariants} inputRef={promptRef} />
    </main>
    {preview === undefined ? null : <PreviewModal prototype={preview} onClose={() => dispatch({ type: "closePreview" })} />}
  </div>;
}
