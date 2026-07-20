import { lazy, Suspense, useEffect, useMemo, useReducer, type Dispatch, type FormEvent } from "react";
import { CornerDownLeft, History, Plus, Sparkles } from "lucide-react";

import { nextClientId } from "./client-id";
import { createRendererSpikeSnapshot, prototypeSize, type EntryPreset, type WorkspaceSnapshot } from "./model";
import { createHttpProductAdapter, type ProductAdapter } from "./product-adapter";
import { createInitialWorkspaceState, currentPrototype, nextAutomaticPrototypeAnchor, workspaceReducer } from "./workspace-state";

const WorkspaceShell = lazy(() => import("./WorkspaceShell").then((module) => ({ default: module.WorkspaceShell })));

interface AppProps {
  adapter?: ProductAdapter;
  initialSnapshot?: WorkspaceSnapshot;
}

function rendererSpikeSnapshot(): WorkspaceSnapshot | undefined {
  if (typeof window === "undefined") return undefined;
  return new URLSearchParams(window.location.search).has("rendererSpike") ? createRendererSpikeSnapshot() : undefined;
}

function recommendedPreset(intent: string): EntryPreset | undefined {
  const normalized = intent.toLowerCase();
  if (normalized.includes("mobile") || normalized.includes("ios") || normalized.includes("android")) return "mobile";
  if (normalized.includes("web") || normalized.includes("dashboard") || normalized.includes("website")) return "web";
  if (normalized.includes("diagram") || normalized.includes("architecture") || normalized.includes("flow")) return "custom";
  return undefined;
}

export function IntentEntry({
  state,
  dispatch,
  onCreate,
  onOpenSession,
}: {
  state: ReturnType<typeof createInitialWorkspaceState>;
  dispatch: Dispatch<Parameters<typeof workspaceReducer>[1]>;
  onCreate(event: FormEvent<HTMLFormElement>): void;
  onOpenSession(): void;
}) {
  const hasSession = state.prototypes.length > 0;
  return (
    <main className="home-shell antialiased">
      <aside className="session-sidebar">
        <header><span className="brand-symbol">S</span><strong>Canvas</strong></header>
        <button className="new-session" type="button" onClick={() => dispatch({ type: "setIntent", value: "" })}><Plus size={16} />New session</button>
        <div className="session-heading"><History size={14} /><span>History</span></div>
        <div className="session-list">
          {hasSession ? <button className="session-card" type="button" onClick={onOpenSession}><strong>{state.projectName}</strong><span>{state.prototypes.length} prototypes</span></button> : <p>No sessions yet. Start with a prompt.</p>}
        </div>
        <small>Local workspace</small>
      </aside>
      <section className="home-main">
        <div className="home-intro"><span><Sparkles size={14} />Intent to canvas</span><h1>What do you want to make?</h1><p>Create an editable app, web experience, or software diagram.</p></div>
        <form className="home-composer" onSubmit={onCreate}>
          <textarea autoFocus required rows={1} value={state.intent} onChange={(event) => dispatch({ type: "setIntent", value: event.target.value })} onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey) event.currentTarget.form?.requestSubmit(); }} placeholder="Describe a product, experience, or system…" aria-label="Creation prompt" />
          <button type="submit" disabled={state.intent.trim() === ""} aria-label="Create session"><span>Enter</span><CornerDownLeft size={17} /></button>
        </form>
        <div className="prompt-examples">{["Mobile finance app", "Web analytics workspace", "Platform architecture diagram"].map((example) => <button type="button" key={example} onClick={() => dispatch({ type: "setIntent", value: example })}>{example}</button>)}</div>
      </section>
    </main>
  );
}

export function App({ adapter: injectedAdapter, initialSnapshot }: AppProps) {
  const adapter = useMemo(() => injectedAdapter ?? createHttpProductAdapter(), [injectedAdapter]);
  const rendererSnapshot = useMemo(() => rendererSpikeSnapshot(), []);
  const initial = initialSnapshot ?? rendererSnapshot;
  const [state, dispatch] = useReducer(workspaceReducer, initial, createInitialWorkspaceState);

  useEffect(() => {
    if (initialSnapshot !== undefined || rendererSnapshot !== undefined) return;
    void adapter.loadWorkspace().then((snapshot) => {
      if (snapshot.prototypes.length > 0) dispatch({ type: "sessionLoaded", snapshot });
    }, () => undefined);
  }, [adapter, initialSnapshot, rendererSnapshot]);

  useEffect(() => {
    if (state.syncStatus !== "saving") return;
    const timer = setTimeout(() => dispatch({ type: "setSyncStatus", status: "saved" }), 220);
    return () => clearTimeout(timer);
  }, [state.syncStatus]);

  const createWorkspace = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const intent = state.intent.trim();
    if (intent === "") return;
    const preset = recommendedPreset(intent) ?? "web";
    const placeholderId = nextClientId("prototype");
    const anchor = { x: 0, y: 0 };
    const request = {
      intent,
      preset,
      ...(preset !== "custom" ? {} : { customOutput: "software-diagram" as const, diagramType: state.customDiagramType }),
      placeholderId,
      anchor,
    };
    dispatch({ type: "enterWorkspace", placeholderId, anchor });
    void adapter.createWorkspace(request).then(
      (snapshot) => dispatch({ type: "workspaceLoaded", placeholderId, snapshot }),
      (error: unknown) => dispatch({ type: "workspaceFailed", placeholderId, message: error instanceof Error ? error.message : "Generation failed." }),
    );
  };

  const submitPrompt = (prompt: string) => {
    const selected = currentPrototype(state);
    const selectedSize = selected === undefined ? { width: 520, height: 360 } : prototypeSize(selected);
    const placeholderId = nextClientId("prototype");
    const preferredAnchor = selected === undefined
      ? { x: (640 - state.viewport.x) / state.viewport.zoom, y: (300 - state.viewport.y) / state.viewport.zoom }
      : { x: selected.x + selectedSize.width + 96, y: selected.y };
    const anchor = state.promptScope === "generate-here"
      ? preferredAnchor
      : nextAutomaticPrototypeAnchor(state.prototypes, preferredAnchor, selectedSize);
    dispatch({ type: "generationStarted", placeholderId, anchor, label: "Generating structured draft" });
    void adapter.generate({
      prompt,
      scope: state.promptScope,
      placeholderId,
      anchor,
      ...(selected === undefined ? {} : { currentPrototype: selected }),
      selectedNodeIds: state.selection.nodeIds,
    }).then(
      (prototype) => dispatch({
        type: "generationResolved",
        placeholderId,
        prototype,
        prompt: { id: nextClientId("conversation"), role: "user", text: prompt, createdAt: new Date().toISOString() },
        response: { id: nextClientId("conversation"), role: "assistant", text: `Created ${prototype.title} as an editable Draft.`, createdAt: new Date().toISOString() },
      }),
      (error: unknown) => dispatch({ type: "generationFailed", placeholderId, message: error instanceof Error ? error.message : "Generation failed." }),
    );
  };

  const generateVariants = () => {
    const selected = currentPrototype(state);
    if (selected === undefined) return;
    const size = prototypeSize(selected);
    const planned = [...state.prototypes];
    let preferredAnchor = { x: selected.x + size.width + 96, y: selected.y };
    for (let index = 0; index < 2; index += 1) {
      const placeholderId = nextClientId("variant");
      const anchor = nextAutomaticPrototypeAnchor(planned, preferredAnchor, size);
      planned.push({ ...selected, id: placeholderId, x: anchor.x, y: anchor.y });
      preferredAnchor = { x: anchor.x + size.width + 96, y: anchor.y };
      dispatch({ type: "generationStarted", placeholderId, anchor, label: `Generating variant ${index + 1}` });
      void adapter.generate({
        prompt: `Create variant ${index + 1} of ${selected.title}`,
        scope: "prototype",
        placeholderId,
        anchor,
        currentPrototype: selected,
        selectedNodeIds: [],
        createVariant: true,
      }).then(
        (prototype) => dispatch({
          type: "generationResolved",
          placeholderId,
          prototype,
          prompt: { id: nextClientId("conversation"), role: "user", text: `Generate variant ${index + 1}`, createdAt: new Date().toISOString() },
          response: { id: nextClientId("conversation"), role: "assistant", text: `${prototype.title} is ready beside the original.`, createdAt: new Date().toISOString() },
        }),
        (error: unknown) => dispatch({ type: "generationFailed", placeholderId, message: error instanceof Error ? error.message : "Variant generation failed." }),
      );
    }
  };

  const keepSelected = () => {
    const selected = currentPrototype(state);
    if (selected === undefined) return;
    dispatch({ type: "setSyncStatus", status: "saving" });
    void adapter.keep(selected).then(
      (kept) => dispatch({ type: "keepSelected", artifactRevisionId: kept.artifactRevisionId, version: kept.version }),
      () => dispatch({ type: "setSyncStatus", status: "error" }),
    );
  };

  const revertSelected = () => {
    const selected = currentPrototype(state);
    if (selected === undefined) return;
    dispatch({ type: "setSyncStatus", status: "saving" });
    void adapter.discard(selected).then(
      () => dispatch({ type: "revertSelected" }),
      () => dispatch({ type: "setSyncStatus", status: "error" }),
    );
  };

  if (state.stage === "entry") return <IntentEntry state={state} dispatch={dispatch} onCreate={createWorkspace} onOpenSession={() => dispatch({ type: "openSession" })} />;
  return <Suspense fallback={<div className="session-loading">Opening Canvas…</div>}><WorkspaceShell state={state} dispatch={dispatch} onHome={() => dispatch({ type: "returnHome" })} onPrompt={submitPrompt} onGenerateVariants={generateVariants} onKeep={keepSelected} onRevert={revertSelected} /></Suspense>;
}
