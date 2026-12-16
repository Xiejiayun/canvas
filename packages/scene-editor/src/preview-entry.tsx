import React, { useEffect, useMemo, useRef, useState } from 'react';
import { validateDocument, valuesEqual, verifyAssetBytes, type AnySavedView, type SceneDocument } from '@societas/scene-core';
import { SceneViewport } from './viewport.js';
import type { ReadSceneResource } from './host.js';
import './canvas-host.css';

const errorOf = (value: unknown) => value instanceof Error ? value : new Error(String(value));

export interface ScenePreviewProps {
  content: SceneDocument;
  revisionId: string;
  placementId: string;
  resolveResource: ReadSceneResource;
  onError?(error: Error): void;
}

function listSavedViews(content: unknown): Array<[string, AnySavedView]> {
  if (!content || typeof content !== 'object' || !('scene' in content)) return [];
  const scene = (content as { scene?: unknown }).scene;
  if (!scene || typeof scene !== 'object' || !('views' in scene)) return [];
  const views = (scene as { views?: unknown }).views;
  if (!views || typeof views !== 'object' || Array.isArray(views)) return [];
  const entries = Object.entries(views as Record<string, AnySavedView>).filter(
    (entry): entry is [string, AnySavedView] => Boolean(entry[1] && typeof entry[1] === 'object' && typeof entry[1].name === 'string'),
  );
  // Keep 'default' first when present so initial camera matches the first pill.
  entries.sort(([a], [b]) => (a === 'default' ? -1 : b === 'default' ? 1 : 0));
  return entries;
}

/** Lightweight read-only 3D preview without interactive editor panels, draft codecs, or example bundles. */
export function ScenePreview(props: ScenePreviewProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewportRef = useRef<SceneViewport | null>(null);
  const currentProps = useRef(props);
  currentProps.current = props;
  const savedDocRef = useRef<SceneDocument | null>(null);
  const rawContentRef = useRef<SceneDocument | null>(null);
  const loadSeqRef = useRef(0);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState('');
  const savedViews = useMemo(() => listSavedViews(props.content), [props.content]);
  const defaultViewId = savedViews[0]?.[0] ?? 'default';
  const [activeViewId, setActiveViewId] = useState<string>(defaultViewId);

  useEffect(() => {
    setActiveViewId(current => (savedViews.some(([id]) => id === current) ? current : defaultViewId));
  }, [savedViews, defaultViewId]);

  useEffect(() => {
    const container = hostRef.current;
    if (!container) return;
    let closed = false;
    setReady(false);
    setError('');
    savedDocRef.current = null;
    rawContentRef.current = null;
    const fail = (reason: unknown) => {
      const err = errorOf(reason);
      if (!closed) setError(err.message);
      currentProps.current.onError?.(err);
    };
    let viewport: SceneViewport | undefined;
    try {
      const initialContent = currentProps.current.content;
      const saved = structuredClone(validateDocument(initialContent));
      savedDocRef.current = saved;
      rawContentRef.current = initialContent;
      viewport = new SceneViewport(
        container,
        async hash => {
          const activeDoc = savedDocRef.current ?? saved;
          const asset = Object.values(activeDoc.scene.assets).find(candidate => candidate.sha256 === hash);
          if (!asset?.blob) throw new Error('已保存场景的模型资源缺少引用');
          const bytes = await currentProps.current.resolveResource(asset.blob);
          await verifyAssetBytes(asset, bytes);
          return bytes;
        },
        { select() {}, transform() {}, error: fail },
        true,
      );
      viewportRef.current = viewport;
      const seq = ++loadSeqRef.current;
      const initialViews = listSavedViews(saved);
      setActiveViewId(initialViews[0]?.[0] ?? 'default');
      void viewport.setDocument(saved).then(() => viewport!.ready()).then(() => {
        if (!closed && loadSeqRef.current === seq) setReady(true);
      }).catch(reason => {
        if (!closed && loadSeqRef.current === seq) fail(reason);
      });
    } catch (reason) {
      fail(reason);
    }
    return () => {
      closed = true;
      loadSeqRef.current++;
      if (viewportRef.current === viewport) viewportRef.current = null;
      savedDocRef.current = null;
      rawContentRef.current = null;
      viewport?.dispose();
    };
  }, [props.revisionId, props.placementId]);

  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    if (rawContentRef.current === props.content) return;
    if (savedDocRef.current && valuesEqual(savedDocRef.current, props.content)) {
      rawContentRef.current = props.content;
      return;
    }
    let cancelled = false;
    const fail = (reason: unknown) => {
      const err = errorOf(reason);
      if (!cancelled) setError(err.message);
      currentProps.current.onError?.(err);
    };
    try {
      const nextSaved = structuredClone(validateDocument(props.content));
      savedDocRef.current = nextSaved;
      rawContentRef.current = props.content;
      setError('');
      setReady(false);
      const seq = ++loadSeqRef.current;
      void viewport.setDocument(nextSaved).then(() => viewport.ready()).then(() => {
        if (!cancelled && loadSeqRef.current === seq) {
          const views = listSavedViews(nextSaved);
          const nextDefault = views[0]?.[0] ?? 'default';
          setActiveViewId(prev => {
            const targetId = views.some(([id]) => id === prev) ? prev : nextDefault;
            const view = nextSaved.scene.views[targetId];
            if (view) viewport.setCamera(view);
            return targetId;
          });
          setReady(true);
        }
      }).catch(reason => {
        if (!cancelled && loadSeqRef.current === seq) fail(reason);
      });
    } catch (reason) {
      fail(reason);
    }
    return () => {
      cancelled = true;
    };
  }, [props.content]);

  const selectView = (viewId: string, view: AnySavedView) => {
    setActiveViewId(viewId);
    viewportRef.current?.setCamera(view);
  };

  return (
    <div
      className="canvas-scene-editor nodrag nopan nowheel canvas-scene-preview"
      style={{ position: 'relative', width: '100%', height: '100%', minHeight: 240 }}
      data-scene-placement-id={props.placementId}
      data-revision-id={props.revisionId}
      onWheel={event => event.stopPropagation()}
    >
      <div ref={hostRef} style={{ width: '100%', height: '100%' }} />
      {savedViews.length > 1 && !error && (
        <div
          className="canvas-scene-preview__views"
          role="toolbar"
          aria-label="保存的视角"
          onPointerDown={event => event.stopPropagation()}
        >
          {savedViews.map(([id, view]) => (
            <button
              key={id}
              type="button"
              className="canvas-scene-preview__view-btn"
              aria-pressed={activeViewId === id}
              onClick={() => selectView(id, view)}
            >
              {view.name}
            </button>
          ))}
        </div>
      )}
      {error && <div role="alert" className="scene-host-error">{error}</div>}
      {!ready && !error && <div role="status" className="canvas-scene-preview__status">正在载入 Scene…</div>}
    </div>
  );
}
