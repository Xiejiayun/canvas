import React, { useEffect, useState } from 'react';
import { hydratePosterContent, type PosterContent, type ReadPosterResource } from '@societas/poster-core';
import { PagePreview } from './page-preview.js';
import { validateFontSources } from './v4-text-resources.js';

function errorOf(reason: unknown): Error { return reason instanceof Error ? reason : new Error(String(reason)); }

export interface PosterPreviewProps {
  content: PosterContent;
  revisionId: string;
  placementId: string;
  resolveResource: ReadPosterResource;
  pageId?: string;
  width?: number;
}

export function PosterPreview(props: PosterPreviewProps) {
  const [loaded, setLoaded] = useState<Awaited<ReturnType<typeof hydratePosterContent>> | null>(null);
  const [error, setError] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  useEffect(() => {
    setSelectedIndex(0);
    let current = true; setLoaded(null); setError('');
    void hydratePosterContent(props.content, props.resolveResource, { validateFontSources }).then(
      value => { if (current) setLoaded(value); },
      reason => { if (current) setError(errorOf(reason).message); },
    );
    return () => { current = false; };
  }, [props.content, props.revisionId, props.placementId, props.resolveResource]);
  const pageOrder = loaded?.scene.pageOrder ?? props.content.scene.pageOrder;
  const multiPage = props.pageId === undefined && pageOrder.length > 1;
  const clampedIndex = pageOrder.length ? Math.min(selectedIndex, pageOrder.length - 1) : 0;
  const activePageId = props.pageId ?? pageOrder[clampedIndex] ?? pageOrder[0];
  const activePageName = (loaded?.scene.pages[activePageId] ?? props.content.scene.pages[activePageId])?.name ?? `第 ${clampedIndex + 1} 页`;
  return <div className="canvas-poster-editor canvas-poster-preview" data-poster-placement-id={props.placementId} data-revision-id={props.revisionId}
    style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 10, maxWidth: '100%', overflow: 'auto', padding: multiPage ? '8px 0' : undefined }}
    tabIndex={multiPage ? 0 : undefined}
    onKeyDown={multiPage ? event => {
      if (event.key === 'ArrowLeft' && clampedIndex > 0) { event.preventDefault(); setSelectedIndex(clampedIndex - 1); }
      else if (event.key === 'ArrowRight' && clampedIndex < pageOrder.length - 1) { event.preventDefault(); setSelectedIndex(clampedIndex + 1); }
    } : undefined}>
    {error ? <span role="alert">{error}</span> : loaded ? <>
      <PagePreview scene={loaded.scene} bytes={loaded.assets} pageId={activePageId} width={props.width ?? 280} />
      {multiPage && <nav className="poster-preview-pagination" aria-label="海报页面导航" style={{ display: 'inline-flex', alignItems: 'center', gap: 10, padding: '4px 10px', borderRadius: 999, border: '1px solid var(--ud-border, #e6e7e2)', background: 'var(--ud-bg-surface, #fff)', color: 'var(--ud-text, #242522)', fontSize: 12, lineHeight: 1.4, maxWidth: '100%' }}>
        <button type="button" aria-label="上一页" disabled={clampedIndex <= 0} onClick={() => setSelectedIndex(Math.max(0, clampedIndex - 1))} style={{ padding: '2px 6px', borderRadius: 4 }}>←</button>
        <span data-testid="poster-preview-page-indicator" style={{ fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>{clampedIndex + 1} / {pageOrder.length}</span>
        <span data-testid="poster-preview-page-title" title={activePageName} style={{ maxWidth: 200, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: 'var(--ud-text-3, #55544c)' }}>{activePageName}</span>
        <button type="button" aria-label="下一页" disabled={clampedIndex >= pageOrder.length - 1} onClick={() => setSelectedIndex(Math.min(pageOrder.length - 1, clampedIndex + 1))} style={{ padding: '2px 6px', borderRadius: 4 }}>→</button>
      </nav>}
    </> : <span role="status">正在载入海报…</span>}
  </div>;
}
