import { useEffect, useRef, useState, type DragEvent } from "react";
import { ArrowDownToLine, ExternalLink, GitBranch, Layers3, LoaderCircle, Pin, Play, RefreshCw, Search, Trash2, X } from "lucide-react";
import type { Prototype } from "./model";
import { RESOURCE_DRAG_TYPE, type LibraryPage, type LibraryResource, type LibraryRevision, type ResourceAction, type ResourceLibraryApi, type ResourceSource } from "./resource-library";
import "./resource-library.css";

export function ResourceLibraryDrawer({ api, boardRevision, selected, readOnly, busy, onAction, onPreview, onSceneToPoster, onClose }: {
  api: ResourceLibraryApi; boardRevision?: number; selected?: Prototype; readOnly: boolean; busy: boolean;
  onAction(action: ResourceAction): Promise<void>; onPreview(prototype: Prototype): void; onClose(): void;
  onSceneToPoster?(source: ResourceSource): Promise<void>;
}) {
  const [resources, setResources] = useState<LibraryPage<LibraryResource>>();
  const [resourceId, setResourceId] = useState<string>();
  const [revisionId, setRevisionId] = useState<string>();
  const [versions, setVersions] = useState<{ artifactId: string; page: LibraryPage<LibraryRevision> }>();
  const [query, setQuery] = useState("");
  const [message, setMessage] = useState<string>();
  const [loadingMore, setLoadingMore] = useState(false);
  const [reload, setReload] = useState(0);
  const [previewPending, setPreviewPending] = useState(false);
  const request = useRef(0);
  const resource = resources?.items.find((item) => item.artifactId === resourceId) ?? resources?.items.find((item) => item.artifactId === selected?.artifactId) ?? resources?.items[0];
  const visibleVersions = versions !== undefined && versions.artifactId === resource?.artifactId ? versions.page : undefined;
  const revision = visibleVersions?.items.find((item) => item.revisionId === revisionId) ?? visibleVersions?.items.find((item) => item.revisionId === resource?.headRevisionId) ?? visibleVersions?.items[0];
  const source: ResourceSource | undefined = resource === undefined || revision === undefined ? undefined : { artifactId: resource.artifactId, revisionId: revision.revisionId };
  const pending = busy || previewPending;

  useEffect(() => {
    let active = true;
    void api.list().then((page) => { if (active) { setResources(page); setMessage(undefined); } }, (error: unknown) => { if (active) setMessage(error instanceof Error ? error.message : "Resources could not be loaded."); });
    return () => { active = false; };
  }, [api, boardRevision, reload]);
  useEffect(() => {
    if (resource === undefined) return;
    let active = true;
    void api.revisions(resource.artifactId).then((page) => { if (active) setVersions({ artifactId: resource.artifactId, page }); }, (error: unknown) => { if (active) setMessage(error instanceof Error ? error.message : "Versions could not be loaded."); });
    return () => { active = false; };
  }, [api, resource?.artifactId, resource?.headRevisionId, resource, reload]);
  const choose = (artifactId: string) => { request.current++; setResourceId(artifactId); setRevisionId(undefined); setMessage(undefined); };
  const drag = (event: DragEvent, source: ResourceSource, allowed: boolean) => {
    if (readOnly || pending || !allowed) { event.preventDefault(); return; }
    event.dataTransfer.effectAllowed = "copy";
    event.dataTransfer.setData(RESOURCE_DRAG_TYPE, JSON.stringify(source));
  };
  const run = (action: ResourceAction) => {
    const current = ++request.current;
    setMessage(undefined);
    void onAction(action).then(() => { if (request.current === current) { setReload((value) => value + 1); setMessage(action.operation === "remove" ? "Placement removed. The resource remains in this library." : action.operation === "pin" ? "This placement now uses the selected revision." : action.operation === "fork" ? "Created an independent resource and placed it on this canvas." : "Added another placement to this canvas."); } }, (error: unknown) => { if (request.current === current) setMessage(error instanceof Error ? error.message : "The placement could not be changed."); });
  };
  const preview = () => {
    if (source === undefined) return;
    const current = ++request.current;
    setPreviewPending(true);
    void api.preview(source).then((prototype) => { if (request.current === current) onPreview(prototype); }, (error: unknown) => { if (request.current === current) setMessage(error instanceof Error ? error.message : "Preview could not be loaded."); }).finally(() => setPreviewPending(false));
  };
  const createPoster = () => {
    if (source === undefined || onSceneToPoster === undefined || pending) return;
    const current = ++request.current;
    setPreviewPending(true); setMessage(undefined);
    void onSceneToPoster(source).then(() => { if (request.current === current) setReload(value => value + 1); }, (error: unknown) => { if (request.current === current) setMessage(error instanceof Error ? error.message : "A poster could not be created from this saved scene."); }).finally(() => setPreviewPending(false));
  };
  const moreResources = () => {
    if (resources?.nextCursor === undefined || loadingMore) return;
    setLoadingMore(true);
    void api.list(resources.nextCursor).then((next) => setResources((current) => ({ ...next, items: [...(current?.items ?? []), ...next.items.filter((item) => !current?.items.some((existing) => existing.artifactId === item.artifactId))] })), (error: unknown) => setMessage(error instanceof Error ? error.message : "More resources could not be loaded.")).finally(() => setLoadingMore(false));
  };
  const moreVersions = () => {
    if (resource === undefined || visibleVersions?.nextCursor === undefined || loadingMore) return;
    const artifactId = resource.artifactId;
    setLoadingMore(true);
    void api.revisions(artifactId, visibleVersions.nextCursor).then((next) => setVersions((current) => current?.artifactId === artifactId ? { artifactId, page: { ...next, items: [...current.page.items, ...next.items.filter((item) => !current.page.items.some((existing) => existing.revisionId === item.revisionId))] } } : current), (error: unknown) => setMessage(error instanceof Error ? error.message : "More versions could not be loaded.")).finally(() => setLoadingMore(false));
  };
  const rows = resources?.items.filter((item) => `${item.name} ${item.kind}`.toLowerCase().includes(query.toLowerCase())) ?? [];
  return <aside className="artifact-history-drawer resource-library" aria-label="Project resource library">
    <header><div><span><Layers3 size={16} /></span><div><strong>Project resources</strong><small>Reusable across every canvas</small></div></div><button type="button" onClick={onClose} aria-label="Close resource library"><X size={16} /></button></header>
    <div className="resource-library-search"><Search size={15} /><input aria-label="Search loaded resources" placeholder="Search resources" value={query} onChange={(event) => setQuery(event.target.value)} /><button type="button" aria-label="Refresh resource library" disabled={pending} onClick={() => setReload((value) => value + 1)}><RefreshCw size={14} /></button></div>
    <section className="resource-library-list" aria-label="Resources">
      {resources === undefined ? <p><LoaderCircle size={16} /> Loading resources…</p> : rows.length === 0 ? <p>{query ? "No matching resource in the loaded list." : "Generated and saved resources will appear here."}</p> : rows.map((item) => <button type="button" key={item.artifactId} className={resource?.artifactId === item.artifactId ? "selected" : ""} aria-pressed={resource?.artifactId === item.artifactId} draggable={!readOnly && !pending && item.capabilities.place} onDragStart={(event) => drag(event, { artifactId: item.artifactId, revisionId: item.headRevisionId }, item.capabilities.place)} onClick={() => choose(item.artifactId)}><span className="resource-kind">{item.kind}</span><div><strong>{item.name}</strong><small>v{item.revisionNumber} · {item.placements.length} placement{item.placements.length === 1 ? "" : "s"}</small></div>{item.documentSupport === "editable" ? <Layers3 size={14} /> : <small>{item.documentSupport === "readonly" ? "Read only" : "Unsupported"}</small>}</button>)}
      {resources?.nextCursor === undefined ? null : <button type="button" disabled={loadingMore} onClick={moreResources}>Load more resources</button>}
    </section>
    {resource === undefined ? null : <section className="resource-library-detail"><header><strong>{resource.name}</strong><small>Resource versions</small></header>
      <div className="resource-version-list" aria-label="Resource versions">{visibleVersions === undefined ? <p>Loading versions…</p> : visibleVersions.items.map((item) => <button type="button" key={item.revisionId} aria-pressed={revision?.revisionId === item.revisionId} onClick={() => { request.current++; setRevisionId(item.revisionId); setMessage(undefined); }} draggable={!readOnly && !pending && item.capabilities.place} onDragStart={(event) => drag(event, { artifactId: resource.artifactId, revisionId: item.revisionId }, item.capabilities.place)}><strong>v{item.revisionNumber}</strong><span>{item.revisionId === resource.headRevisionId ? "Current head" : item.status}</span><time dateTime={item.createdAt}>{new Date(item.createdAt).toLocaleDateString()}</time></button>)}{visibleVersions?.nextCursor === undefined ? null : <button type="button" disabled={loadingMore} onClick={moreVersions}>Load more versions</button>}</div>
      {source === undefined || revision === undefined ? null : <><p className="resource-library-hint">{revision.documentSupport === "editable" ? "Place another instance, or fork an independent resource. Drag a version onto the canvas to choose its position." : "This version needs a compatible editor. Its original content remains available as JSON."}</p><div className="resource-library-actions">
        <button type="button" disabled={pending || readOnly || !revision.capabilities.place} onClick={() => run({ operation: "place", source })}><ArrowDownToLine size={14} />Place v{revision.revisionNumber}</button>
        <button type="button" disabled={pending || readOnly || !revision.capabilities.fork} onClick={() => run({ operation: "fork", source })}><GitBranch size={14} />Fork v{revision.revisionNumber}</button>
        {resource.kind === "scene" && onSceneToPoster !== undefined && <button type="button" disabled={pending || readOnly || !revision.capabilities.fork || revision.documentSupport !== "editable"} title="Create a new poster from this saved scene version and its saved default view." onClick={createPoster}>Create Poster from v{revision.revisionNumber}</button>}
        <button type="button" disabled={pending || revision.documentSupport !== "editable"} onClick={preview}><Play size={14} />Preview</button>
        {api.revisionUrl(source) === undefined ? null : <a href={api.revisionUrl(source)} target="_blank" rel="noopener noreferrer"><ExternalLink size={14} />JSON</a>}
      </div>{selected?.artifactId !== resource.artifactId ? null : <button className="resource-pin-action" type="button" disabled={pending || readOnly || !revision.capabilities.pin || selected.artifactRevisionId === revision.revisionId || selected.boardElementId === undefined} onClick={() => run({ operation: "pin", target: structuredClone(selected), revisionId: revision.revisionId })}><Pin size={14} />{selected.artifactRevisionId === revision.revisionId ? "Selected placement uses this revision" : `Pin selected placement to v${revision.revisionNumber}`}</button>}</>}
    </section>}
    {selected?.boardElementId === undefined ? null : <section className="resource-selected-placement"><small>Selected placement</small><strong>{selected.title}</strong><small>Version {selected.version} on this canvas</small><button type="button" disabled={pending || readOnly} onClick={() => run({ operation: "remove", target: structuredClone(selected) })}><Trash2 size={14} />Remove from canvas</button><p>The resource and its versions stay in the project.</p></section>}
    <footer>{pending ? <span><LoaderCircle size={14} /> Saving placement…</span> : <span>Each placement pins its own revision.</span>}{message === undefined ? null : <p role="status">{message}</p>}</footer>
  </aside>;
}
