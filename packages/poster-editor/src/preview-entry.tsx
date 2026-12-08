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
  useEffect(() => {
    let current = true; setLoaded(null); setError('');
    void hydratePosterContent(props.content, props.resolveResource, { validateFontSources }).then(
      value => { if (current) setLoaded(value); },
      reason => { if (current) setError(errorOf(reason).message); },
    );
    return () => { current = false; };
  }, [props.content, props.revisionId, props.placementId, props.resolveResource]);
  return <div className="canvas-poster-editor canvas-poster-preview" data-poster-placement-id={props.placementId} data-revision-id={props.revisionId}>
    {error ? <span role="alert">{error}</span> : loaded ? <PagePreview scene={loaded.scene} bytes={loaded.assets} pageId={props.pageId} width={props.width ?? 280} /> : <span role="status">正在载入海报…</span>}
  </div>;
}
