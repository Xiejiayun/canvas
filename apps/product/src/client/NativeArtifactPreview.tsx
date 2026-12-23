import { memo, Suspense, useCallback, useId, useRef } from "react";
import { recoverableLazy } from "./recoverable-lazy";
import { artifactCountLabel, type NativePrototype, type UnsupportedPrototype } from "./model";
import type { NativeArtifactPort } from "./native-artifact-api";
import type { ArtifactResourceRef } from "@societas/blob-store-contracts";
import { useNativeThumbnail } from "./native-thumbnail-context";
import "./native-artifact-host.css";

const PosterPreview = recoverableLazy(async () => ({ default: (await import("@societas/poster-editor/preview")).PosterPreview }), { title: "海报预览" });
const ScenePreview = recoverableLazy(async () => ({ default: (await import("@societas/scene-editor/preview")).ScenePreview }), { title: "场景预览" });

function nativeCardCaption(prototype: NativePrototype | UnsupportedPrototype): string {
  if (prototype.kind === "unsupported") return `Unsupported ${prototype.document.kind} · schema ${prototype.document.schemaVersion}`;
  if (prototype.kind === "scene") return `${artifactCountLabel(Object.keys(prototype.document.content.scene.nodes).length, "object")} · v${prototype.version}`;
  const { pageOrder, elements } = prototype.document.content.scene;
  return `${artifactCountLabel(pageOrder.length, "page")} · ${artifactCountLabel(Object.keys(elements).length, "layer")} · v${prototype.version}`;
}

/** Ordinary nodes show a saved bitmap; no inactive Scene owns a WebGL context. */
export const NativeArtifactCard = memo(function NativeArtifactCard({ prototype, onOpen }: { prototype: NativePrototype | UnsupportedPrototype; onOpen?(): void }) {
  const { element, state, retry, rejectImage } = useNativeThumbnail(prototype.kind === "unsupported" ? undefined : prototype);
  const noticeId = useId();
  const openButton = useRef<HTMLButtonElement>(null);
  const returnFocusOnRetryRemoval = useCallback((button: HTMLButtonElement | null) => {
    if (!button) return;
    return () => {
      if (button === document.activeElement) openButton.current?.focus({ preventScroll: true });
    };
  }, []);
  const retrying = state.retry && (state.status === "queued" || state.status === "rendering");
  const notice = state.status === "error"
    ? state.retry ? "Preview still unavailable. Save changes before reloading." : "Preview unavailable."
    : retrying ? "Rebuilding preview…" : undefined;
  return <div ref={element} className={`native-artifact-card nodrag${state.url ? " has-snapshot" : notice ? " has-preview-notice" : ""}`} style={{ width: prototype.width, height: prototype.height }}>
    {state.url === undefined ? (
      <span className="native-artifact-card__symbol" aria-hidden="true">{prototype.kind === "scene" ? "◇" : prototype.kind === "poster" ? "▤" : "?"}</span>
    ) : (
      <img className="native-artifact-card__snapshot" src={state.url} alt={`${prototype.title} · v${prototype.version} saved preview`} data-revision-id={prototype.artifactRevisionId} onError={rejectImage} />
    )}
    <div className={state.url === undefined ? "native-artifact-card__caption" : "native-artifact-card__floating-actions"}>
      {state.url === undefined && <>
        <strong>{prototype.title}</strong>
        <p>{nativeCardCaption(prototype)}</p>
      </>}
      {prototype.kind === "unsupported" ? <small>The original document is preserved read only.</small> : <button ref={openButton} type="button" disabled={onOpen === undefined} onClick={event => { event.stopPropagation(); onOpen?.(); }}>Open {prototype.kind === "poster" ? "Poster" : "Scene"}</button>}
      {notice && <>
        <p id={noticeId} role="status">{notice}</p>
        <button ref={returnFocusOnRetryRemoval} type="button" className="native-artifact-card__retry" aria-describedby={noticeId} aria-disabled={retrying}
          onDoubleClick={event => event.stopPropagation()} onClick={event => { event.stopPropagation(); if (!retrying) retry(); }}>
          {retrying ? "Retrying…" : "Retry preview"}
        </button>
      </>}
    </div>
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
