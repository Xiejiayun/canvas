/* eslint-disable react-refresh/only-export-components -- the tested share-link decoder is the UI boundary */
import { useEffect, useMemo, useState, type FormEvent } from "react";
import { ArrowUpRight, Check, Clock3, Copy, ExternalLink, Link2, LoaderCircle, LockKeyhole, LogOut, RefreshCw, Share2, ShieldCheck, Trash2, X } from "lucide-react";

import type { AuthUser } from "./auth-client";
import { nextClientId } from "./client-id";
import { InfiniteCanvas } from "./InfiniteCanvas";
import { HtmlAppFrame } from "./HtmlAppFrame";
import { isNativePrototype, isHtmlPrototype, type NativePrototype, type Prototype, type WorkspaceSnapshot } from "./model";
import { NativeArtifactPreview } from "./NativeArtifactPreview";
import { createNativeArtifactHttpPort } from "./native-artifact-api";
import { prototypePreviewHtml } from "./preview-html";
import { prototypeDocumentForContext, prototypeFromRevisionResponse, workspaceSnapshotFromBody } from "./product-adapter";
import { createInitialWorkspaceState } from "./workspace-state";

import "@xyflow/react/dist/style.css";
import "./workspace.css";

export type ProjectShareLinkStatus = "active" | "expired" | "revoked";
const SHARE_DATE_TIME_FORMATTER = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

export type ProjectShareLinkTarget =
  | { kind: "artifact_revision"; artifactId: string; revisionId: string; revisionNumber: number; label: string }
  | { kind: "board_snapshot"; boardId: string; snapshotId: string; boardSequence: number; label: string };

export interface ProjectShareLink {
  linkId: string;
  projectId: string;
  path: string;
  target: ProjectShareLinkTarget;
  audience: "project_members";
  capabilities: readonly ["view"];
  status: ProjectShareLinkStatus;
  createdBy: { actorId: string; displayName: string };
  createdAt: string;
  expiresAt: string;
  revokedBy?: { actorId: string; displayName: string };
  revokedAt?: string;
}

export type CreateProjectShareTarget =
  | { kind: "artifact_revision"; artifactId: string; revisionId: string }
  | { kind: "board_snapshot"; boardId: string; boardSequence: number };

export interface SharedLinkResult {
  shareLink: ProjectShareLink;
  preview?: unknown;
}

function object(value: unknown, path: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error(`${path} is invalid.`);
  return value as Record<string, unknown>;
}

function closed(value: unknown, path: string, allowed: readonly string[]): Record<string, unknown> {
  const result = object(value, path);
  if (Reflect.ownKeys(result).some((key) => typeof key !== "string" || !allowed.includes(key))) throw new Error(`${path} is not closed.`);
  return result;
}

function text(value: unknown, path: string): string {
  if (typeof value !== "string" || value.length === 0) throw new Error(`${path} is invalid.`);
  return value;
}

function safeInteger(value: unknown, path: string, minimum: number): number {
  if (!Number.isSafeInteger(value) || (value as number) < minimum) throw new Error(`${path} is invalid.`);
  return value as number;
}

function instant(value: unknown, path: string): string {
  const result = text(value, path);
  if (!Number.isFinite(Date.parse(result))) throw new Error(`${path} is invalid.`);
  return new Date(result).toISOString();
}

function actor(value: unknown, path: string) {
  const item = closed(value, path, ["actorId", "displayName"]);
  return { actorId: text(item["actorId"], `${path}.actorId`), displayName: text(item["displayName"], `${path}.displayName`) };
}

function shareTarget(value: unknown, path: string): ProjectShareLinkTarget {
  const item = object(value, path);
  if (item["kind"] === "artifact_revision") {
    const target = closed(item, path, ["kind", "artifactId", "revisionId", "revisionNumber", "label"]);
    return {
      kind: "artifact_revision",
      artifactId: text(target["artifactId"], `${path}.artifactId`),
      revisionId: text(target["revisionId"], `${path}.revisionId`),
      revisionNumber: safeInteger(target["revisionNumber"], `${path}.revisionNumber`, 1),
      label: text(target["label"], `${path}.label`),
    };
  }
  if (item["kind"] !== "board_snapshot") throw new Error(`${path}.kind is invalid.`);
  const target = closed(item, path, ["kind", "boardId", "snapshotId", "boardSequence", "label"]);
  return {
    kind: "board_snapshot",
    boardId: text(target["boardId"], `${path}.boardId`),
    snapshotId: text(target["snapshotId"], `${path}.snapshotId`),
    boardSequence: safeInteger(target["boardSequence"], `${path}.boardSequence`, 0),
    label: text(target["label"], `${path}.label`),
  };
}

function shareLink(value: unknown, path: string): ProjectShareLink {
  const item = closed(value, path, ["linkId", "projectId", "path", "target", "audience", "capabilities", "status", "createdBy", "createdAt", "expiresAt", "revokedBy", "revokedAt"]);
  if (item["audience"] !== "project_members") throw new Error(`${path}.audience is invalid.`);
  if (!Array.isArray(item["capabilities"]) || item["capabilities"].length !== 1 || item["capabilities"][0] !== "view") throw new Error(`${path}.capabilities are invalid.`);
  if (item["status"] !== "active" && item["status"] !== "expired" && item["status"] !== "revoked") throw new Error(`${path}.status is invalid.`);
  const revokedBy = item["revokedBy"] === undefined ? undefined : actor(item["revokedBy"], `${path}.revokedBy`);
  const revokedAt = item["revokedAt"] === undefined ? undefined : instant(item["revokedAt"], `${path}.revokedAt`);
  if ((item["status"] === "revoked") !== (revokedBy !== undefined && revokedAt !== undefined)) throw new Error(`${path} revocation is incoherent.`);
  return {
    linkId: text(item["linkId"], `${path}.linkId`),
    projectId: text(item["projectId"], `${path}.projectId`),
    path: text(item["path"], `${path}.path`),
    target: shareTarget(item["target"], `${path}.target`),
    audience: "project_members",
    capabilities: ["view"],
    status: item["status"],
    createdBy: actor(item["createdBy"], `${path}.createdBy`),
    createdAt: instant(item["createdAt"], `${path}.createdAt`),
    expiresAt: instant(item["expiresAt"], `${path}.expiresAt`),
    ...(revokedBy === undefined || revokedAt === undefined ? {} : { revokedBy, revokedAt }),
  };
}

export function parseProjectShareLinks(value: unknown): ProjectShareLink[] {
  const body = closed(value, "share links response", ["shareLinks"]);
  if (!Array.isArray(body["shareLinks"])) throw new Error("share links response.shareLinks is invalid.");
  return body["shareLinks"].map((entry, index) => shareLink(entry, `share links response.shareLinks[${index}]`));
}

function parseMutation(value: unknown): ProjectShareLink {
  const body = closed(value, "share link mutation", ["shareLink", "replayed"]);
  if (typeof body["replayed"] !== "boolean") throw new Error("share link mutation.replayed is invalid.");
  return shareLink(body["shareLink"], "share link mutation.shareLink");
}

export function parseSharedLink(value: unknown): SharedLinkResult {
  const body = closed(value, "shared link response", ["shareLink", "preview"]);
  const parsed = shareLink(body["shareLink"], "shared link response.shareLink");
  if ((parsed.status === "active") !== (body["preview"] !== undefined)) throw new Error("shared link response preview is incoherent.");
  return { shareLink: parsed, ...(body["preview"] === undefined ? {} : { preview: body["preview"] }) };
}

async function responseJson(response: Response): Promise<unknown> {
  try { return await response.json(); } catch { return undefined; }
}

async function requestJson(path: string, init?: RequestInit): Promise<unknown> {
  const response = await fetch(path, {
    cache: "no-store",
    credentials: "same-origin",
    ...init,
    headers: init?.body === undefined ? init?.headers : { "content-type": "application/json", ...init.headers },
  });
  const body = await responseJson(response);
  if (!response.ok) {
    const rejection = typeof body === "object" && body !== null && !Array.isArray(body) ? (body as Record<string, unknown>)["rejection"] : undefined;
    const message = typeof rejection === "object" && rejection !== null && !Array.isArray(rejection) ? (rejection as Record<string, unknown>)["message"] : undefined;
    throw new Error(typeof message === "string" ? message : "Share-link request failed.");
  }
  return body;
}

export async function loadProjectShareLinks(projectId: string): Promise<ProjectShareLink[]> {
  return parseProjectShareLinks(await requestJson(`/api/projects/${encodeURIComponent(projectId)}/share-links`));
}

export async function createProjectShareLink(projectId: string, input: { target: CreateProjectShareTarget; expiresAt: string; idempotencyKey: string }): Promise<ProjectShareLink> {
  return parseMutation(await requestJson(`/api/projects/${encodeURIComponent(projectId)}/share-links`, {
    method: "POST",
    body: JSON.stringify({ ...input, audience: "project_members", capabilities: ["view"] }),
  }));
}

export async function revokeProjectShareLink(projectId: string, linkId: string, idempotencyKey: string): Promise<ProjectShareLink> {
  return parseMutation(await requestJson(`/api/projects/${encodeURIComponent(projectId)}/share-links/${encodeURIComponent(linkId)}/revoke`, {
    method: "POST",
    body: JSON.stringify({ expectedStatus: "active", idempotencyKey }),
  }));
}

export async function loadSharedLink(linkId: string): Promise<SharedLinkResult> {
  return parseSharedLink(await requestJson(`/api/share-links/${encodeURIComponent(linkId)}`));
}

function absoluteLink(path: string): string {
  return new URL(path, window.location.origin).href;
}

function targetDescription(target: ProjectShareLinkTarget): string {
  return target.kind === "artifact_revision"
    ? `${target.label} · revision v${target.revisionNumber}`
    : `${target.label} · Board ${target.boardId}`;
}

function statusLabel(status: ProjectShareLinkStatus): string {
  return status === "active" ? "Active" : status === "expired" ? "Expired" : "Revoked";
}

export function ShareLinksDrawer({ projectId, boardId, boardRevision, selected, canManage, onClose }: {
  projectId: string;
  boardId?: string;
  boardRevision?: number;
  selected?: Prototype;
  canManage: boolean;
  onClose(): void;
}) {
  const artifactTarget = selected?.artifactRevisionId === undefined ? undefined : {
    kind: "artifact_revision" as const,
    artifactId: selected.artifactId,
    revisionId: selected.artifactRevisionId,
  };
  const boardTarget = boardId === undefined || boardRevision === undefined ? undefined : {
    kind: "board_snapshot" as const,
    boardId,
    boardSequence: boardRevision,
  };
  const [links, setLinks] = useState<ProjectShareLink[]>();
  const [targetKind, setTargetKind] = useState<"artifact_revision" | "board_snapshot">(artifactTarget === undefined ? "board_snapshot" : "artifact_revision");
  const [expiryHours, setExpiryHours] = useState("168");
  const [busy, setBusy] = useState<"refresh" | "create" | "revoke" | undefined>("refresh");
  const [message, setMessage] = useState<string>();
  const [copiedId, setCopiedId] = useState<string>();
  const [revokeId, setRevokeId] = useState<string>();

  const [loadError, setLoadError] = useState<string>();
  const [reload, setReload] = useState(0);
  const refresh = () => {
    setBusy("refresh");
    setMessage(undefined);
    setLoadError(undefined);
    setReload((value) => value + 1);
  };

  useEffect(() => {
    let active = true;
    void loadProjectShareLinks(projectId).then((next) => {
      if (active) setLinks(next);
    }, (error: unknown) => {
      if (active) setLoadError(error instanceof Error ? error.message : "Share links could not be loaded.");
    }).finally(() => { if (active) setBusy(undefined); });
    return () => { active = false; };
  }, [projectId, reload]);

  const create = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canManage || busy !== undefined) return;
    const target = targetKind === "artifact_revision" ? artifactTarget : boardTarget;
    if (target === undefined) return;
    setBusy("create");
    setMessage(undefined);
    const expiresAt = new Date(Date.now() + Number(expiryHours) * 60 * 60 * 1_000).toISOString();
    void createProjectShareLink(projectId, { target, expiresAt, idempotencyKey: nextClientId("share-link") }).then((created) => {
      setLinks((current) => [created, ...(current ?? []).filter((candidate) => candidate.linkId !== created.linkId)]);
      setMessage("Secure read-only link created.");
    }, (error: unknown) => setMessage(error instanceof Error ? error.message : "Share link could not be created."))
      .finally(() => setBusy(undefined));
  };

  const copy = (link: ProjectShareLink) => {
    setMessage(undefined);
    if (navigator.clipboard === undefined) { setMessage("Clipboard access is unavailable. Open the link and copy it from the address bar."); return; }
    void navigator.clipboard.writeText(absoluteLink(link.path)).then(() => {
      setCopiedId(link.linkId);
      window.setTimeout(() => setCopiedId((current) => current === link.linkId ? undefined : current), 1_600);
    }, () => setMessage("The link could not be copied."));
  };

  const canRevoke = (link: ProjectShareLink) => canManage && link.status === "active";
  const revoke = (link: ProjectShareLink) => {
    if (!canRevoke(link) || busy !== undefined) return;
    setBusy("revoke");
    setMessage(undefined);
    void revokeProjectShareLink(projectId, link.linkId, nextClientId("share-revoke")).then((revoked) => {
      setLinks((current) => current?.map((candidate) => candidate.linkId === revoked.linkId ? revoked : candidate));
      setRevokeId(undefined);
      setMessage("Link revoked. The pinned source remains unchanged.");
    }, (error: unknown) => setMessage(error instanceof Error ? error.message : "Share link could not be revoked."))
      .finally(() => setBusy(undefined));
  };

  const unavailable = links === undefined && loadError !== undefined;
  const linkCount = links === undefined
    ? (unavailable ? "Unavailable" : "Loading…")
    : `${links.length} ${loadError === undefined ? "total" : "shown"}`;
  return <aside className="share-links-drawer" aria-label="Secure share links">
    <header><div><span><Share2 size={17} /></span><div><strong>Share</strong><small>Authenticated, revision-pinned, read only</small></div></div><button type="button" onClick={onClose} aria-label="Close share links"><X size={16} /></button></header>
    <div className="share-links-body">
      {canManage ? <form className="share-link-create" onSubmit={create}>
        <header><div><strong>Create secure link</strong><small>Audience and capabilities are fixed before creation.</small></div><LockKeyhole size={16} /></header>
        <fieldset><legend>Target</legend>
          <label className={artifactTarget === undefined ? "disabled" : ""}><input type="radio" name="share-target" checked={targetKind === "artifact_revision"} disabled={artifactTarget === undefined} onChange={() => setTargetKind("artifact_revision")} /><span><strong>Selected revision</strong><small>{artifactTarget === undefined ? "Select a saved surface" : `${selected?.title} · ${artifactTarget.revisionId}`}</small></span></label>
          <label className={boardTarget === undefined ? "disabled" : ""}><input type="radio" name="share-target" checked={targetKind === "board_snapshot"} disabled={boardTarget === undefined} onChange={() => setTargetKind("board_snapshot")} /><span><strong>Canvas snapshot</strong><small>{boardTarget === undefined ? "Canvas is not persisted yet" : `${boardTarget.boardId} · revision ${boardTarget.boardSequence}`}</small></span></label>
        </fieldset>
        <div className="share-link-policy"><span><ShieldCheck size={14} />Project members</span><span><LockKeyhole size={14} />View only</span><label><Clock3 size={14} /><select name="share-link-expiry" value={expiryHours} onChange={(event) => setExpiryHours(event.target.value)} aria-label="Share link expiry"><option value="24">24 hours</option><option value="168">7 days</option><option value="720">30 days</option><option value="2160">90 days</option></select></label></div>
        <button type="submit" disabled={busy !== undefined || (targetKind === "artifact_revision" ? artifactTarget : boardTarget) === undefined}>{busy === "create" ? <LoaderCircle size={14} className="spin" aria-hidden="true" /> : <Link2 size={14} aria-hidden="true" />}Create link</button>
      </form> : <div className="share-link-readonly"><ShieldCheck size={16} aria-hidden="true" /><div><strong>Read-only link directory</strong><small>Your role can open active links but cannot create or revoke them.</small></div></div>}
      <section className="share-link-list"><header><div><strong>Links</strong><small>{linkCount}</small></div><button type="button" disabled={busy !== undefined} onClick={refresh} aria-label="Refresh share links">{busy === "refresh" ? <LoaderCircle size={14} className="spin" aria-hidden="true" /> : <RefreshCw size={14} aria-hidden="true" />}</button></header>
        {unavailable ? <div className="share-links-empty"><Link2 size={20} aria-hidden="true" /><strong>Share links could not be loaded.</strong></div>
          : links === undefined ? <div className="share-links-loading"><LoaderCircle size={18} className="spin" aria-hidden="true" /><span>Loading secure links…</span></div> : links.length === 0 ? <div className="share-links-empty"><Link2 size={20} aria-hidden="true" /><strong>No links yet</strong><span>Create a revision-pinned view when a reviewer needs it.</span></div> : links.map((link) => <article className={`share-link-card ${link.status}`} key={link.linkId}>
          <header><span className={`share-status ${link.status}`}><i />{statusLabel(link.status)}</span><time dateTime={link.expiresAt}>{link.status === "revoked" ? `Revoked ${SHARE_DATE_TIME_FORMATTER.format(new Date(link.revokedAt!))}` : `Expires ${SHARE_DATE_TIME_FORMATTER.format(new Date(link.expiresAt))}`}</time></header>
          <div><strong>{targetDescription(link.target)}</strong><small>Created by {link.createdBy.displayName} · {SHARE_DATE_TIME_FORMATTER.format(new Date(link.createdAt))}</small></div>
          <dl><div><dt>Audience</dt><dd>Project members</dd></div><div><dt>Capability</dt><dd>View only</dd></div></dl>
          {canRevoke(link) && revokeId === link.linkId ? <div className="share-revoke-confirm">
            <strong>Revoke this link?</strong>
            <p>Existing copies stop working. The pinned source is not deleted.</p>
            <div>
              <button type="button" disabled={busy === "revoke"} onClick={() => setRevokeId(undefined)}>Cancel</button>
              <button type="button" disabled={busy !== undefined} onClick={() => revoke(link)}>
                {busy === "revoke" ? <LoaderCircle size={13} className="spin" aria-hidden="true" /> : <Trash2 size={13} aria-hidden="true" />}Revoke
              </button>
            </div>
          </div> : <footer>
            <button type="button" disabled={link.status !== "active"} onClick={() => copy(link)}>{copiedId === link.linkId ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}{copiedId === link.linkId ? "Copied" : "Copy"}</button>
            <a {...(link.status === "active"
              ? { href: link.path, target: "_blank", rel: "noopener noreferrer" }
              : { role: "link", "aria-disabled": true })}>
              <ExternalLink size={13} aria-hidden="true" />Open
            </a>
            {canRevoke(link) ? <button type="button" disabled={busy === "revoke"} onClick={() => setRevokeId(link.linkId)}><Trash2 size={13} aria-hidden="true" />Revoke</button> : null}
          </footer>}
        </article>)}
      </section>
    </div>
    <footer>
      <span>Links never grant edit access and never bypass Project membership.</span>
      {loadError === undefined ? null : <div className="directory-retry">
        <p role="alert">{loadError}</p>
        <button type="button" disabled={busy !== undefined} onClick={refresh} aria-label="Retry loading share links">Retry</button>
      </div>}
      {message === undefined ? null : <p role="status">{message}</p>}
    </footer>
  </aside>;
}

function sharedPreview(value: SharedLinkResult): { kind: "artifact_revision"; prototype: Prototype } | { kind: "board_snapshot"; snapshot: WorkspaceSnapshot } | undefined {
  if (value.preview === undefined) return undefined;
  const preview = closed(value.preview, "shared link preview", ["kind", "artifact", "revision", "workspace"]);
  if (preview["kind"] === "artifact_revision") {
    if (preview["workspace"] !== undefined) throw new Error("shared link preview mixes target kinds.");
    const artifact = object(preview["artifact"], "shared link preview.artifact");
    if (artifact["projectId"] !== value.shareLink.projectId) throw new Error("shared link preview escaped its Project.");
    return { kind: "artifact_revision", prototype: prototypeFromRevisionResponse(preview["revision"]) };
  }
  if (preview["kind"] !== "board_snapshot" || preview["artifact"] !== undefined || preview["revision"] !== undefined) throw new Error("shared link preview.kind is invalid.");
  return { kind: "board_snapshot", snapshot: workspaceSnapshotFromBody(preview["workspace"], value.shareLink.projectId) };
}

export function SharedLinkPage({ linkId, user, onSignOut }: { linkId: string; user: AuthUser; onSignOut(): Promise<void> }) {
  const [result, setResult] = useState<SharedLinkResult>();
  const [error, setError] = useState<string>();
  const [reload, setReload] = useState(0);
  const [nativePreview, setNativePreview] = useState<NativePrototype>();

  useEffect(() => {
    let active = true;
    void loadSharedLink(linkId).then((next) => { if (active) setResult(next); }, (failure: unknown) => {
      if (active) setError(failure instanceof Error ? failure.message : "Shared view could not be loaded.");
    });
    return () => { active = false; };
  }, [linkId, reload]);

  const preview = useMemo(() => result === undefined ? undefined : sharedPreview(result), [result]);
  const nativePort = useMemo(() => result === undefined ? undefined : createNativeArtifactHttpPort(result.shareLink.projectId, "shared-readonly"), [result]);
  const canvasState = useMemo(() => preview?.kind === "board_snapshot" ? createInitialWorkspaceState(preview.snapshot) : undefined, [preview]);
  const artifactPreview = useMemo(() => {
    if (preview?.kind !== "artifact_revision") return undefined;
    try {
      if (isNativePrototype(preview.prototype)) return {};
      if (isHtmlPrototype(preview.prototype)) {
        const document = prototypeDocumentForContext(preview.prototype);
        if (document.kind === "html") return { document };
      }
      return { html: prototypePreviewHtml(preview.prototype) };
    } catch (failure) { return { error: failure instanceof Error ? failure.message : "This shared App could not be prepared." }; }
  }, [preview]);

  return <main className="shared-view-shell">
    <header className="shared-view-header"><div className="shared-view-brand"><span><Share2 size={17} /></span><div><small>Canvas / secure shared view</small><strong>{result?.shareLink.target.label ?? "Opening shared view"}</strong></div></div><div className="shared-view-account"><span>{user.displayName}</span><small>{user.email}</small><button type="button" onClick={() => void onSignOut()} aria-label="Sign out"><LogOut size={15} /></button></div></header>
    {error !== undefined ? <section className="shared-view-state error"><LockKeyhole size={24} /><h1>Shared view unavailable</h1><p>{error}</p><button type="button" onClick={() => { setResult(undefined); setError(undefined); setReload((value) => value + 1); }}><RefreshCw size={14} />Try again</button></section>
      : result === undefined ? <section className="shared-view-state"><LoaderCircle size={24} className="spin" aria-hidden="true" /><h1>Opening pinned revision</h1><p>Checking Project membership and link status…</p></section>
        : result.shareLink.status !== "active" ? <section className="shared-view-state"><LockKeyhole size={24} /><h1>Link {result.shareLink.status}</h1><p>{result.shareLink.status === "expired" ? `This link expired ${SHARE_DATE_TIME_FORMATTER.format(new Date(result.shareLink.expiresAt))}.` : `This link was revoked ${SHARE_DATE_TIME_FORMATTER.format(new Date(result.shareLink.revokedAt!))}.`}</p><span>The source remains in Canvas; ask an owner or editor for a new link.</span></section>
          : preview === undefined ? <section className="shared-view-state error"><LockKeyhole size={24} /><h1>Pinned target unavailable</h1><p>The immutable target could not be rendered.</p></section>
            : <section className={`shared-preview ${preview.kind}`}>
              <aside className="shared-preview-meta"><div><span className="share-status active"><i />Active</span><strong>{targetDescription(result.shareLink.target)}</strong></div><dl><div><dt>Audience</dt><dd>Project members</dd></div><div><dt>Capability</dt><dd>View only</dd></div><div><dt>Expires</dt><dd>{SHARE_DATE_TIME_FORMATTER.format(new Date(result.shareLink.expiresAt))}</dd></div></dl><p><ShieldCheck size={13} />Pinned content cannot be edited from this view.</p></aside>
              {preview.kind === "artifact_revision" ? isNativePrototype(preview.prototype) && nativePort !== undefined ? <NativeArtifactPreview prototype={preview.prototype} port={nativePort} /> : artifactPreview?.error !== undefined ? <p className="preview-error" role="alert">{artifactPreview.error}</p>
                : artifactPreview?.document !== undefined ? <HtmlAppFrame document={artifactPreview.document} title={`${preview.prototype.title} shared preview`} />
                  : <iframe title={`${preview.prototype.title} shared preview`} sandbox="allow-scripts" referrerPolicy="no-referrer" srcDoc={artifactPreview?.html} />
                : canvasState === undefined ? null : <div className="shared-canvas"><InfiniteCanvas state={canvasState} dispatch={() => undefined} readOnly onOpenNative={prototype => { if (isNativePrototype(prototype)) setNativePreview(prototype); }} onToggleFrame={() => undefined} onBookmarkFrame={() => undefined} onMoveFrame={() => undefined} /></div>}
            </section>}
    {nativePreview === undefined || nativePort === undefined ? null : <section className="native-artifact-host" role="dialog" aria-modal="true" aria-label="Saved native version preview"><header className="native-artifact-host__toolbar"><strong>{nativePreview.title} · v{nativePreview.version}</strong><button type="button" onClick={() => setNativePreview(undefined)}>Close preview</button></header><NativeArtifactPreview prototype={nativePreview} port={nativePort} /></section>}
    <footer className="shared-view-footer"><span><ShieldCheck size={12} />Authenticated Project-member access</span><span><Clock3 size={12} />Revision pinned</span><a href="/"><ArrowUpRight size={12} />Open Canvas</a></footer>
  </main>;
}
