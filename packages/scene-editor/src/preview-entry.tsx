import React, { useEffect, useRef, useState } from 'react';
import { validateDocument, verifyAssetBytes, type SceneDocument } from '@societas/scene-core';
import { SceneViewport } from './viewport.js';
import type { ReadSceneResource } from './host.js';

const errorOf = (value: unknown) => value instanceof Error ? value : new Error(String(value));

export interface ScenePreviewProps {
  content: SceneDocument;
  revisionId: string;
  placementId: string;
  resolveResource: ReadSceneResource;
  onError?(error: Error): void;
}

/** Lightweight read-only 3D preview without interactive editor panels, draft codecs, or example bundles. */
export function ScenePreview(props: ScenePreviewProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const currentProps = useRef(props);
  currentProps.current = props;
  const [ready, setReady] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const container = hostRef.current;
    if (!container) return;
    let closed = false;
    setReady(false);
    setError('');
    const fail = (reason: unknown) => {
      const err = errorOf(reason);
      if (!closed) setError(err.message);
      currentProps.current.onError?.(err);
    };
    let viewport: SceneViewport | undefined;
    try {
      const saved = structuredClone(validateDocument(props.content));
      viewport = new SceneViewport(
        container,
        async hash => {
          const asset = Object.values(saved.scene.assets).find(candidate => candidate.sha256 === hash);
          if (!asset?.blob) throw new Error('已保存场景的模型资源缺少引用');
          const bytes = await currentProps.current.resolveResource(asset.blob);
          await verifyAssetBytes(asset, bytes);
          return bytes;
        },
        { select() {}, transform() {}, error: fail },
        true,
      );
      void viewport.setDocument(saved).then(() => viewport!.ready()).then(() => {
        if (!closed) setReady(true);
      }).catch(fail);
    } catch (reason) {
      fail(reason);
    }
    return () => {
      closed = true;
      viewport?.dispose();
    };
  }, [props.content, props.revisionId, props.placementId]);

  return (
    <div
      className="canvas-scene-editor nodrag nopan nowheel canvas-scene-preview"
      style={{ position: 'relative', width: '100%', height: '100%', minHeight: 240 }}
      data-scene-placement-id={props.placementId}
      data-revision-id={props.revisionId}
      onWheel={event => event.stopPropagation()}
    >
      <div ref={hostRef} style={{ width: '100%', height: '100%' }} />
      {error && <div role="alert" className="scene-host-error">{error}</div>}
      {!ready && !error && <div role="status" style={{ position: 'absolute', inset: 0, display: 'grid', placeItems: 'center' }}>正在载入 Scene…</div>}
    </div>
  );
}
