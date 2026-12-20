import { memo, Suspense, useCallback } from "react";
import { recoverableLazy } from "./recoverable-lazy";
import type { NativePrototype, UnsupportedPrototype } from "./model";
import type { NativeArtifactPort } from "./native-artifact-api";
import type { ArtifactResourceRef } from "@societas/blob-store-contracts";
import { useNativeThumbnail } from "./native-thumbnail-context";
import "./native-artifact-host.css";

const PosterPreview = recoverableLazy(async () => ({ default: (await import("@societas/poster-editor/preview")).PosterPreview }), { title: "海报预览" });
const ScenePreview = recoverableLazy(async () => ({ default: (await import("@societas/scene-editor/preview")).ScenePreview }), { title: "场景预览" });
/** Ordinary nodes show a saved bitmap; no inactive Scene owns a WebGL context. */
export const NativeArtifactCard = memo(function NativeArtifactCard({ prototype, onOpen }: { prototype: NativePrototype | UnsupportedPrototype; onOpen?(): void }) {
  const { element, state, retry, rejectImage } = useNativeThumbnail(prototype.kind === "unsupported" ? undefined : prototype);
  return <div ref={element} className={`native-artifact-card nodrag${state.url === undefined ? "" : " has-snapshot"}`} style={{ width: prototype.width, height: prototype.height }}>
    {state.url === undefined ? <>
      <span className="native-artifact-card__symbol" aria-hidden="true">{prototype.kind === "scene" ? "◇" : prototype.kind === "poster" ? "▤" : "?"}</span>
      <div className="native-artifact-card__caption"><strong>{prototype.title}</strong><p>{prototype.kind === "scene" ? `${Object.keys(prototype.document.content.scene.nodes).length} objects · v${prototype.version}` : prototype.kind === "poster" ? `${prototype.document.content.scene.pageOrder.length} pages · ${Object.keys(prototype.document.content.scene.elements).length} layers · v${prototype.version}` : `Unsupported ${prototype.document.kind} · schema ${prototype.document.schemaVersion}`}</p>
      {prototype.kind === "unsupported" ? <small>The original document is preserved read only.</small> : <button type="button" disabled={onOpen === undefined} onClick={event => { event.stopPropagation(); onOpen?.(); }}>Open {prototype.kind === "poster" ? "Poster" : "Scene"}</button>}
      {state.status === "error" ? <button type="button" className="native-artifact-card__retry" title={state.message} onClick={event => { event.stopPropagation(); retry(); }}>Retry preview</button> : null}</div>
    </> : <>
      <img className="native-artifact-card__snapshot" src={state.url} alt={`${prototype.title} · v${prototype.version} saved preview`} data-revision-id={prototype.artifactRevisionId} onError={rejectImage} />
      {prototype.kind === "unsupported" ? null : <div className="native-artifact-card__floating-actions">
        <button type="button" disabled={onOpen === undefined} onClick={event => { event.stopPropagation(); onOpen?.(); }}>Open {prototype.kind === "poster" ? "Poster" : "Scene"}</button>
      </div>}
    </>}
  </div>;
});
/** Used only for the one requested preview, never for every Board node. */
export const NativeArtifactPreview = memo(function NativeArtifactPreview({ prototype, port }: { prototype: NativePrototype; port: NativeArtifactPort }) {
  const resolveResource = useCallback((reference: ArtifactResourceRef): Promise<Uint8Array> => {
    if (prototype.artifactRevisionId === undefined) return Promise.reject(new Error("Preview requires an immutable revision."));
    return port.read(reference, { kind: "revision", artifactId: prototype.artifactId, revisionId: prototype.artifactRevisionId });
  }, [port, prototype.artifactId, prototype.artifactRevisionId]);
  if (prototype.artifactRevisionId === undefined) return <div className="native-artifact-preview-status native-artifact-preview-status--error" role="alert"><strong>Preview unavailable</strong><p>Preview requires a saved version.</p></div>;
  return <Suspense fallback={<div className="native-artifact-preview-status" role="status"><p>Loading saved version…</p></div>}>{prototype.kind === "poster" ? <PosterPreview content={prototype.document.content} revisionId={prototype.artifactRevisionId} placementId={prototype.id} resolveResource={resolveResource} width={Math.min(prototype.width, 1200)} /> : <ScenePreview content={prototype.document.content} revisionId={prototype.artifactRevisionId} placementId={prototype.id} resolveResource={resolveResource} />}</Suspense>;
});
