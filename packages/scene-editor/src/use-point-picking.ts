import { useLayoutEffect, useRef } from 'react';
import type { ViewportPick } from './inspection.js';
import type { SceneViewport } from './viewport.js';

export function usePointPicking(viewport: SceneViewport | null, enabled: boolean, pick: (sample: ViewportPick) => void): void {
  const handler = useRef(pick);
  useLayoutEffect(() => { handler.current = pick; }, [pick]);
  useLayoutEffect(() => {
    if (enabled && viewport) return viewport.pickPoints(sample => handler.current(sample));
  }, [viewport, enabled]);
}
