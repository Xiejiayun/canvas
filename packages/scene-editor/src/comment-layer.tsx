import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { Focus, MessageSquare } from 'lucide-react';
import { type SceneDocument } from '@societas/scene-core';
import type { SceneMarker } from './host.js';
import type { SceneSession } from './session.js';
import { ANCHOR_STATE_LABELS, type AnchorState, type SceneViewport } from './viewport.js';

const OCCLUSION_THROTTLE_MS = 160;

/** Camera draws update visible pins directly via translate3d refs and throttle raycast occlusion checks. */
export function CommentLayer({ session, document, markers, viewport, element }: {
  session: SceneSession;
  document: SceneDocument;
  markers: SceneMarker[];
  viewport: SceneViewport | null;
  element: RefObject<HTMLDivElement | null>;
}) {
  const supported = useMemo(
    () => markers.filter(marker => marker.revisionId === session.state.baseRevisionId).map(marker => ({ marker, nodeId: marker.nodeId })),
    [markers, session.state.baseRevisionId],
  );
  const pinRefs = useRef(new Map<string, HTMLButtonElement>());
  const lastOcclusionCheck = useRef(0);
  const occlusionTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const statusMapRef = useRef<Record<string, AnchorState['status']>>({});
  const [statusMap, setStatusMap] = useState<Record<string, AnchorState['status']>>({});

  const syncPins = useCallback((checkOcclusion: boolean) => {
    if (!supported.length) return;
    const nextStatuses: Record<string, AnchorState['status']> = {};
    let statusChanged = false;
    for (const { marker, nodeId } of supported) {
      const state: AnchorState = viewport
        ? viewport.anchorState(nodeId, { local: true, skipOcclusion: !checkOcclusion })
        : { status: 'unavailable' };
      let effectiveStatus = state.status;
      if (!checkOcclusion && state.status === 'visible' && statusMapRef.current[marker.id] === 'occluded') {
        effectiveStatus = 'occluded';
      }
      nextStatuses[marker.id] = effectiveStatus;
      if (statusMapRef.current[marker.id] !== effectiveStatus) statusChanged = true;
      const pin = pinRefs.current.get(marker.id);
      if (pin) {
        if (state.status === 'visible' && effectiveStatus === 'visible') {
          pin.style.transform = `translate3d(${state.rect.left - 5}px, ${state.rect.top - 5}px, 0)`;
          pin.hidden = false;
        } else {
          pin.hidden = true;
        }
      }
    }
    if (Object.keys(statusMapRef.current).length !== supported.length) statusChanged = true;
    if (statusChanged) {
      statusMapRef.current = nextStatuses;
      setStatusMap(nextStatuses);
    }
    if (checkOcclusion) lastOcclusionCheck.current = performance.now();
  }, [supported, viewport]);

  useLayoutEffect(() => {
    if (!supported.length) return;
    syncPins(true);
    if (!viewport) return;
    const scheduleOcclusion = () => {
      if (occlusionTimer.current !== null) clearTimeout(occlusionTimer.current);
      occlusionTimer.current = setTimeout(() => {
        occlusionTimer.current = null;
        syncPins(true);
      }, OCCLUSION_THROTTLE_MS);
    };
    const unsubscribe = viewport.onDraw(() => {
      const now = performance.now();
      const runOcclusion = now - lastOcclusionCheck.current >= OCCLUSION_THROTTLE_MS;
      syncPins(runOcclusion);
      if (!runOcclusion) scheduleOcclusion();
    });
    return () => {
      unsubscribe();
      if (occlusionTimer.current !== null) {
        clearTimeout(occlusionTimer.current);
        occlusionTimer.current = null;
      }
    };
  }, [viewport, supported, document, syncPins]);

  // Keep element size changes synced if container resizes before next draw.
  useEffect(() => {
    const target = element.current;
    if (!target || !supported.length) return;
    const observer = new ResizeObserver(() => syncPins(true));
    observer.observe(target);
    return () => observer.disconnect();
  }, [element, supported.length, syncPins]);

  if (!supported.length) return null;

  const statuses = supported
    .map(({ marker, nodeId }) => ({
      marker,
      nodeId,
      name: document.scene.nodes[nodeId]?.name ?? '原对象',
      status: statusMap[marker.id] ?? (viewport ? 'visible' : 'unavailable'),
    }))
    .filter(item => item.status !== 'visible');

  const run = (action: () => Promise<unknown>) => {
    try { void action().catch(error => session.report(error)); }
    catch (error) { session.report(error); }
  };

  return <>
    {supported.map(({ marker }) => {
      const status = statusMap[marker.id] ?? (viewport ? 'visible' : 'unavailable');
      return <button
        key={marker.id}
        ref={node => { if (node) pinRefs.current.set(marker.id, node); else pinRefs.current.delete(marker.id); }}
        hidden={status !== 'visible'}
        className={`comment-marker ${marker.role ?? 'selected'}`}
        aria-label={`打开对象评论 ${marker.id}`}
        onClick={() => run(() => session.host.selectMarker(marker.id))}
      ><MessageSquare size={14}/></button>;
    })}
    {statuses.length > 0 && <div className="comment-statuses" aria-label="对象评论位置状态">{statuses.map(({ marker, nodeId, name, status }) => <button key={marker.id} data-anchor-state={status} onClick={() => run(async () => {
      if (status === 'offscreen' || status === 'occluded') viewport?.focus([nodeId]);
      await session.host.selectMarker(marker.id);
    })}><MessageSquare size={13}/><span>{name} · {ANCHOR_STATE_LABELS[status]}</span>{(status === 'offscreen' || status === 'occluded') && <Focus size={13}/>}</button>)}</div>}
  </>;
}
