import { useLayoutEffect, useMemo, useState, type RefObject } from 'react';
import { Focus, MessageSquare } from 'lucide-react';
import { type SceneDocument } from '@societas/scene-core';
import type { SceneMarker } from './host.js';
import type { SceneSession } from './session.js';
import { ANCHOR_STATE_LABELS, type AnchorState, type SceneViewport } from './viewport.js';

/** Camera draws only invalidate the projected comments, never the editing panels. */
export function CommentLayer({ session, document, markers, viewport, element }: {
  session: SceneSession;
  document: SceneDocument;
  markers: SceneMarker[];
  viewport: SceneViewport | null;
  element: RefObject<HTMLDivElement | null>;
}) {
  const [, redraw] = useState(0);
  const supported = useMemo(() => markers.filter(marker => marker.revisionId === session.state.baseRevisionId).map(marker => ({marker, nodeId: marker.nodeId})), [markers, session.state.baseRevisionId]);
  useLayoutEffect(() => {
    if (!supported.length || !viewport) return;
    return viewport.onDraw(() => redraw(tick => tick + 1));
  }, [viewport, supported.length]);
  if (!supported.length) return null;

  const rect = element.current?.getBoundingClientRect();
  const states = supported.map(({ marker, nodeId }) => ({
    marker, nodeId, name: document.scene.nodes[nodeId]?.name ?? '原对象',
    projection: viewport?.anchorState(nodeId) ?? { status: 'unavailable' } as AnchorState,
  }));
  const positions = states.flatMap(({ marker, projection }) => projection.status === 'visible' && rect
    ? [{ marker, left: projection.rect.left - rect.left, top: projection.rect.top - rect.top }] : []);
  const statuses = states.filter(({ projection }) => projection.status !== 'visible');
  const run = (action: () => Promise<unknown>) => {
    try { void action().catch(error => session.report(error)); }
    catch (error) { session.report(error); }
  };
  return <>
    {positions.map(({ marker, left, top }) => <button key={marker.id} className={`comment-marker ${marker.role ?? 'selected'}`} style={{ left, top }} aria-label={`打开对象评论 ${marker.id}`} onClick={() => run(() => session.host.selectMarker(marker.id))}><MessageSquare size={14}/></button>)}
    {statuses.length > 0 && <div className="comment-statuses" aria-label="对象评论位置状态">{statuses.map(({ marker, nodeId, name, projection }) => <button key={marker.id} data-anchor-state={projection.status} onClick={() => run(async () => {
      if (projection.status === 'offscreen' || projection.status === 'occluded') viewport?.focus([nodeId]);
      await session.host.selectMarker(marker.id);
    })}><MessageSquare size={13}/><span>{name} · {ANCHOR_STATE_LABELS[projection.status]}</span>{(projection.status === 'offscreen' || projection.status === 'occluded') && <Focus size={13}/>}</button>)}</div>}
  </>;
}
