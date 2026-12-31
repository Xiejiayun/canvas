import { useEffect, useLayoutEffect, useMemo, useRef, useState, type DragEvent } from "react";
import { ArrowDownToLine, ExternalLink, GitBranch, Layers3, LoaderCircle, Pin, Play, RefreshCw, RotateCcw, Search, Trash2, X } from "lucide-react";
import type { Prototype } from "./model";
import { RESOURCE_DRAG_TYPE, type LibraryPage, type LibraryResource, type LibraryRevision, type ResourceAction, type ResourceLibraryApi, type ResourceLookup, type ResourceSource } from "./resource-library";
import "./resource-library.css";

interface LibraryQuery<T> {
  load(cursor?: string): Promise<LibraryPage<T>>;
  id(item: T): string;
  fallback: string;
}

interface LibraryResult<T> {
  query: LibraryQuery<T>;
  page?: LibraryPage<T>;
  error?: string;
  loadingMore?: boolean;
}

// Each refresh or selection owns its pages, including the cursor and failures.
function useLibraryPage<T>(query: LibraryQuery<T> | undefined) {
  const [result, setResult] = useState<LibraryResult<T>>();
  const [attempt, setAttempt] = useState(0);
  const current = result?.query === query ? result : undefined;
  const page = current?.page;
  useEffect(() => {
    if (query === undefined) return;
    let active = true;
    void query.load().then((page) => {
      if (active) setResult({ query, page });
    }, (error: unknown) => {
      if (active) setResult({ query, error: error instanceof Error ? error.message : query.fallback });
    });
    return () => { active = false; };
  }, [query, attempt]);

  const reload = () => {
    setResult(undefined);
    setAttempt((value) => value + 1);
  };
  const more = () => {
    if (query === undefined || page?.nextCursor === undefined || current?.loadingMore) return;
    const pending = { query, page, loadingMore: true };
    setResult(pending);
    void query.load(page.nextCursor).then((next) => {
      const seen = new Set(page.items.map(query.id));
      const items = [...page.items, ...next.items.filter((item) => !seen.has(query.id(item)))];
      setResult((latest) => latest === pending ? { query, page: { ...next, items } } : latest);
    }, (error: unknown) => {
      setResult((latest) => latest === pending
        ? { query, page, error: error instanceof Error ? error.message : query.fallback }
        : latest);
    });
  };
  return { page, error: current?.error, reload, more, loadingMore: current?.loadingMore };
}

type SceneViews = { source: ResourceSource } & (
  | { status: "retry" }
  | { status: "error"; message: string }
  | { status: "ready"; views: Array<{ id: string; name: string }>; selectedId: string }
);

export function ResourceLibraryDrawer({ api, boardRevision, selected, focusRequest, readOnly, busy, onAction, onPreview, onSceneToPoster, onClose }: {
  api: ResourceLibraryApi; boardRevision?: number; selected?: Prototype; focusRequest?: ResourceSource; readOnly: boolean; busy: boolean;
  onAction(action: ResourceAction): Promise<void>; onPreview(prototype: Prototype): void; onClose(): void;
  onSceneToPoster?(source: ResourceSource): Promise<void>;
}) {
  const [target, setTarget] = useState<ResourceSource | undefined>(focusRequest);
  const [revisionId, setRevisionId] = useState<string>();
  const [sceneViews, setSceneViews] = useState<SceneViews>();
  const [query, setQuery] = useState("");
  const [message, setMessage] = useState<string>();
  const [previewSource, setPreviewSource] = useState<ResourceSource>();
  const [posterPending, setPosterPending] = useState(false);
  const request = useRef(0);
  const listQuery = useMemo(() => ({
    boardRevision,
    load: (cursor?: string) => api.list(cursor),
    id: (item: LibraryResource) => item.artifactId,
    fallback: "Resources could not be loaded.",
  }), [api, boardRevision]);
  const list = useLibraryPage(listQuery);
  const resources = list.page;
  const listed = resources?.items.find((item) => item.artifactId === (target?.artifactId ?? selected?.artifactId));
  // A version-history request can refer to a placement beyond the loaded pages.
  // Resolve its known revision directly and never substitute the first resource.
  const missing = resources !== undefined && listed === undefined ? target : undefined;
  const lookup = useMemo(() => missing === undefined ? undefined : { api, source: missing }, [api, missing]);
  const [resolved, setResolved] = useState<{ lookup: NonNullable<typeof lookup>; record?: ResourceLookup; error?: string }>();
  useEffect(() => {
    if (lookup === undefined) return;
    let active = true;
    void lookup.api.readResource(lookup.source).then((record) => {
      if (active) setResolved({ lookup, record });
    }, (error: unknown) => {
      if (active) setResolved({ lookup, error: error instanceof Error ? error.message : "The requested resource could not be loaded." });
    });
    return () => { active = false; };
  }, [lookup]);
  const offPage = resolved?.lookup === lookup ? resolved : undefined;
  const resource = listed ?? (target === undefined ? resources?.items[0] : offPage?.record?.item);
  const resourceId = resource?.artifactId;
  const versionQuery = useMemo(() => resourceId === undefined ? undefined : ({
    head: resource?.headRevisionId,
    load: (cursor?: string) => api.revisions(resourceId, cursor),
    id: (item: LibraryRevision) => item.revisionId,
    fallback: "Versions could not be loaded.",
  }), [api, resourceId, resource?.headRevisionId]);
  const versions = useLibraryPage(versionQuery);
  const visibleVersions = versions.page;
  const revision = visibleVersions?.items.find((item) => item.revisionId === revisionId) ?? visibleVersions?.items.find((item) => item.revisionId === resource?.headRevisionId) ?? visibleVersions?.items[0];
  const sourceRevisionId = revision?.revisionId;
  const source = useMemo<ResourceSource | undefined>(
    () => resourceId === undefined || sourceRevisionId === undefined ? undefined : { artifactId: resourceId, revisionId: sourceRevisionId },
    [resourceId, sourceRevisionId],
  );
  const previewPending = source !== undefined && previewSource === source;
  const pending = busy || previewPending || posterPending;
  const canReadViews = onSceneToPoster !== undefined && resource?.kind === "scene" && revision?.documentSupport === "editable" && revision.capabilities.read;
  const cameras = canReadViews && sceneViews?.source === source ? sceneViews : undefined;
  const loadingViews = canReadViews && (cameras === undefined || cameras.status === "retry");
  const canCreatePoster = !pending && !readOnly && revision?.capabilities.fork === true && cameras?.status === "ready";
  const notice = list.error ?? offPage?.error ?? versions.error ?? (cameras?.status === "error" ? cameras.message : message);
  useEffect(() => {
    if (!loadingViews || source === undefined) return;
    let active = true;
    // An off-page lookup already fetched the placement revision, which may differ from the head.
    const cached = cameras === undefined && offPage?.lookup.source.artifactId === source.artifactId
      && offPage.lookup.source.revisionId === source.revisionId ? offPage.record : undefined;
    const read = cached === undefined ? api.readRevision(source) : cached.readRevision();
    void read.then((record) => {
      if (!active) return;
      if (record.document.kind !== "scene") throw new Error("The saved revision is not a scene.");
      const views = Object.entries(record.document.content.scene.views).map(([id, view]) => ({ id, name: view.name || id }));
      const selected = views.find((view) => view.id === "default") ?? views[0];
      if (selected === undefined) throw new Error("This scene has no saved camera views.");
      setSceneViews({ source, status: "ready", views, selectedId: selected.id });
    }).catch((error: unknown) => {
      if (active) setSceneViews({ source, status: "error", message: error instanceof Error ? error.message : "Camera views could not be loaded." });
    });
    return () => { active = false; };
  }, [api, cameras, loadingViews, offPage, source]);
  const choose = (item: LibraryResource) => {
    request.current++;
    if (target?.artifactId !== item.artifactId) setTarget({ artifactId: item.artifactId, revisionId: item.headRevisionId });
    setRevisionId(undefined);
    setMessage(undefined);
  };
  const drag = (event: DragEvent, source: ResourceSource, allowed: boolean) => {
    if (readOnly || pending || !allowed) { event.preventDefault(); return; }
    event.dataTransfer.effectAllowed = "copy";
    event.dataTransfer.setData(RESOURCE_DRAG_TYPE, JSON.stringify({ artifactId: source.artifactId, revisionId: source.revisionId }));
  };
  const run = (action: ResourceAction) => {
    const current = ++request.current;
    setMessage(undefined);
    void onAction(action).then(() => { if (request.current === current) { list.reload(); setMessage(action.operation === "remove" ? "Placement removed. The resource remains in this library." : action.operation === "pin" ? "This placement now uses the selected revision." : action.operation === "restore" ? "已恢复此版本为最新，并更新当前放置。" : action.operation === "fork" ? "Created an independent resource and placed it on this canvas." : "Added another placement to this canvas."); } }, (error: unknown) => { if (request.current === current) setMessage(error instanceof Error ? error.message : "The placement could not be changed."); });
  };
  // Invalidate the read at commit, before a late result can open the parent's preview.
  useLayoutEffect(() => {
    if (!previewPending) return;
    let active = true;
    void api.preview(source).then((prototype) => {
      if (active) onPreview(prototype);
    }, (error: unknown) => {
      if (active) setMessage(error instanceof Error ? error.message : "Preview could not be loaded.");
    }).finally(() => { if (active) setPreviewSource(undefined); });
    return () => { active = false; };
  }, [api, onPreview, previewPending, source]);
  const preview = () => {
    if (source === undefined || pending) return;
    setMessage(undefined);
    setPreviewSource(source);
  };
  const createPoster = () => {
    if (source === undefined || onSceneToPoster === undefined || !canCreatePoster) return;
    const current = ++request.current;
    const posterSource = { ...source, viewId: cameras.selectedId };
    setPosterPending(true); setMessage(undefined);
    void onSceneToPoster(posterSource).then(() => { if (request.current === current) list.reload(); }, (error: unknown) => { if (request.current === current) setMessage(error instanceof Error ? error.message : "A poster could not be created from this saved scene."); }).finally(() => setPosterPending(false));
  };
  const refresh = () => {
    setMessage(undefined);
    list.reload();
  };
  const items = resources?.items ?? [];
  const rows = (offPage?.record?.item === undefined ? items : [offPage.record.item, ...items]).filter((item) => `${item.name} ${item.kind}`.toLowerCase().includes(query.toLowerCase()));
  return <aside className="artifact-history-drawer resource-library" aria-label="Project resource library">
    <header><div><span><Layers3 size={16} /></span><div><strong>Project resources</strong><small>Reusable across every canvas</small></div></div><button type="button" onClick={onClose} aria-label="Close resource library"><X size={16} /></button></header>
    <div className="resource-library-search"><Search size={15} /><input aria-label="Search loaded resources" placeholder="Search resources" value={query} onChange={(event) => setQuery(event.target.value)} /><button type="button" aria-label="Refresh resource library" disabled={pending} onClick={refresh}><RefreshCw size={14} /></button></div>
    <section className="resource-library-list" aria-label="Resources">
      {resources === undefined
        ? list.error === undefined ? <p><LoaderCircle size={16} /> Loading resources…</p> : <button type="button" onClick={refresh} disabled={pending}>Retry loading resources</button>
        : rows.length === 0 ? <p>{query ? "No matching resource in the loaded list." : "Generated and saved resources will appear here."}</p> : rows.map((item) => <button type="button" key={item.artifactId} className={resource?.artifactId === item.artifactId ? "selected" : ""} aria-pressed={resource?.artifactId === item.artifactId} draggable={!readOnly && !pending && item.capabilities.place} onDragStart={(event) => drag(event, { artifactId: item.artifactId, revisionId: item.headRevisionId }, item.capabilities.place)} onClick={() => choose(item)}><span className="resource-kind">{item.kind}</span><div><strong>{item.name}</strong><small>v{item.revisionNumber} · {item.placements.length} placement{item.placements.length === 1 ? "" : "s"}</small></div>{item.documentSupport === "editable" ? <Layers3 size={14} /> : <small>{item.documentSupport === "readonly" ? "Read only" : "Unsupported"}</small>}</button>)}
      {resources?.nextCursor === undefined ? null : <button type="button" disabled={list.loadingMore} onClick={list.more}>Load more resources</button>}
    </section>
    {lookup !== undefined && offPage === undefined ? <p className="resource-library-hint" role="status">Loading requested resource…</p> : null}
    {resource === undefined ? null : <section className="resource-library-detail"><header><strong>{resource.name}</strong><small>Resource versions</small></header>
      <div className="resource-version-list" aria-label="Resource versions">
        {visibleVersions === undefined
          ? versions.error === undefined ? <p>Loading versions…</p> : <button type="button" onClick={versions.reload} disabled={pending}>Retry loading versions</button>
          : visibleVersions.items.map((item) => <div key={item.revisionId} className="resource-version-row" style={{ display: "grid", gap: 4 }}>
        <button type="button" aria-pressed={revision?.revisionId === item.revisionId} onClick={() => { request.current++; setRevisionId(item.revisionId); setMessage(undefined); }} draggable={!readOnly && !pending && item.capabilities.place} onDragStart={(event) => drag(event, { artifactId: resource.artifactId, revisionId: item.revisionId }, item.capabilities.place)}><strong>v{item.revisionNumber}</strong><span>{item.revisionId === resource.headRevisionId ? "Current head" : item.status}</span><time dateTime={item.createdAt}>{new Date(item.createdAt).toLocaleDateString()}</time></button>
        {selected?.artifactId === resource.artifactId && selected.boardElementId !== undefined && !readOnly && <div className="resource-version-row-actions" style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
          <button type="button" disabled={pending || !item.capabilities.pin || selected.artifactRevisionId === item.revisionId} onClick={() => run({ operation: "pin", target: structuredClone(selected), revisionId: item.revisionId })}><Pin size={12} />固定当前放置到此版</button>
          <button type="button" disabled={pending || !item.capabilities.pin || item.documentSupport !== "editable" || item.revisionId === resource.headRevisionId} onClick={() => run({ operation: "restore", target: structuredClone(selected), sourceRevisionId: item.revisionId, expectedHeadRevisionId: resource.headRevisionId })}><RotateCcw size={12} />恢复此版本为最新</button>
        </div>}
      </div>)}{visibleVersions?.nextCursor === undefined ? null : <button type="button" disabled={versions.loadingMore} onClick={versions.more}>Load more versions</button>}</div>
      {source === undefined || revision === undefined ? null : <><p className="resource-library-hint">{revision.documentSupport === "editable" ? "Place another instance, or fork an independent resource. Drag a version onto the canvas to choose its position." : "This version needs a compatible editor. Its original content remains available as JSON."}</p><div className="resource-library-actions">
        <button type="button" disabled={pending || readOnly || !revision.capabilities.place} onClick={() => run({ operation: "place", source })}><ArrowDownToLine size={14} />Place v{revision.revisionNumber}</button>
        <button type="button" disabled={pending || readOnly || !revision.capabilities.fork} onClick={() => run({ operation: "fork", source })}><GitBranch size={14} />Fork v{revision.revisionNumber}</button>
        {resource.kind === "scene" && onSceneToPoster !== undefined && <>
          {loadingViews && <span className="resource-library-hint" role="status">Loading camera views…</span>}
          {cameras?.status === "error" && <button type="button" disabled={pending} onClick={() => setSceneViews({ source, status: "retry" })}>Retry camera views</button>}
          {cameras?.status === "ready" && cameras.views.length > 1 && <select aria-label="场景视角" value={cameras.selectedId} disabled={!canCreatePoster} onChange={(event) => setSceneViews({ ...cameras, selectedId: event.target.value })}>
            {cameras.views.map((view) => <option key={view.id} value={view.id}>{view.name}</option>)}
          </select>}
          <button type="button" disabled={!canCreatePoster} title="Create a new poster from this saved scene version and the selected saved camera view." onClick={createPoster}>Create Poster from v{revision.revisionNumber}</button>
        </>}
        <button type="button" disabled={pending || revision.documentSupport !== "editable"} onClick={preview}><Play size={14} />Preview</button>
        {api.revisionUrl(source) === undefined ? null : <a href={api.revisionUrl(source)} target="_blank" rel="noopener noreferrer"><ExternalLink size={14} />JSON</a>}
      </div>{selected?.artifactId !== resource.artifactId ? null : <>
        <button className="resource-pin-action" type="button" disabled={pending || readOnly || !revision.capabilities.pin || selected.artifactRevisionId === revision.revisionId || selected.boardElementId === undefined} onClick={() => run({ operation: "pin", target: structuredClone(selected), revisionId: revision.revisionId })}><Pin size={14} />{selected.artifactRevisionId === revision.revisionId ? "Selected placement uses this revision" : `Pin selected placement to v${revision.revisionNumber}`}</button>
        <button className="resource-pin-action" type="button" disabled={pending || readOnly || !revision.capabilities.pin || revision.documentSupport !== "editable" || revision.revisionId === resource.headRevisionId || selected.boardElementId === undefined} onClick={() => run({ operation: "restore", target: structuredClone(selected), sourceRevisionId: revision.revisionId, expectedHeadRevisionId: resource.headRevisionId })}><RotateCcw size={14} />{revision.revisionId === resource.headRevisionId ? "Current latest version" : `Restore v${revision.revisionNumber} as latest`}</button>
      </>}</>}
    </section>}
    {selected?.boardElementId === undefined ? null : <section className="resource-selected-placement"><small>Selected placement</small><strong>{selected.title}</strong><small>Version {selected.version} on this canvas</small><button type="button" disabled={pending || readOnly} onClick={() => run({ operation: "remove", target: structuredClone(selected) })}><Trash2 size={14} />Remove from canvas</button><p>The resource and its versions stay in the project.</p></section>}
    <footer>{pending ? <span><LoaderCircle size={14} /> {previewPending ? "Loading preview…" : posterPending ? "Creating poster…" : "Saving placement…"}</span> : <span>Each placement pins its own revision.</span>}{notice === undefined ? null : <p role="status">{notice}</p>}</footer>
  </aside>;
}
