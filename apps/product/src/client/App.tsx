import { useEffect, useMemo, useReducer, type Dispatch, type FormEvent } from "react";
import { ArrowUpRight, MonitorUp, Shapes, Smartphone, type LucideIcon } from "lucide-react";

import { nextClientId } from "./client-id";
import { createRendererSpikeSnapshot, prototypeSize, type EntryPreset, type PanelMode, type Viewport, type WorkspaceSnapshot } from "./model";
import { createHttpProductAdapter, type ProductAdapter } from "./product-adapter";
import { WorkspaceShell } from "./WorkspaceShell";
import { createInitialWorkspaceState, currentPrototype, workspaceReducer } from "./workspace-state";

interface AppProps {
  adapter?: ProductAdapter;
  initialSnapshot?: WorkspaceSnapshot;
}

const entryPresets: Array<{ preset: EntryPreset; title: string; description: string; icon: LucideIcon }> = [
  { preset: "mobile", title: "Mobile App", description: "Interactive multi-page app", icon: Smartphone },
  { preset: "web", title: "Web App", description: "Responsive product workspace", icon: MonitorUp },
  { preset: "custom", title: "Custom", description: "Diagram, blank, or custom size", icon: Shapes },
];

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
}: {
  state: ReturnType<typeof createInitialWorkspaceState>;
  dispatch: Dispatch<Parameters<typeof workspaceReducer>[1]>;
  onCreate(event: FormEvent<HTMLFormElement>): void;
}) {
  const recommendation = recommendedPreset(state.intent);
  return (
    <main className="entry-shell antialiased">
      <header className="entry-brand"><span className="brand-symbol">S</span><span>Societas Canvas</span></header>
      <form className="intent-card" onSubmit={onCreate}>
        <div className="entry-kicker">Intent → editable prototypes</div>
        <h1>What do you want to create?</h1>
        <p>Describe the product, experience, or system. You can keep adding prototypes and diagrams on one infinite Canvas.</p>
        <label className="intent-field">
          <span className="sr-only">Creation intent</span>
          <textarea autoFocus required rows={4} value={state.intent} onChange={(event) => dispatch({ type: "setIntent", value: event.target.value })} placeholder="Design a calm travel app with discovery, trip details, and a checkout flow…" />
        </label>
        <div className="preset-grid" role="radiogroup" aria-label="Output preset">
          {entryPresets.map(({ preset, title, description, icon: Icon }) => (
            <button type="button" role="radio" aria-checked={state.preset === preset} key={preset} className={state.preset === preset ? "selected" : ""} onClick={() => dispatch({ type: "setPreset", preset })}>
              <div className="preset-card-head"><span className="preset-icon"><Icon size={18} strokeWidth={1.8} /></span>{recommendation === preset && state.preset !== preset ? <small>Recommended</small> : null}</div><strong>{title}</strong><p>{description}</p>
            </button>
          ))}
        </div>
        {state.preset === "custom" ? <div className="custom-options">
          <label><span>Output type</span><select value={state.customOutput} onChange={(event) => dispatch({ type: "setCustomOutput", output: event.target.value as NonNullable<typeof state.customOutput> })}><option value="software-diagram">Software Diagram</option><option value="blank-canvas">Blank Canvas</option><option value="custom-size">Custom format / size</option></select></label>
          {state.customOutput === "software-diagram" ? <label><span>Diagram type</span><select value={state.customDiagramType} onChange={(event) => dispatch({ type: "setCustomDiagramType", diagramType: event.target.value as typeof state.customDiagramType })}><option value="architecture">Architecture</option><option value="flowchart">Flowchart</option><option value="sequence">Sequence</option></select></label> : null}
          {state.customOutput !== "custom-size" ? null : <div className="field-pair"><label><span>Width</span><input type="number" min={320} value={state.customWidth} onChange={(event) => dispatch({ type: "setCustomSize", width: Number(event.target.value) })} /></label><label><span>Height</span><input type="number" min={240} value={state.customHeight} onChange={(event) => dispatch({ type: "setCustomSize", height: Number(event.target.value) })} /></label></div>}
        </div> : null}
        <div className="entry-actions"><button className="create-button" type="submit" disabled={state.preset === undefined}>Create workspace <ArrowUpRight size={17} /></button><span>{state.preset === undefined ? "Choose an output preset" : "A structured Draft appears immediately"}</span></div>
        <div className="example-prompts"><span>Try</span>{[
          "A mobile wellness companion",
          "A web analytics workspace",
          "A platform architecture diagram",
        ].map((example) => <button type="button" key={example} onClick={() => dispatch({ type: "setIntent", value: example })}>{example}</button>)}</div>
      </form>
      <footer>Structured UI artifacts · native diagrams · multiple prototypes</footer>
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
      if (snapshot.prototypes.length > 0) dispatch({ type: "workspaceLoaded", placeholderId: "recovery", snapshot });
    }, () => undefined);
  }, [adapter, initialSnapshot, rendererSnapshot]);

  useEffect(() => {
    if (state.stage !== "workspace" || typeof window === "undefined") return;
    const saved = window.localStorage.getItem("societas:a24:preferences");
    if (saved !== null) {
      try {
        const parsed = JSON.parse(saved) as { viewport?: Viewport; activePanel?: PanelMode };
        if (parsed.viewport !== undefined) dispatch({ type: "setViewport", viewport: parsed.viewport });
        if (parsed.activePanel !== undefined) dispatch({ type: "setPanel", panel: parsed.activePanel });
      } catch { window.localStorage.removeItem("societas:a24:preferences"); }
    }
  }, [state.stage]);

  useEffect(() => {
    if (state.stage !== "workspace" || typeof window === "undefined") return;
    window.localStorage.setItem("societas:a24:preferences", JSON.stringify({ viewport: state.viewport, activePanel: state.activePanel }));
  }, [state.activePanel, state.stage, state.viewport]);

  useEffect(() => {
    if (state.syncStatus !== "saving") return;
    const timer = setTimeout(() => dispatch({ type: "setSyncStatus", status: "saved" }), 220);
    return () => clearTimeout(timer);
  }, [state.syncStatus]);

  const createWorkspace = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (state.preset === undefined) return;
    const placeholderId = nextClientId("prototype");
    const anchor = { x: 0, y: 0 };
    const request = {
      intent: state.intent,
      preset: state.preset,
      ...(state.preset !== "custom" ? {} : { customOutput: state.customOutput }),
      ...(state.customOutput !== "custom-size" ? {} : { customSize: { width: state.customWidth, height: state.customHeight } }),
      ...(state.preset === "custom" && state.customOutput === "software-diagram" ? { diagramType: state.customDiagramType } : {}),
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
    const anchor = selected === undefined
      ? { x: (640 - state.viewport.x) / state.viewport.zoom, y: (300 - state.viewport.y) / state.viewport.zoom }
      : { x: selected.x + selectedSize.width + 96, y: selected.y };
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
    for (let index = 0; index < 2; index += 1) {
      const placeholderId = nextClientId("variant");
      const anchor = { x: selected.x + (index + 1) * (size.width + 96), y: selected.y };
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

  if (state.stage === "entry") return <IntentEntry state={state} dispatch={dispatch} onCreate={createWorkspace} />;
  return <WorkspaceShell state={state} dispatch={dispatch} onPrompt={submitPrompt} onGenerateVariants={generateVariants} onKeep={keepSelected} onRevert={revertSelected} />;
}
