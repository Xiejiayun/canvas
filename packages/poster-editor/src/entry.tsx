import React, { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { hydratePosterContent, type PosterContent, type ReadPosterResource, type StorePosterResource } from '@societas/poster-core';
import { Editor } from './editor.js';
import { PosterSession } from './session.js';
import { decodeDraft, MAX_DRAFT_BYTES } from './draft-codec.js';
import { validateFontSources } from './v4-text-resources.js';
import { releaseUnusedPageResources, validateAssets } from './page-resources.js';
import { bytesBase64 } from './builtin-assets.js';
import { PosterPreview, type PosterPreviewProps } from './preview-entry.js';
import { projectDraftContent, readResourcesFromDraft, resourceKey } from './draft-projection.js';
import type { PosterChangeContext, PosterDraftContext, PosterDownload, PosterEditorDraft, PosterEditorHost, StoredDraft } from './host.js';
import './styles.css';
import './studio.css';
import './canvas-host.css';

export interface PosterEditorProps {
  content: PosterContent;
  revisionId: string;
  placementId: string;
  title?: string;
  readOnly?: boolean;
  /** Only the focused placement receives editing commands. Defaults to true. */
  active?: boolean;
  /** False when the host supplies Save; keyboard and ref saves remain available. */
  showSaveAction?: boolean;
  initialDraft?: PosterEditorDraft | null;
  resolveResource: ReadPosterResource;
  stageResource: StorePosterResource;
  onSave(content: PosterContent, context: PosterChangeContext): Promise<{revisionId: string}>;
  /** Always persist context.draft; content is null until all resources have references. */
  onDraftChange(content: PosterContent | null, context: PosterDraftContext): Promise<void> | void;
  onDirtyChange?(dirty: boolean): void;
  onSelectionChange?(selection: {pageId: string; layerIds: string[]}): void;
  onComment?(selection: {pageId: string; layerIds: string[]; revisionId: string}): Promise<void>;
  download?(file: PosterDownload): Promise<void>;
  onError?(error: Error): void;
}
export interface PosterEditorHandle {
  save(): Promise<void>;
  flushDraft(): Promise<void>;
  /** Synchronous escape path for host pagehide/unload; persist before closing. */
  captureDraft(): PosterEditorDraft | null;
  /** A composing or uncommitted rich-text/path transaction must finish first. */
  canClose(): boolean;
}
function errorOf(reason: unknown): Error { return reason instanceof Error ? reason : new Error(String(reason)); }
function envelope(placementId: string, value: {baseRevisionId: string; editSequence: number; format: string; bytes: Uint8Array}): PosterEditorDraft {
  return {format: 'canvas-poster-editor-draft/1', placementId, baseRevisionId: value.baseRevisionId, editSequence: value.editSequence, encoding: value.format, bytesBase64: bytesBase64(value.bytes)};
}
const ASCII_WS_RE = /[\t\n\f\r ]/;
const STRICT_BASE64_RE = /^[A-Za-z0-9+/]*={0,2}$/;
function decodeBase64ArrayBuffer(b64: string): ArrayBuffer {
  const maybeFromBase64 = (Uint8Array as Uint8ArrayConstructor & {
    fromBase64?: (input: string, options?: { alphabet?: 'base64'; lastChunkHandling?: 'loose' | 'strict' }) => Uint8Array<ArrayBuffer>;
  }).fromBase64;
  if (typeof maybeFromBase64 === 'function') {
    if (ASCII_WS_RE.test(b64)) throw new SyntaxError('Invalid base64 whitespace');
    return maybeFromBase64(b64, { alphabet: 'base64', lastChunkHandling: 'loose' }).buffer;
  }
  if (!STRICT_BASE64_RE.test(b64)) throw new SyntaxError('Invalid base64');
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out.buffer;
}
function readEnvelope(value: PosterEditorDraft, placementId: string): StoredDraft {
  if (value.format !== 'canvas-poster-editor-draft/1' || value.placementId !== placementId || typeof value.baseRevisionId !== 'string' || !value.baseRevisionId
    || !Number.isSafeInteger(value.editSequence) || value.editSequence < 0 || typeof value.bytesBase64 !== 'string'
    || value.bytesBase64.length > Math.ceil(MAX_DRAFT_BYTES / 3) * 4 || value.bytesBase64.length % 4 !== 0) {
    throw new Error('Canvas 海报草稿封装无效，原始数据仍由宿主保留。');
  }
  try {
    return {baseRevisionId: value.baseRevisionId, editSequence: value.editSequence, format: value.encoding, bytes: decodeBase64ArrayBuffer(value.bytesBase64), state: {}};
  } catch {
    throw new Error('Canvas 海报草稿封装无效，原始数据仍由宿主保留。');
  }
}
async function browserDownload(file: PosterDownload): Promise<void> {
  const url = URL.createObjectURL(new Blob([file.bytes], {type: file.contentType}));
  try {
    const anchor = document.createElement('a'); anchor.href = url; anchor.download = file.filename; anchor.style.display = 'none';
    document.body.append(anchor); anchor.click(); anchor.remove();
    // Let the browser consume the download before revoking its resource.
    await new Promise<void>(resolve => setTimeout(resolve, 1000));
  } finally { URL.revokeObjectURL(url); }
}

/** Ordinary React component: Canvas owns its root, authorized ports and revision CAS. */
export const PosterEditor = forwardRef<PosterEditorHandle, PosterEditorProps>(function PosterEditor(props, ref) {
  const root = useRef<HTMLDivElement>(null), currentProps = useRef(props); currentProps.current = props;
  const [loaded, setLoaded] = useState<{placementId: string; session: PosterSession; host: PosterEditorHost; signal: AbortSignal; recoveryEnvelopeFailed: boolean} | null>(null);
  const [error, setError] = useState('');
  const sessionRef = useRef<{placementId: string; session: PosterSession} | null>(null);
  const unreadEnvelope = useRef(false);
  useImperativeHandle(ref, () => ({
    save: async () => { if (sessionRef.current?.placementId !== props.placementId) throw new Error('海报尚未载入'); await sessionRef.current.session.save(); },
    flushDraft: async () => { if (sessionRef.current?.placementId === props.placementId) await sessionRef.current.session.flushDraft(); },
    captureDraft: () => {
      if (unreadEnvelope.current) throw new Error('原草稿封装无法读取，宿主必须保留原始快照。');
      if (sessionRef.current?.placementId === props.placementId) return envelope(props.placementId, sessionRef.current.session.captureDraft());
      // Loading is not a new edit: preserve the original envelope until restore completes.
      return props.initialDraft ? {...props.initialDraft} : null;
    },
    canClose: () => sessionRef.current?.placementId !== props.placementId || (!sessionRef.current.session.pendingInput && !sessionRef.current.session.saving),
  }), [props.placementId, props.initialDraft]);

  useEffect(() => {
    const initial = currentProps.current, placementId = initial.placementId, controller = new AbortController();
    let session: PosterSession | undefined, unsubscribe: (() => void) | undefined, closed = false, initialized = false;
    const boundProps = () => currentProps.current.placementId === placementId ? currentProps.current : initial;
    const fail = (reason: unknown) => { const error = errorOf(reason); if (!closed) setError(error.message); boundProps().onError?.(error); };
    let draft: StoredDraft | null = null, recoveryEnvelopeFailed = false;
    let readLocalResources: ReadPosterResource | null = null;
    const resourceCache = new Map(Object.values(initial.content.resources).map(reference => [resourceKey(reference), {...reference}]));
    const host: PosterEditorHost = {
      resolveResource: reference => readLocalResources ? readLocalResources(reference) : boundProps().resolveResource(reference),
      stageResource: async request => {
        const key = `sha256:${request.sha256}:${request.resource.metadata.mediaType}:${request.bytes.length}`;
        const known = resourceCache.get(key); if (known) return {...known};
        const stored = await boundProps().stageResource(request); resourceCache.set(key, {...stored}); return stored;
      },
      saveContent: (content, context) => boundProps().onSave(content, {...context, placementId}),
      saveDraft: async captured => {
        if (recoveryEnvelopeFailed) throw new Error('原始草稿封装无法读取，宿主必须保留备份，不能覆盖。');
        const bytes = new Uint8Array(captured.bytes), isClear = captured.state.cleared === true;
        const content = isClear ? boundProps().content : await (async () => {
          if (captured.scene && captured.resources) {
            return projectDraftContent(captured.scene, captured.resources, resourceCache);
          }
          const decoded = decodeDraft(bytes);
          return projectDraftContent(decoded.state.scene, decoded.bytes, resourceCache);
        })();
        const sequence = captured.editSequence ?? 0;
        const snapshot = envelope(placementId, {baseRevisionId: captured.baseRevisionId, editSequence: sequence, format: captured.format, bytes});
        await boundProps().onDraftChange(content, {placementId, baseRevisionId: captured.baseRevisionId, editSequence: sequence, draft: snapshot, dirty: captured.state.dirty === true, resourceState: content ? 'complete' : 'local-only', ...(isClear ? {cleared: true} : {})});
        draft = { baseRevisionId: captured.baseRevisionId, format: captured.format, state: captured.state, editSequence: captured.editSequence, bytes: captured.bytes.slice(0) };
      },
      loadDraft: async () => draft,
      download: file => (boundProps().download ?? browserDownload)(file),
      eventRoot: () => root.current,
      ownsKeyboard: event => !closed && boundProps().active !== false && !!root.current?.contains(event.target as Node),
    };
    setError(''); setLoaded(null); unreadEnvelope.current = false;
    if (initial.initialDraft) {
      try { draft = readEnvelope(initial.initialDraft, placementId); }
      catch (reason) { recoveryEnvelopeFailed = true; unreadEnvelope.current = true; fail(reason); }
    }
    void (async () => {
      if (draft) {
        try { readLocalResources = await readResourcesFromDraft(initial.content, new Uint8Array(draft.bytes), reference => boundProps().resolveResource(reference)); }
        // A corrupt archive cannot supply fallback bytes. The session still reads
        // the original ZIP so its explicit recovery/export path remains available.
        catch (reason) { if (!closed) fail(reason); }
      }
      if (closed) return;
      const hydrated = await hydratePosterContent(initial.content, host.resolveResource, {validateFontSources, validateImages: validateAssets});
      if (closed) return;
      session = new PosterSession({host, scene: hydrated.scene, bytes: hydrated.assets, baseRevisionId: initial.revisionId,
        readOnly: initial.readOnly || recoveryEnvelopeFailed, validateAssets, validateFontSources, sourceIdentity: {documentId: placementId, documentType: 'canvas-poster/1'}});
      await session.whenReady();
      if (closed) return;
      if (draft && !recoveryEnvelopeFailed) try { await session.restoreDraft(); } catch (reason) { if (!closed) fail(reason); }
      if (closed) return;
      initialized = true; sessionRef.current = {placementId, session};
      unsubscribe = session.subscribe(() => boundProps().onDirtyChange?.(session!.dirty));
      boundProps().onDirtyChange?.(session.dirty);
      setLoaded({placementId, session, host, signal: controller.signal, recoveryEnvelopeFailed});
    })().catch(reason => {if (!closed) fail(reason);});
    return () => {
      closed = true; controller.abort(); unsubscribe?.();
      if (sessionRef.current?.session === session) sessionRef.current = null;
      // Capture before disposal. The immutable placement binding lets the host
      // journal the final draft even while another placement is being opened.
      if (session && initialized) {
        const closingSession = session;
        void closingSession.flushDraft().catch(fail).finally(() => { closingSession.dispose(); releaseUnusedPageResources(); });
      } else {
        session?.dispose();
        releaseUnusedPageResources();
      }
    };
  }, [props.placementId]);

  const visible = loaded?.placementId === props.placementId ? loaded : null;
  useEffect(() => {
    if (!visible || props.active === false) return;
    const container = root.current;
    if (!container || typeof document === 'undefined') return;
    const active = document.activeElement;
    if (active instanceof HTMLElement && (container.contains(active) || active.matches('input,textarea,select,[contenteditable=true]') || (active.tagName === 'BUTTON' && !active.closest('.native-artifact-host__toolbar')))) return;
    container.focus({preventScroll: true});
  }, [visible, props.active]);

  useEffect(() => {
    if (!loaded || loaded.placementId !== props.placementId) return;
    // A same-revision save acknowledgment is idempotent. A foreign revision
    // with local edits becomes an explicit conflict inside the session.
    void loaded.session.acceptContent(props.content, props.revisionId, props.readOnly || loaded.recoveryEnvelopeFailed).catch(reason => {
      const error = errorOf(reason); setError(error.message); props.onError?.(error);
    });
  }, [loaded, props.content, props.revisionId, props.readOnly, props.placementId]);
  return <div ref={root} className="canvas-poster-editor nodrag nopan nowheel" data-poster-placement-id={props.placementId}
    data-keyboard-owner={props.active === false ? undefined : 'poster'} data-editor-active={props.active !== false} tabIndex={0}
    onPointerDown={event => { if (!(event.target instanceof HTMLElement && event.target.closest('input,textarea,select,button,[contenteditable=true]'))) root.current?.focus({preventScroll: true}); event.stopPropagation(); }}
    onKeyDown={event => { if (props.active !== false && !(event.key === 'Escape' && !event.defaultPrevented)) event.stopPropagation(); }} onWheel={event => event.stopPropagation()}>
    {error && <div role="alert" className="poster-host-error">{error}</div>}
    {visible ? <Editor session={visible.session} host={visible.host} exportSignal={visible.signal} title={props.title ?? '海报'} active={props.active} showSaveAction={props.showSaveAction}
      onSelectionChange={props.onSelectionChange} onComment={props.onComment ? async (layerIds, requestedPage) => {
        const session = visible.session, pageId = requestedPage ?? session.scene.pageOrder[0];
        const saved = await session.prepareForAgent();
        await props.onComment?.({pageId, layerIds, revisionId: saved.revisionId});
      } : undefined}/>
      : !error && <div role="status" className="poster-host-loading">正在载入海报与原始素材…</div>}
  </div>;
});

export { PosterPreview, type PosterPreviewProps };
