import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { chromium } from 'playwright';
import { selectNativeExportDiagnostics } from '@societas/editable-artifact-contracts';
import { PlaywrightNativeRenderer } from '../src/native-renderer.js';
import { createBrowserRunnerServer } from '../src/server.js';
import { nativeRequest, sceneDocument } from '../scripts/native-smoke-fixtures.js';

test('persistent real WebGL loss keeps bounded pre-cleanup diagnostics through authenticated native HTTP', { timeout: 60_000 }, async () => {
  const originalLaunch = chromium.launch;
  let remainingLosses = 0, opened = 0, closed = 0, activeLossObserved = false;
  chromium.launch = async function (options) {
    const browser = await originalLaunch.call(this, options);
    const originalContext = browser.newContext.bind(browser);
    browser.newContext = async options => {
      const context = await originalContext(options);
      opened++; context.on('close', () => { closed++; });
      if (remainingLosses > 0) {
        remainingLosses--;
        context.on('page', page => page.on('console', message => {
          if (message.text() === 'NATIVE_TEST_ACTIVE_CONTEXT_LOSS') activeLossObserved = true;
        }));
        // Fault injection uses the actual extension and leaves flags, renderer,
        // error handling and context disposal unchanged. It never restores GL.
        await context.addInitScript({ content: String.raw`(() => {
          const original = HTMLCanvasElement.prototype.getContext;
          let injected = false;
          HTMLCanvasElement.prototype.getContext = function (...args) {
            const gl = Reflect.apply(original, this, args);
            if (!injected && gl && (args[0] === 'webgl' || args[0] === 'webgl2')) {
              injected = true;
              this.addEventListener('webglcontextlost', () => {
                if (this.isConnected) console.info('NATIVE_TEST_ACTIVE_CONTEXT_LOSS');
              }, { once: true });
              requestAnimationFrame(() => {
                const extension = gl.getExtension('WEBGL_lose_context');
                if (!this.isConnected || !extension) throw new Error('Real connected WebGL context required');
                extension.loseContext();
              });
            }
            return gl;
          };
        })();` });
      }
      return context;
    };
    return browser;
  };
  const token = 'native-context-loss-test-token-12345678';
  const unexpected = async (): Promise<never> => { throw new Error('Unrelated renderer invoked'); };
  const renderer = new PlaywrightNativeRenderer({ maximumConcurrentRenders: 1,
    assetDirectory: fileURLToPath(new URL('../dist/native-renderer/', import.meta.url)) });
  const app = createBrowserRunnerServer({ token, maximumNativeRequests: 1, nativeRenderer: renderer,
    manager: { create: unexpected, execute: unexpected, close: async () => true, closeAll: async () => undefined },
    renderer: { render: unexpected, close: async () => undefined }, diagramRenderer: { render: unexpected, close: async () => undefined } });
  try {
    const url = await app.listen({ host: '127.0.0.1', port: 0 });
    const selection = { kind: 'scene', format: 'png', options: { width: 640, height: 480, viewId: 'default' } } as const;
    const input = nativeRequest(sceneDocument(), selection);
    const render = () => fetch(`${url}/v1/native-renders`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(input) });
    const first = await render(); assert.equal(first.status, 200);
    const baseline = await first.json();
    remainingLosses = 2;
    const failed = await render(); assert.equal(failed.status, 422);
    const { error } = await failed.json();
    assert.equal(error.code, 'native_render_failed'); assert.match(error.message, /WebGL|上下文/);
    assert.equal(activeLossObserved, true);
    const diagnostics = selectNativeExportDiagnostics(error.details, selection);
    assert.ok(diagnostics); assert.deepEqual(error.details, diagnostics);
    assert.ok(['ready', 'encode'].includes(diagnostics.stage));
    assert.equal(diagnostics.widthPx, 640); assert.equal(diagnostics.heightPx, 480);
    assert.deepEqual(diagnostics.viewport, { disposed: false, contextLost: true, canvasConnected: true });
    const next = await render(); assert.equal(next.status, 200);
    const independent = await next.json();
    assert.equal(independent.sha256, baseline.sha256);
    assert.equal(independent.bytes, baseline.bytes);
    assert.equal(opened, 4, 'persistent loss stops after one recovery; later explicit requests still work');
    assert.equal(remainingLosses, 0, 'both attempts experienced real context loss');
  } finally {
    await app.close(); chromium.launch = originalLaunch;
  }
  assert.equal(closed, opened);
});
