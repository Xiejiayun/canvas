import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import test, { type TestContext } from 'node:test';
import { chromium } from 'playwright';
import type { NativeRenderRequest } from '@societas/browser-protocol';
import { selectNativeExportDiagnostics } from '@societas/editable-artifact-contracts';
import { NativeRendererError, PlaywrightNativeRenderer } from '../src/native-renderer.js';
import { createBrowserRunnerServer } from '../src/server.js';
import { nativeRequest, sceneDocument, sceneWithGlb } from '../scripts/native-smoke-fixtures.js';

const selection = { kind: 'scene', format: 'png', options: { width: 640, height: 480, viewId: 'default' } } as const;
const scenePng = () => nativeRequest(sceneDocument(), selection);
type Fault = 'loss' | 'hold' | 'encode-error';

async function harness(t: TestContext) {
  const originalLaunch = chromium.launch;
  const faults: (Fault | undefined)[] = [], inputs: NativeRenderRequest[] = [], warnings: string[] = [];
  let opened = 0, closed = 0, losses = 0;
  let afterClose: (() => void) | undefined;
  let releaseHeld!: () => void;
  const held = new Promise<void>(resolve => { releaseHeld = resolve; });
  t.mock.method(console, 'warn', (value: string) => { warnings.push(value); });
  t.mock.method(chromium, 'launch', async function (options: Parameters<typeof chromium.launch>[0]) {
    const browser = await originalLaunch.call(chromium, options);
    const originalContext = browser.newContext.bind(browser);
    browser.newContext = async options => {
      assert.equal(closed, opened, 'the previous attempt closes before another context opens');
      const context = await originalContext(options), fault = faults.shift();
      opened++;
      context.on('close', () => { closed++; const callback = afterClose; afterClose = undefined; callback?.(); });
      context.on('page', page => page.on('console', message => {
        if (message.text() === 'NATIVE_TEST_ACTIVE_CONTEXT_LOSS') losses++;
        if (message.text() === 'NATIVE_TEST_ENCODE_HELD') releaseHeld();
      }));
      await context.exposeBinding('nativeTestInput', (_source, input: NativeRenderRequest) => { inputs.push(input); });
      await context.addInitScript({ content: String.raw`(() => {
        Object.defineProperty(window, 'canvasNativeRender', { configurable: true, set(render) {
          Object.defineProperty(window, 'canvasNativeRender', { configurable: true, value: async input => {
            await window.nativeTestInput(input); return render(input);
          } });
        } });
      })();` });
      if (fault) {
        // Lose the real connected GL context precisely during PNG encoding.
        // No production lifecycle, renderer flags or error result is replaced.
        await context.addInitScript({ content: `(() => {
          const fault = ${JSON.stringify(fault)};
          const getContext = HTMLCanvasElement.prototype.getContext;
          const toBlob = HTMLCanvasElement.prototype.toBlob;
          const contexts = new WeakMap(); let injected = false;
          HTMLCanvasElement.prototype.getContext = function (...args) {
            const gl = Reflect.apply(getContext, this, args);
            if (gl && (args[0] === 'webgl' || args[0] === 'webgl2')) contexts.set(this, gl);
            return gl;
          };
          HTMLCanvasElement.prototype.toBlob = function (...args) {
            const gl = contexts.get(this);
            if (!injected && gl) {
              injected = true;
              if (!this.isConnected) throw new Error('Connected WebGL canvas required');
              if (fault === 'hold') { console.info('NATIVE_TEST_ENCODE_HELD'); return; }
              if (fault === 'encode-error') { queueMicrotask(() => args[0](null)); return; }
              const extension = gl.getExtension('WEBGL_lose_context');
              if (!extension) throw new Error('Real context loss extension required');
              this.addEventListener('webglcontextlost', () => {
                if (!this.isConnected) throw new Error('Loss must precede cleanup');
                console.info('NATIVE_TEST_ACTIVE_CONTEXT_LOSS');
                Reflect.apply(toBlob, this, args);
              }, { once: true });
              extension.loseContext(); return;
            }
            return Reflect.apply(toBlob, this, args);
          };
        })();` });
      }
      return context;
    };
    return browser;
  });
  const renderer = new PlaywrightNativeRenderer({ maximumConcurrentRenders: 1,
    assetDirectory: fileURLToPath(new URL('../dist/native-renderer/', import.meta.url)) });
  const unexpected = async (): Promise<never> => { throw new Error('Unrelated renderer invoked'); };
  const token = 'native-context-recovery-test-token-12345678';
  const app = createBrowserRunnerServer({ token, maximumNativeRequests: 1, nativeRenderer: renderer,
    manager: { create: unexpected, execute: unexpected, close: async () => true, closeAll: async () => undefined },
    renderer: { render: unexpected, close: async () => undefined }, diagramRenderer: { render: unexpected, close: async () => undefined } });
  const url = await app.listen({ host: '127.0.0.1', port: 0 });
  t.after(async () => { await app.close(); assert.equal(closed, opened, 'every context is released'); });
  return { renderer, faults, inputs, warnings, held,
    afterClose(callback: () => void) { afterClose = callback; },
    counts: () => ({ opened, closed, losses }),
    http: (input: NativeRenderRequest) => fetch(`${url}/v1/native-renders`, { method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(input) }) };
}

test('real encode-stage GL loss recovers once through authenticated HTTP from the exact resource-bearing snapshot', { timeout: 60_000 }, async t => {
  const h = await harness(t), fixture = await sceneWithGlb();
  const input = nativeRequest(fixture.document, selection, fixture.resources);
  const first = await h.http(input); assert.equal(first.status, 200);
  const baseline = await first.json();
  // A real baseline may itself recover from a driver context loss. Measure the
  // injected failure separately so its two-attempt limit remains exact.
  const before = { ...h.counts(), inputs: h.inputs.length, warnings: h.warnings.length };
  assert.ok(before.opened === 1 || before.opened === 2, 'baseline has at most one recovery');
  assert.equal(before.closed, before.opened);
  assert.equal(before.losses, 0);
  assert.equal(before.warnings, before.opened - 1);
  assert.deepEqual(h.inputs, Array.from({ length: before.opened }, () => input));
  h.faults.push('loss', undefined);
  const recovered = await h.http(input); assert.equal(recovered.status, 200);
  assert.deepEqual(await recovered.json(), baseline, 'recovery preserves bytes, metadata and fixed-source hashes');
  assert.deepEqual(h.inputs.slice(before.inputs), [input, input], 'both attempts receive identical document, options and actual GLB bytes');
  assert.deepEqual(h.counts(), { opened: before.opened + 2, closed: before.closed + 2, losses: 1 });
  assert.equal(h.warnings.length, before.warnings + 1);
  const warning = JSON.parse(h.warnings[before.warnings]!);
  assert.deepEqual(Object.keys(warning).sort(), ['diagnostics', 'event', 'failedAttempt', 'maximumAttempts', 'renderId']);
  assert.equal(warning.event, 'native_scene_png_context_loss_recovery');
  assert.equal(warning.renderId, input.renderId); assert.equal(warning.failedAttempt, 1); assert.equal(warning.maximumAttempts, 2);
  const diagnostics = selectNativeExportDiagnostics(warning.diagnostics, selection);
  assert.ok(diagnostics); assert.deepEqual(warning.diagnostics, diagnostics);
  assert.equal(diagnostics.stage, 'encode'); assert.equal(diagnostics.widthPx, 640); assert.equal(diagnostics.heightPx, 480);
  assert.deepEqual(diagnostics.viewport, { disposed: false, contextLost: true, canvasConnected: true });
});

test('PNG encoding errors without GL loss are not retried', { timeout: 60_000 }, async t => {
  const h = await harness(t); h.faults.push('encode-error');
  const failed = await h.http(scenePng()); assert.equal(failed.status, 422);
  const { error } = await failed.json();
  assert.equal(error.code, 'native_render_failed'); assert.match(error.message, /PNG 编码失败/);
  assert.equal(error.details.viewport.contextLost, false);
  assert.deepEqual(h.counts(), { opened: 1, closed: 1, losses: 0 }); assert.equal(h.warnings.length, 0);
});

test('recovery cannot observe caller mutations made after the first attempt', { timeout: 60_000 }, async t => {
  const h = await harness(t), fixture = await sceneWithGlb();
  const input = nativeRequest(fixture.document, selection, fixture.resources), original = structuredClone(input);
  h.faults.push('loss');
  h.afterClose(() => { input.document['name'] = 'Changed after admission'; input.resources[0]!.base64 = ''; input.options = {}; });
  const output = await h.renderer.render(input);
  assert.equal(output.sourceContentHash, original.sourceContentHash);
  assert.equal(output.resourceManifestHash, original.resourceManifestHash); assert.equal(output.optionsHash, original.optionsHash);
  assert.deepEqual(h.inputs, [original, original]);
  assert.deepEqual(h.counts(), { opened: 2, closed: 2, losses: 1 });
});

for (const reason of ['cancel', 'shutdown'] as const) {
  test(`${reason} between attempts prevents a recovery context`, { timeout: 60_000 }, async t => {
    const h = await harness(t), cancel = new AbortController(); let shutdown: Promise<void> | undefined;
    h.faults.push('loss');
    h.afterClose(() => { if (reason === 'cancel') cancel.abort(); else shutdown = h.renderer.close(); });
    await assert.rejects(h.renderer.render(scenePng(), cancel.signal), (error: unknown) =>
      error instanceof NativeRendererError && error.code === (reason === 'cancel' ? 'native_render_cancelled' : 'native_renderer_closed'));
    await shutdown;
    assert.deepEqual(h.counts(), { opened: 1, closed: 1, losses: 1 }); assert.equal(h.warnings.length, 0);
  });
}

for (const reason of ['cancel', 'deadline', 'shutdown'] as const) {
  test(`${reason} during recovery retains the original capacity and deadline and closes both attempts`, { timeout: 60_000 }, async t => {
    const h = await harness(t), cancel = new AbortController(), deadline = new AbortController();
    let deadlines = 0;
    // Controlled expiry of the actual request deadline signal, without timing races.
    t.mock.method(AbortSignal, 'timeout', (ms: number) => { assert.equal(ms, 60_000); deadlines++; return deadline.signal; });
    h.faults.push('loss', 'hold');
    const active = h.renderer.render(scenePng(), cancel.signal);
    const rejected = assert.rejects(active, (error: unknown) => error instanceof NativeRendererError
      && error.code === (reason === 'cancel' ? 'native_render_cancelled' : reason === 'deadline' ? 'native_render_timeout' : 'native_renderer_closed'));
    await h.held;
    await assert.rejects(h.renderer.render(scenePng()), (error: unknown) => error instanceof NativeRendererError && error.code === 'native_renderer_busy');
    assert.equal(deadlines, 1, 'recovery and busy rejection cannot extend the request deadline');
    let shutdown: Promise<void> | undefined;
    if (reason === 'cancel') cancel.abort(); else if (reason === 'deadline') deadline.abort(); else shutdown = h.renderer.close();
    await rejected; await shutdown;
    assert.deepEqual(h.counts(), { opened: 2, closed: 2, losses: 1 }); assert.equal(h.warnings.length, 1);
  });
}
