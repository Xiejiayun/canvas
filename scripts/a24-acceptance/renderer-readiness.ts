import type { CdpBrowser } from "./cdp.ts";

export interface RendererReadiness {
  initialized: boolean;
  virtualizationEnabled: boolean;
  viewportTransform: string;
  paneWidth: number;
  paneHeight: number;
  visibleObjects: number;
  flowNodes: number;
  nearPrototypeMounted: boolean;
  farPrototypeMounted: boolean;
  waitedMs: number;
  timedOut: boolean;
}

/** Readiness must not depend on the virtualization assertion we will check afterwards. */
export async function waitForRendererReadiness(browser: Pick<CdpBrowser, "evaluate">, timeoutMs = 5_000): Promise<RendererReadiness> {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs > 20_000) throw new Error("Renderer readiness timeout must be between 0 and 20000 milliseconds");
  const readiness = await browser.evaluate<RendererReadiness>(`new Promise((resolve) => {
    const startedAt = performance.now();
    let previous;
    let stableFrames = 0;
    let frameId;
    let timer;
    const read = () => {
      const canvas = document.querySelector('.infinite-canvas');
      const pane = canvas?.querySelector('.react-flow');
      const viewport = canvas?.querySelector('.react-flow__viewport');
      return {
        initialized: canvas?.querySelector('[data-canvas-initialized]')?.getAttribute('data-canvas-initialized') === 'true',
        virtualizationEnabled: canvas?.querySelector('[data-canvas-virtualization-enabled]')?.getAttribute('data-canvas-virtualization-enabled') === 'true',
        viewportTransform: viewport?.getAttribute('style') ?? '',
        paneWidth: pane?.clientWidth ?? 0,
        paneHeight: pane?.clientHeight ?? 0,
        visibleObjects: canvas?.querySelectorAll('[data-render-object]').length ?? 0,
        flowNodes: canvas?.querySelectorAll('.react-flow__node').length ?? 0,
        nearPrototypeMounted: !!canvas?.querySelector('.react-flow__node[data-id="spike:mobile:1"]'),
        farPrototypeMounted: !!canvas?.querySelector('.react-flow__node[data-id="spike:web:3"]'),
        waitedMs: Math.round(performance.now() - startedAt),
      };
    };
    const finish = (state, timedOut) => {
      clearTimeout(timer);
      cancelAnimationFrame(frameId);
      resolve({ ...state, timedOut });
    };
    const frame = () => {
      const state = read();
      const layout = state.viewportTransform + '|' + state.paneWidth + '|' + state.paneHeight;
      if (state.initialized && state.paneWidth > 0 && state.paneHeight > 0 && state.viewportTransform && layout === previous) stableFrames += 1;
      else stableFrames = 0;
      previous = state.initialized ? layout : undefined;
      if (stableFrames >= 2) { finish(state, false); return; }
      frameId = requestAnimationFrame(frame);
    };
    timer = setTimeout(() => finish(read(), true), ${timeoutMs});
    frame();
  })`);
  if (readiness.timedOut) throw new Error(`Canvas initialization did not settle within ${timeoutMs}ms: ${JSON.stringify(readiness)}`);
  return readiness;
}
