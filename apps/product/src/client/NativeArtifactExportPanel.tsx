import { useCallback, useEffect, useRef, useState } from "react";
import { canonicalNativeExportJson, parseNativeExportSelection, type NativeArtifactDocument, type NativeExportFormat, type NativeExportJob, type NativeExportRequest, type NativeExportSelection } from "@societas/editable-artifact-contracts/browser";
import { nextClientId } from "./client-id";
import { ProductApiError } from "./product-adapter";
import { createNativeExportApi, nativeExportDownloadUrl, type NativeExportApi, type NativeExportSource } from "./native-export-api";
import { createNativeExportRecovery } from "./native-export-recovery";
import "./native-export.css";

const api = createNativeExportApi();
const labels = { queued: "排队中", running: "正在导出", succeeded: "导出完成", failed: "导出失败", cancelled: "已取消" };
const describeError = (reason: unknown) => reason instanceof ProductApiError ? `${reason.code}: ${reason.message}` : reason instanceof Error ? reason.message : String(reason);
export interface NativeArtifactExportPanelProps {
  actorId: string;
  source: NativeExportSource;
  document: NativeArtifactDocument;
  dirty: boolean;
  disabled?: boolean;
  api?: NativeExportApi;
}
/** The key resets pending callbacks and controls whenever the placement's saved revision changes. */
export function NativeArtifactExportPanel(props: NativeArtifactExportPanelProps) {
  return <ExportSession key={JSON.stringify([props.actorId, props.source])} {...props} />;
}
function ExportSession({ actorId, source, document, dirty, disabled = false, api: port = api }: NativeArtifactExportPanelProps) {
  const [recovery] = useState(() => createNativeExportRecovery(actorId, source));
  const [restored] = useState(() => recovery.read());
  const restoredOptions = restored.receipt?.request.options;
  const [format, setFormat] = useState<NativeExportFormat>(restored.receipt?.request.format ?? "png");
  const pages = document.kind === "poster" ? document.content.scene.pageOrder : [];
  const [pageId, setPageId] = useState(restoredOptions && "pageId" in restoredOptions ? restoredOptions.pageId : pages[0] ?? "");
  const [pageIds, setPageIds] = useState(restoredOptions && "pageIds" in restoredOptions ? restoredOptions.pageIds : pages);
  const [viewId, setViewId] = useState(restoredOptions && "viewId" in restoredOptions ? restoredOptions.viewId : "default");
  const [scale, setScale] = useState(restoredOptions && "scale" in restoredOptions ? restoredOptions.scale ?? 1 : 1);
  const [quality, setQuality] = useState(restoredOptions && "quality" in restoredOptions ? (restoredOptions.quality ?? .9) * 100 : 90);
  const [width, setWidth] = useState(restoredOptions && "width" in restoredOptions ? restoredOptions.width : 1600);
  const [height, setHeight] = useState(restoredOptions && "height" in restoredOptions ? restoredOptions.height : 1200);
  const [transparent, setTransparent] = useState(restoredOptions && "transparent" in restoredOptions ? restoredOptions.transparent === true : false);
  const [confirmIssues, setConfirmIssues] = useState(restoredOptions && "confirmIssues" in restoredOptions ? restoredOptions.confirmIssues === true : false);
  const [job, setJob] = useState<NativeExportJob | undefined>(restored.receipt?.job);
  const [pending, setPending] = useState(false), [error, setError] = useState("");
  const [recovering, setRecovering] = useState(restored.receipt !== undefined);
  const [missingJob, setMissingJob] = useState(false);
  const lock = useRef(false), alive = useRef(true), sequence = useRef({ value: 0 });
  const controllers = useRef(new Set<AbortController>());
  const attempt = useRef<{ key: string; request: NativeExportRequest } | undefined>(restored.receipt ? {
    key: canonicalNativeExportJson(parseNativeExportSelection({ kind: source.kind, format: restored.receipt.request.format, options: restored.receipt.request.options })), request: restored.receipt.request,
  } : undefined);
  useEffect(() => {
    alive.current = true;
    const requests = controllers.current, generation = sequence.current;
    return () => { alive.current = false; generation.value++; for (const controller of requests) controller.abort(); };
  }, []);
  const receive = useCallback((result: NativeExportJob) => {
    setJob(result); setMissingJob(false);
    if (attempt.current) recovery.write({ request: attempt.current.request, job: result });
  }, [recovery]);
  const reportFailure = useCallback((reason: unknown) => {
    setError(describeError(reason));
    setMissingJob(reason instanceof ProductApiError && reason.status === 404 && reason.code === "artifact_export_not_found");
  }, []);
  const run = useCallback(async (action: (signal: AbortSignal) => Promise<NativeExportJob>) => {
    if (lock.current || disabled) return;
    lock.current = true; const generation = ++sequence.current.value, controller = new AbortController(); controllers.current.add(controller);
    setPending(true); setError("");
    try { const result = await action(controller.signal); if (alive.current && generation === sequence.current.value) receive(result); }
    catch (reason) { if (alive.current && generation === sequence.current.value) reportFailure(reason); }
    finally { controllers.current.delete(controller); if (alive.current && generation === sequence.current.value) { lock.current = false; setPending(false); } }
  }, [disabled, receive, reportFailure]);
  useEffect(() => {
    if (disabled || !recovering || !restored.receipt) return;
    // Both Strict Mode remounts and uncertain POST responses reuse the persisted key.
    const receipt = restored.receipt, controller = new AbortController(), requests = controllers.current;
    const generation = ++sequence.current.value;
    let active = true;
    requests.add(controller); lock.current = true;
    void (receipt.job ? port.read(source, receipt.job, controller.signal) : port.create(source, receipt.request, controller.signal))
      .then(result => { if (active && generation === sequence.current.value) receive(result); })
      .catch(reason => { if (active && generation === sequence.current.value) reportFailure(reason); })
      .finally(() => { if (active && generation === sequence.current.value) { lock.current = false; setPending(false); setRecovering(false); } });
    return () => { active = false; controller.abort(); requests.delete(controller); lock.current = false; };
  }, [disabled, recovering, port, restored, source, receive, reportFailure]);
  const selection = (overrideConfirmIssues?: boolean): NativeExportSelection => {
    const useConfirmIssues = overrideConfirmIssues ?? confirmIssues;
    const options = document.kind === "scene" ? format === "png" ? { viewId, width, height } : {}
      : format === "png" ? { pageId, scale, ...(transparent ? { transparent: true } : {}) } : format === "jpeg" ? { pageId, scale, quality: quality / 100 }
        : format === "svg" ? { pageId, ...(transparent ? { transparent: true } : {}) } : format === "pdf" ? { pageIds, quality: quality / 100, ...(useConfirmIssues ? { confirmIssues: true } : {}) } : {};
    return parseNativeExportSelection({ kind: document.kind, format, options });
  };
  const resubmitMissing = () => {
    const request = attempt.current?.request;
    if (!request) return;
    void run(signal => {
      recovery.write({ request });
      setJob(undefined); setMissingJob(false);
      return port.create(source, request, signal);
    });
  };
  const create = (overrideConfirmIssues?: boolean) => {
    if (lock.current || disabled || recovering) return;
    let selected: NativeExportSelection;
    if (format === "pdf" && pageIds.length > 20) { setError("needs_batches: PDF 每次最多导出 20 页，请减少页面选择后重试。"); return; }
    try { selected = selection(overrideConfirmIssues); } catch (reason) { setError(describeError(reason)); return; }
    if (overrideConfirmIssues === true && !confirmIssues) setConfirmIssues(true);
    const key = canonicalNativeExportJson(selected);
    const replacement = attempt.current?.key !== key;
    const nextAttempt = replacement ? { key, request: { schemaVersion: 1, idempotencyKey: nextClientId("native-export"), format: selected.format, options: selected.options } as NativeExportRequest } : attempt.current!;
    const request = nextAttempt.request;
    void run(signal => {
      // This synchronous write must succeed before the server may accept a new job.
      recovery.write({ request }, replacement);
      attempt.current = nextAttempt; setJob(undefined);
      return port.create(source, request, signal);
    });
  };
  useEffect(() => {
    if (!job || !["queued", "running"].includes(job.status) || pending || recovering) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let inFlight = false;
    let failures = 0;
    const requests = controllers.current;
    let currentController: AbortController | undefined;
    const generation = sequence.current.value;
    const schedule = (delayMs: number) => {
      if (!active || (typeof window !== "undefined" && typeof window.document !== "undefined" && window.document.hidden)) return;
      if (timer !== undefined) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = undefined;
        void poll();
      }, delayMs);
    };
    const poll = async () => {
      if (!active || inFlight || (typeof window !== "undefined" && typeof window.document !== "undefined" && window.document.hidden)) return;
      inFlight = true;
      const controller = new AbortController();
      currentController = controller;
      requests.add(controller);
      try {
        const result = await port.read(source, job, controller.signal);
        if (!active || generation !== sequence.current.value) return;
        failures = 0;
        receive(result);
        setError("");
        if (result.status === "queued" || result.status === "running") {
          schedule(1_200);
        }
      } catch (reason) {
        if (!active || generation !== sequence.current.value || (reason instanceof DOMException && reason.name === "AbortError")) return;
        reportFailure(reason);
        const delay = Math.min(1_200 * 2 ** failures, 15_000);
        failures = Math.min(failures + 1, 5);
        schedule(delay);
      } finally {
        requests.delete(controller);
        if (currentController === controller) currentController = undefined;
        inFlight = false;
      }
    };
    const onVisibility = () => {
      if (!active) return;
      if (window.document.hidden) {
        if (timer !== undefined) { clearTimeout(timer); timer = undefined; }
        currentController?.abort();
      } else if (!inFlight && timer === undefined) {
        void poll();
      }
    };
    if (typeof window === "undefined" || typeof window.document === "undefined" || !window.document.hidden) schedule(1_200);
    if (typeof window !== "undefined" && typeof window.document !== "undefined") {
      window.document.addEventListener("visibilitychange", onVisibility);
    }
    return () => {
      active = false;
      if (timer !== undefined) clearTimeout(timer);
      currentController?.abort();
      if (typeof window !== "undefined" && typeof window.document !== "undefined") {
        window.document.removeEventListener("visibilitychange", onVisibility);
      }
    };
  }, [job, pending, port, source, receive, recovering, reportFailure]);
  const panelRef = useRef<HTMLElement>(null);
  const hadFocusRef = useRef(false);
  const working = job?.status === "queued" || job?.status === "running";
  const locked = disabled || pending || working || recovering;
  useEffect(() => {
    const panel = panelRef.current;
    if (panel === null || typeof globalThis.document === "undefined") return;
    const active = globalThis.document.activeElement;
    if (panel.contains(active)) {
      hadFocusRef.current = true;
      return;
    }
    if (hadFocusRef.current && (active === null || active === globalThis.document.body || active === globalThis.document.documentElement)) {
      const fallback = panel.querySelector<HTMLElement>('button:not(:disabled), a[href], select:not(:disabled), input:not(:disabled), [tabindex="0"]') ?? panel;
      fallback.focus({ preventScroll: true });
      hadFocusRef.current = panel.contains(globalThis.document.activeElement);
    } else {
      hadFocusRef.current = false;
    }
  });
  const formats: NativeExportFormat[] = document.kind === "poster" ? ["png", "jpeg", "svg", "pdf", "poster"] : ["png", "glb", "stl", "scene"];
  return <section ref={panelRef} tabIndex={-1} className="native-export-panel" aria-label="固定版本服务端导出" aria-busy={pending || recovering} onFocusCapture={() => { hadFocusRef.current = true; }}>
    <div className="native-export-panel__source"><strong>{document.name} · 服务端导出</strong><span data-export-revision={source.revisionId}>已保存版本</span><small>{dirty ? "当前有未保存编辑；此次仅导出上述已保存版本。要包含这些编辑，请先保存版本。" : "从此画布实例引用的已保存版本生成文件。"}</small><details><summary>导出详情</summary><span>资源 {source.artifactId}</span><span>版本 {source.revisionId}</span>{job && <><span>任务 {job.exportId}</span><span>来源校验 {job.sourceContentHash}</span><span>资源校验 {job.resourceManifestHash}</span><span>参数校验 {job.optionsHash}</span></>}</details></div>
    <form onSubmit={event => { event.preventDefault(); create(); }}>
      <label>导出格式<select aria-label="服务端导出格式" value={format} disabled={locked} onChange={event => setFormat(event.target.value as NativeExportFormat)}>{formats.map(value => <option key={value} value={value}>{value === "scene" ? ".scene.zip 源文件" : value === "poster" ? ".poster 源文件" : value.toUpperCase()}</option>)}</select></label>
      {document.kind === "poster" && ["png", "jpeg", "svg"].includes(format) && <label>已保存页面<select aria-label="服务端导出页面" value={pageId} disabled={locked} onChange={event => setPageId(event.target.value)}>{pages.map(id => <option key={id} value={id}>{document.content.scene.pages[id]?.name ?? id}</option>)}</select></label>}
      {document.kind === "poster" && format === "pdf" && <fieldset disabled={locked}><legend>PDF 页面（按已保存顺序，最多 20 页）</legend>{pages.map(id => <label key={id}><input type="checkbox" checked={pageIds.includes(id)} onChange={event => setPageIds(pages.filter(value => value === id ? event.target.checked : pageIds.includes(value)))} />{document.content.scene.pages[id]?.name ?? id}</label>)}</fieldset>}
      {document.kind === "poster" && ["png", "jpeg"].includes(format) && <label>倍率<select aria-label="服务端导出倍率" value={scale} disabled={locked} onChange={event => setScale(Number(event.target.value))}><option value={1}>1×</option><option value={2}>2×</option></select></label>}
      {document.kind === "poster" && ["png", "svg"].includes(format) && <label><input aria-label="透明背景" type="checkbox" checked={transparent} disabled={locked} onChange={event => setTransparent(event.target.checked)} style={{ minHeight: 15, width: 15, margin: 0, padding: 0 }} />透明背景</label>}
      {["jpeg", "pdf"].includes(format) && <label>质量<input aria-label="服务端导出质量" type="number" min={10} max={100} value={quality} disabled={locked} onChange={event => setQuality(Number(event.target.value))} />%</label>}
      {document.kind === "poster" && format === "pdf" && <label><input aria-label="允许栅格化阴影与混合模式" type="checkbox" checked={confirmIssues} disabled={locked} onChange={event => setConfirmIssues(event.target.checked)} style={{ minHeight: 15, width: 15, margin: 0, padding: 0 }} />允许栅格化阴影与混合模式</label>}
      {document.kind === "scene" && format === "png" && <><label>已保存视角<select aria-label="服务端导出视角" value={viewId} disabled={locked} onChange={event => setViewId(event.target.value)}>{Object.entries(document.content.scene.views).map(([id, view]) => <option key={id} value={id}>{view.name}</option>)}</select></label><label>宽<input aria-label="服务端导出宽度" type="number" min={64} max={2048} value={width} disabled={locked} onChange={event => setWidth(Number(event.target.value))} /></label><label>高<input aria-label="服务端导出高度" type="number" min={64} max={2048} value={height} disabled={locked} onChange={event => setHeight(Number(event.target.value))} /></label></>}
      {document.kind === "scene" && format === "stl" && <p>STL 使用毫米、Z 轴向上；文件本身不记录单位。仅导出通过网格校验的可见实体，无法完整导出时保留原文档并报告失败。</p>}
      <button type="submit" disabled={locked}>{pending ? "正在请求…" : "导出此已保存版本"}</button>
    </form>
    {restored.notice && <p role="status">{restored.notice}</p>}
    {recovering && <p role="status">正在恢复此版本的导出状态…</p>}
    {error && <p role="alert">{error}</p>}
    {job && <div className="native-export-panel__job" data-export-id={job.exportId}><strong role="status">{labels[job.status]} · {job.format.toUpperCase()}</strong>{job.failure && <p role="alert">{job.failure.code}: {job.failure.message}</p>}<div>
      {missingJob && <button type="button" disabled={disabled || pending || recovering} onClick={resubmitMissing}>重新提交此固定版本</button>}
      {!missingJob && working && <button type="button" disabled={disabled || pending || recovering} onClick={() => void run(signal => port.change(source, job, "cancel", signal))}>取消导出</button>}
      {!missingJob && job.status === "failed" && job.failure?.code === "needs_confirmation" && document.kind === "poster" && format === "pdf" && <button type="button" disabled={disabled || pending || recovering} onClick={() => create(true)}>确认栅格化效果并重新导出</button>}
      {!missingJob && (job.status === "failed" || job.status === "cancelled") && <button type="button" disabled={disabled || pending || recovering} onClick={() => void run(signal => port.change(source, job, "retry", signal))}>重试此导出</button>}
      {error && <button type="button" disabled={disabled || pending || recovering} onClick={() => void run(signal => port.read(source, job, signal))}>刷新导出状态</button>}
      {!missingJob && job.status === "succeeded" && job.result && <a href={nativeExportDownloadUrl(source.projectId, job.exportId)} download={job.result.filename}>下载 {job.result.filename}</a>}
    </div>{job.result?.report && <details><summary>网格导出检查</summary><p>{job.result.report.triangles} 个三角面 · {job.result.report.unit} · {job.result.report.upAxis} 轴向上；已校验 {job.result.report.certifiedMeshes} 个网格。</p><p>最大顶点偏差 {job.result.report.maxVertexDisplacement} {job.result.report.unit}；体积偏差 {job.result.report.volumeDelta} {job.result.report.unit}³。</p>{job.result.report.uncertifiedNodes.length > 0 && <ul>{job.result.report.uncertifiedNodes.map(node => <li key={node.nodeId}>{node.name}: {node.reason}</li>)}</ul>}<ul>{job.result.report.limitations.map((limitation, index) => <li key={index}>{limitation}</li>)}</ul></details>}</div>}
  </section>;
}
