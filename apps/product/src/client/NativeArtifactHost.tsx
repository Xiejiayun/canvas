import { memo, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { recoverableLazy } from "./recoverable-lazy";
import type { NativeArtifactDocument, ArtifactPlacementMutationResult, NewPlacement, PlacementMutationTarget } from "@societas/editable-artifact-contracts/browser";
import type { PosterEditorDraft, PosterEditorHandle } from "@societas/poster-editor";
import type { SceneEditorDraft, SceneEditorHandle } from "@societas/scene-editor";
import type { ArtifactResourceRef } from "@societas/blob-store-contracts";
import type { NativeArtifactPort } from "./native-artifact-api";
import type { NativeDraftScope, NativeDraftStore } from "./native-artifact-drafts";
import { NativeArtifactSession, StaleNativeSessionError, type NativeChangeContext, type NativeCheckpointContext } from "./native-artifact-session";
import type { ResourceSource } from "./resource-library";
import type { NativeEditRequest, NativeEditSubmissionAcknowledgement } from "./native-edit-request";
import { NativeArtifactExportPanel } from "./NativeArtifactExportPanel";
import { NativeUserReviewPanel } from "./NativeUserReviewPanel";
import "./native-artifact-host.css";

const PosterEditor = recoverableLazy(async () => ({ default: (await import("@societas/poster-editor")).PosterEditor }), { title: "海报编辑器" });
const SceneEditor = recoverableLazy(async () => ({ default: (await import("@societas/scene-editor")).SceneEditor }), { title: "场景编辑器" });

const NativeAiEditForm = memo(function NativeAiEditForm({ documentKind, selectionCount, busy, readOnly, sessionReady, historical, recoveryConflict, onSubmit }: {
  documentKind: NativeArtifactDocument["kind"];
  selectionCount: number;
  busy: boolean;
  readOnly: boolean;
  sessionReady: boolean;
  historical: boolean;
  recoveryConflict: boolean;
  onSubmit(goal: string, scope: NativeEditRequest["scope"]): Promise<void>;
}) {
  const [aiGoal, setAiGoal] = useState("");
  const [aiScope, setAiScope] = useState<NativeEditRequest["scope"]>();
  const effectiveAiScope = aiScope ?? (selectionCount > 0 ? "selection" : "document");
  return <form className="native-artifact-host__ai" onSubmit={event => { event.preventDefault(); void onSubmit(aiGoal, effectiveAiScope); }}>
    <label>AI 编辑范围<select aria-label="AI 编辑范围" value={effectiveAiScope} disabled={busy || readOnly} onChange={event => setAiScope(event.target.value as NativeEditRequest["scope"])}><option value="document">整个文档</option>{documentKind === "poster" && <option value="page">当前页面</option>}<option value="selection" disabled={selectionCount === 0}>当前选区 ({selectionCount})</option></select></label>
    <input aria-label="AI 编辑要求" placeholder="描述要修改的内容" value={aiGoal} maxLength={10000} disabled={busy || readOnly} onChange={event => setAiGoal(event.target.value)} />
    <button type="submit" disabled={busy || readOnly || !sessionReady || recoveryConflict || aiGoal.trim() === "" || effectiveAiScope === "selection" && selectionCount === 0}>保存并生成候选</button>
    <small>{historical ? "历史版本需先从资源库另存为独立资源。" : "先保存当前版本，再生成可预览和采纳的候选。"}</small>
  </form>;
});

export interface NativeArtifactHostProps {
  sessionKey: string;
  scope: NativeDraftScope;
  document: NativeArtifactDocument;
  target: PlacementMutationTarget;
  expectedHeadRevisionId: string;
  readOnly?: boolean;
  store: NativeDraftStore;
  port: NativeArtifactPort;
  previousPlacement?(): NewPlacement;
  onSaved(receipt: ArtifactPlacementMutationResult, document: NativeArtifactDocument): Promise<void> | void;
  onDirtyChange?(dirty: boolean): void;
  onCreatePosterFromScene?(source: ResourceSource): Promise<void>;
  onNativeEdit?(request: NativeEditRequest): Promise<NativeEditSubmissionAcknowledgement>;
  onClose(): void;
}
/** A single active editor overlays Canvas; React Flow's viewport remains mounted underneath. */
export function NativeArtifactHost(props: NativeArtifactHostProps) {
  return <NativeArtifactHostSession key={JSON.stringify([props.sessionKey, props.scope.actorId, props.scope.projectId, props.scope.boardId, props.scope.placementId, props.scope.artifactId])} {...props} />;
}
function NativeArtifactHostSession(props: NativeArtifactHostProps) {
  const latest = useRef(props);
  useLayoutEffect(() => { latest.current = props; }, [props]);
  const posterHandle = useRef<PosterEditorHandle | null>(null);
  const sceneHandle = useRef<SceneEditorHandle | null>(null);
  const sessionHandle = useRef<NativeArtifactSession | null>(null);
  const hostRef = useRef<HTMLElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const previousFocus = globalThis.document?.activeElement ?? null;
    closeButtonRef.current?.focus();
    return () => {
      if (previousFocus instanceof HTMLElement && previousFocus.isConnected) previousFocus.focus();
    };
  }, []);
  const editorHandle = () => latest.current.document.kind === "poster" ? posterHandle.current : sceneHandle.current;
  const savePrevious = useRef<NewPlacement | undefined>(undefined);
  const checkpointState = useRef<{ revisionId: string; dirty: boolean } | undefined>(undefined);
  const [session, setSession] = useState<NativeArtifactSession | null>(null);
  const [error, setError] = useState("");
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const [converting, setConverting] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [posterViewId, setPosterViewId] = useState<string>();
  const [editorSelection, setEditorSelection] = useState<{ pageId?: string; objectIds: string[] }>({ objectIds: [] });
  const editorSelectionRef = useRef(editorSelection);
  useLayoutEffect(() => { editorSelectionRef.current = editorSelection; }, [editorSelection]);
  const posterSelection = useCallback((selection: { pageId: string; layerIds: string[] }) => setEditorSelection({ pageId: selection.pageId, objectIds: selection.layerIds }), []);
  const sceneSelection = useCallback((selection: { nodeIds: string[] }) => setEditorSelection({ objectIds: selection.nodeIds }), []);
  const [checkpointAt, setCheckpointAt] = useState<string>();
  const [, refresh] = useState(0);
  const dirtyChanged = useCallback((value: boolean) => { setDirty(value); latest.current.onDirtyChange?.(value); }, []);
  const fail = useCallback((reason: unknown) => { if (!(reason instanceof StaleNativeSessionError)) { setError(reason instanceof Error ? reason.message : String(reason)); dirtyChanged(true); } }, [dirtyChanged]);
  useEffect(() => {
    const initial = latest.current;
    const controller = new NativeArtifactSession({ scope: initial.scope, document: initial.document, target: initial.target, expectedHeadRevisionId: initial.expectedHeadRevisionId, store: initial.store, port: initial.port,
      onSaved: (receipt, document) => latest.current.onSaved(receipt, document),
      onCheckpoint: record => setCheckpointAt(record.updatedAt),
    });
    sessionHandle.current = controller;
    let active = true;
    void controller.open().then(() => { if (active) setSession(controller); }).catch(reason => { if (active) fail(reason); });
    return () => { active = false; controller.close(); };
    // Revision updates caused by this editor must not replace its session or its undo history.
    // External target changes are blocked by the workspace while this host is open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.sessionKey, props.scope.actorId, props.scope.projectId, props.scope.boardId, props.scope.placementId, props.scope.artifactId]);
  useLayoutEffect(() => () => {
    // Layout cleanup runs before child refs detach. An unexpected session switch
    // still captures its last complete package, while the lease fences stale writers.
    const controller = sessionHandle.current;
    if (controller === null) return;
    try {
      const handle = latest.current.document.kind === "poster" ? posterHandle.current : sceneHandle.current;
      void controller.closeWithDraft(handle?.captureDraft() ?? null).catch(fail);
    } catch (reason) { controller.close(); fail(reason); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (window.canvasDesktop !== undefined) return;
    const preventLoss = (event: BeforeUnloadEvent) => { if (dirty || busy) { event.preventDefault(); event.returnValue = ""; } };
    window.addEventListener("beforeunload", preventLoss);
    return () => window.removeEventListener("beforeunload", preventLoss);
  }, [dirty, busy]);
  useEffect(() => window.canvasDesktop?.lifecycle.onBeforeClose(async () => {
    const handle = props.document.kind === "poster" ? posterHandle.current : sceneHandle.current;
    try {
      if (busy || handle !== null && !handle.canClose()) throw new Error("请先完成当前编辑或保存，再关闭窗口。");
      await handle?.flushDraft();
    } catch (reason) { fail(reason); throw reason; }
    // The desktop bridge awaits every registered flusher before allowing the window to close.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [busy, props.document.kind]);
  const close = useCallback(async () => {
    if (busy) return;
    const handle = latest.current.document.kind === "poster" ? posterHandle.current : sceneHandle.current;
    if (handle !== null && !handle.canClose()) { setError("请先完成当前文字输入或编辑操作，再关闭编辑器。"); return; }
    setBusy(true);
    try { await handle?.flushDraft(); session?.close(); latest.current.onClose(); }
    catch (reason) { fail(reason); }
    finally { setBusy(false); }
  }, [busy, fail, session]);
  useEffect(() => {
    const onWindowKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || event.keyCode === 229 || busy) return;
      const host = hostRef.current;
      if (host === null) return;
      const target = event.target instanceof HTMLElement ? event.target : null;
      const active = globalThis.document?.activeElement instanceof HTMLElement ? globalThis.document.activeElement : null;
      if (target?.matches("input,textarea,select,[contenteditable='true']") || active?.matches("input,textarea,select,[contenteditable='true']")) return;
      if (target !== null && target !== globalThis.document?.body && target !== globalThis.document?.documentElement && !host.contains(target)) return;
      if (host.querySelector('.canvas-poster-editor [role="dialog"], .canvas-poster-editor [role="alertdialog"], .canvas-poster-editor dialog[open], .canvas-scene-editor [role="dialog"], .canvas-scene-editor [role="alertdialog"], .canvas-scene-editor dialog[open]') !== null) return;
      event.preventDefault();
      if (exportOpen) {
        setExportOpen(false);
        closeButtonRef.current?.focus();
      } else {
        void close();
      }
    };
    window.addEventListener("keydown", onWindowKeyDown);
    return () => window.removeEventListener("keydown", onWindowKeyDown);
  }, [busy, close, exportOpen]);
  const save = async (keepPrevious: boolean) => {
    const handle = editorHandle();
    if (busy || handle === null) return;
    setBusy(true); setError(""); savePrevious.current = keepPrevious ? props.previousPlacement?.() : undefined;
    try { await handle.save(); }
    catch (reason) { fail(reason); }
    finally { savePrevious.current = undefined; setBusy(false); }
  };
  const checkpoint = useCallback(async (content: unknown, context: NativeCheckpointContext) => {
    if (session === null) throw new Error("编辑会话尚未准备好。");
    try { await session.checkpoint(content, context); checkpointState.current = { revisionId: context.baseRevisionId, dirty: context.dirty }; }
    catch (reason) { fail(reason); throw reason; }
  }, [fail, session]);
  const resolveEditorResource = useCallback((reference: ArtifactResourceRef) => {
    if (session === null) return Promise.reject(new Error("编辑会话尚未准备好。"));
    return session.read(reference);
  }, [session]);
  const stagePosterResource = useCallback((request: { sha256: string; resource: { metadata: { mediaType: string } }; bytes: Uint8Array }) => {
    if (session === null) return Promise.reject(new Error("编辑会话尚未准备好。"));
    return session.stage({ kind: "canvas-resource", hash: `sha256:${request.sha256}`, mediaType: request.resource.metadata.mediaType, sizeBytes: request.bytes.length }, request.bytes);
  }, [session]);
  const stageSceneResource = useCallback((request: { sha256: string; asset: { contentType: string }; bytes: Uint8Array }) => {
    if (session === null) return Promise.reject(new Error("编辑会话尚未准备好。"));
    return session.stage({ kind: "canvas-resource", hash: `sha256:${request.sha256}`, mediaType: request.asset.contentType, sizeBytes: request.bytes.length }, request.bytes);
  }, [session]);
  const saveEditorContent = useCallback((content: NativeArtifactDocument["content"], context: NativeChangeContext) => {
    if (session === null) return Promise.reject(new Error("编辑会话尚未准备好。"));
    return session.save(content, context, savePrevious.current);
  }, [session]);
  const document = props.document;
  const sceneViews = useMemo(() => document.kind === "scene" ? Object.entries(document.content.scene.views) : [], [document]);
  const effectivePosterViewId = useMemo(() => {
    if (sceneViews.length === 0) return undefined;
    if (posterViewId !== undefined && sceneViews.some(([id]) => id === posterViewId)) return posterViewId;
    return sceneViews.find(([id]) => id === "default")?.[0] ?? sceneViews[0]?.[0];
  }, [posterViewId, sceneViews]);
  const createPosterFromScene = async () => {
    const handle = editorHandle();
    if (busy || session === null || props.onCreatePosterFromScene === undefined) return;
    if (handle !== null && !handle.canClose()) { setError("请先完成当前文字输入或编辑操作。"); return; }
    setBusy(true); setConverting(true); setError("");
    try {
      await handle?.flushDraft();
      await props.onCreatePosterFromScene({
        artifactId: props.scope.artifactId,
        revisionId: session.currentRevisionId,
        ...(effectivePosterViewId === undefined ? {} : { viewId: effectivePosterViewId }),
      });
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { setBusy(false); setConverting(false); }
  };
  const exportSource = useMemo(() => ({ projectId: props.scope.projectId, artifactId: props.target.artifactId, revisionId: props.target.revisionId, kind: props.document.kind }), [props.scope.projectId, props.target.artifactId, props.target.revisionId, props.document.kind]);
  const readOnly = props.readOnly === true || session?.historical === true;
  const withSavedVersion = async (operation: () => Promise<void>) => {
    const handle = editorHandle(), revisionId = props.target.revisionId;
    if (busy || dirty || props.readOnly || !session || session.recoveryConflict || !handle || !handle.canClose()) throw new Error("请先完成当前编辑并保存，再记录验收。");
    setBusy(true); setReviewing(true);
    try {
      await handle.flushDraft();
      if (latest.current.scope.actorId !== props.scope.actorId || latest.current.target.revisionId !== revisionId || latest.current.readOnly || !handle.canClose()
        || checkpointState.current?.revisionId !== revisionId || checkpointState.current.dirty || session.currentRevisionId !== revisionId) throw new Error("当前画面仍有未保存的修改或版本已切换，请保存后重新验收。");
      await operation();
    } finally { setReviewing(false); setBusy(false); }
  };
  const submitNativeEdit = useCallback(async (rawGoal: string, capturedScope: NativeEditRequest["scope"]) => {
    const currentProps = latest.current;
    const handle = currentProps.document.kind === "poster" ? posterHandle.current : sceneHandle.current;
    const currentReadOnly = currentProps.readOnly === true || session?.historical === true;
    if (busy || handle === null || session === null || currentReadOnly || session.recoveryConflict || currentProps.onNativeEdit === undefined) return;
    if (!handle.canClose()) { setError("请先完成当前文字输入或变换操作，再请求 AI 编辑。"); return; }
    const capturedSelection = structuredClone(editorSelectionRef.current), goal = rawGoal.trim();
    if (!goal || capturedScope === "selection" && capturedSelection.objectIds.length === 0 || capturedScope === "page" && capturedSelection.pageId === undefined) { setError("请输入编辑要求，并选择有效的编辑范围。"); return; }
    setBusy(true); setError("");
    let stage: "save" | "submit" | "cleanup" = "save";
    try {
      await handle.flushDraft();
      await handle.save();
      await handle.flushDraft();
      if (checkpointState.current?.revisionId !== session.currentRevisionId || checkpointState.current.dirty) throw new Error("仍有未保存的编辑，请完成保存后再请求 AI 编辑。");
      stage = "submit";
      const acknowledgement = await currentProps.onNativeEdit({ placementId: currentProps.target.placementId, artifactId: currentProps.target.artifactId, revisionId: session.currentRevisionId, goal, scope: capturedScope,
        ...(currentProps.document.kind === "poster" && capturedScope !== "document" && capturedSelection.pageId !== undefined ? { pageId: capturedSelection.pageId } : {}), objectIds: capturedScope === "selection" ? capturedSelection.objectIds : [] });
      if (acknowledgement?.retained !== true) throw new Error("尚未确认原请求已保留，请保持要求和范围不变后重试。");
      stage = "cleanup";
      // The captured edits now belong to a durable revision. A clean recovery
      // package must not conflict when the reviewed candidate advances this pin.
      await session.discardRecovery(); session.close(); latest.current.onClose();
    } catch (reason) {
      const detail = reason instanceof Error ? reason.message : String(reason);
      // A saved document is not an acknowledgement that the AI request was
      // retained. Keep the editor and its input until that separate step succeeds.
      setError(stage === "submit"
        ? `提交前的编辑已保存，本机恢复点仍保留。尚未确认 AI 请求已保留；请按错误提示处理后重试。如已有保留的提交，请继续原提交。${detail}`
        : stage === "save" ? `未能确认保存完成，本次未发送 AI 请求。请保留编辑器并重试。${detail}` : detail);
    }
    finally { setBusy(false); }
  }, [busy, session]);
  const scrollEditor = (block: "start" | "end") => hostRef.current?.querySelector(":scope > [data-editor-active]")?.scrollIntoView({ block });
  return <section ref={hostRef} className="native-artifact-host nodrag nopan nowheel" role="dialog" aria-modal="true" aria-busy={busy} aria-label={`${document.kind === "poster" ? "海报" : "场景"}编辑器`} data-keyboard-owner={document.kind} onKeyDownCapture={event => { if (busy) { event.preventDefault(); event.stopPropagation(); } }} onKeyDown={event => {
    event.stopPropagation();
    if (event.key !== "Escape" || event.defaultPrevented || busy) return;
    const target = event.target as HTMLElement | null;
    if (target?.matches("input,textarea,select,[contenteditable='true']")) return;
    event.preventDefault();
    if (exportOpen) {
      setExportOpen(false);
      closeButtonRef.current?.focus();
    } else void close();
  }} onWheel={event => event.stopPropagation()}>
    <nav className="native-artifact-host__navigation" aria-label="编辑器区域">
      <button type="button" onClick={() => hostRef.current?.scrollTo({ top: 0 })}>顶部操作</button>
      <button type="button" onClick={() => scrollEditor("start")}>编辑工具</button>
      <button type="button" onClick={() => scrollEditor("end")}>画布底部</button>
    </nav>
    <header className="native-artifact-host__toolbar">
      <div><strong>{document.name}</strong><span>{session?.historical ? "历史版本 · 只读" : dirty ? "有未保存的修改" : "已保存版本"}{checkpointAt === undefined ? "" : " · 本机恢复点已更新"}</span></div>
      {!readOnly && <button type="button" className="native-artifact-host__primary" disabled={busy || !session || session.recoveryConflict} onClick={() => void save(false)}>保存版本</button>}
      {!readOnly && props.previousPlacement && <button type="button" disabled={busy || !session || session.recoveryConflict} onClick={() => void save(true)}>保存并保留旧版</button>}
      {document.kind === "scene" && props.readOnly !== true && props.onCreatePosterFromScene && <>
        {sceneViews.length > 1 && <select aria-label="海报场景视角" value={effectivePosterViewId ?? ""} disabled={busy || !session || session.recoveryConflict} onChange={event => setPosterViewId(event.target.value)}>{sceneViews.map(([id, view]) => <option key={id} value={id}>{view.name || id}</option>)}</select>}
        <button type="button" disabled={busy || !session || session.recoveryConflict} title="使用此实例已保存版本的所选视角创建海报；未提交编辑会保留为本机草稿。" onClick={() => void createPosterFromScene()}>{converting ? "正在创建海报…" : "从已保存版本创建海报"}</button>
      </>}
      {window.canvasDesktop === undefined && <button type="button" disabled={busy} aria-expanded={exportOpen} onClick={() => setExportOpen(value => !value)}>导出已保存版本</button>}
      <button ref={closeButtonRef} type="button" disabled={busy} onClick={() => void close()}>关闭</button>
    </header>
    {props.port.reviews && <NativeUserReviewPanel key={props.target.revisionId} artifactId={props.target.artifactId} revisionId={props.target.revisionId} port={props.port.reviews}
      local={window.canvasDesktop !== undefined} disabled={busy || !session || session.recoveryConflict} dirty={dirty} readOnly={props.readOnly === true} withSavedVersion={withSavedVersion} />}
    {window.canvasDesktop === undefined && exportOpen && <div className="native-artifact-host__export"><NativeArtifactExportPanel actorId={props.scope.actorId} source={exportSource} document={document} dirty={dirty} disabled={busy} /></div>}
    {props.onNativeEdit !== undefined && props.readOnly !== true && <NativeAiEditForm documentKind={document.kind} selectionCount={editorSelection.objectIds.length} busy={busy} readOnly={readOnly} sessionReady={session !== null} historical={session?.historical === true} recoveryConflict={session?.recoveryConflict === true} onSubmit={submitNativeEdit} />}
    {document.kind === "poster" && document.resourceOrigins !== undefined && Object.keys(document.resourceOrigins).length > 0 && <details className="native-artifact-host__origins"><summary>场景来源 · 固定版本</summary>{Object.entries(document.resourceOrigins).map(([assetId, origin]) => <p key={assetId} data-source-revision={origin.source.revisionId}>资源 {origin.source.artifactId} · 版本 {origin.source.revisionId} · 视角 {origin.camera.name} ({origin.viewId}) · {origin.recipe.width} × {origin.recipe.height}</p>)}<small>图片保留创建时的场景版本和视角；后续场景修改不会自动替换这张图片。</small></details>}
    {error && <div className="native-artifact-host__error" role="alert">{error}</div>}
    {session?.recoveryConflict ? <div className="native-artifact-host__recovery">
      <h2>本机草稿基于另一个版本</h2><p>草稿基准：{session.recoveryRecord?.baseRevisionId}</p><p>当前版本：{props.target.revisionId}</p><p>原始恢复包仍保留。请先返回对应版本恢复，或明确删除本机草稿后编辑当前版本。</p>
      <button type="button" disabled={busy} onClick={() => { setBusy(true); void session.discardRecovery().then(() => refresh(value => value + 1)).catch(fail).finally(() => setBusy(false)); }}>删除本机草稿并打开当前版本</button>
    </div> : session === null ? <div className="native-artifact-host__loading">{error ? "原草稿已保留，编辑器未打开。" : "正在打开编辑器和本机恢复点…"}</div> : <Suspense fallback={<div className="native-artifact-host__loading">正在载入编辑器…</div>}>
      {document.kind === "poster" ? <PosterEditor key={`${props.target.placementId}:${session.generationId}`} ref={posterHandle} content={document.content} revisionId={props.target.revisionId} placementId={props.target.placementId} title={document.name} active readOnly={readOnly || reviewing} showSaveAction={false} onSelectionChange={posterSelection}
        initialDraft={session.initialDraft as PosterEditorDraft | undefined} resolveResource={resolveEditorResource} stageResource={stagePosterResource}
        onSave={saveEditorContent} onDraftChange={checkpoint} onDirtyChange={dirtyChanged} onError={fail} />
        : <SceneEditor key={`${props.target.placementId}:${session.generationId}`} ref={sceneHandle} content={document.content} revisionId={props.target.revisionId} placementId={props.target.placementId} title={document.name} active readOnly={readOnly || reviewing} showSaveAction={false} onSelectionChange={sceneSelection}
          initialDraft={session.initialDraft as SceneEditorDraft | undefined} resolveResource={resolveEditorResource} stageResource={stageSceneResource}
          onSave={saveEditorContent} onDraftChange={checkpoint} onDirtyChange={dirtyChanged} onError={fail} />}
    </Suspense>}
  </section>;
}
