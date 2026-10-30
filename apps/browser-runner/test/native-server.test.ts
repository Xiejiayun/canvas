import assert from 'node:assert/strict';
import { request as httpRequest } from 'node:http';
import test from 'node:test';
import type { NativeRenderResponse } from '@societas/browser-protocol';
import { createBrowserRunnerServer } from '../src/server.js';
import { NativeRendererError, type NativeRenderer } from '../src/native-renderer.js';
import { nativeRequest, sceneDocument } from '../scripts/native-smoke-fixtures.js';

const token = 'native-test-runner-token-12345678';
const headers = { authorization: `Bearer ${token}` };
const input = () => nativeRequest(sceneDocument(), { kind: 'scene', format: 'png', options: { width: 640, height: 480, viewId: 'default' } });
const unexpected = async (): Promise<never> => { throw new Error('Unrelated renderer must not run.'); };
const fakeResponse = { renderId: 'test-native' } as NativeRenderResponse;
function deferred() { let resolve!: () => void; const promise = new Promise<void>(done => { resolve = done; }); return { promise, resolve }; }
const createServer = (nativeRenderer: NativeRenderer) => createBrowserRunnerServer({ token, maximumNativeRequests: 1, nativeRenderer,
  manager: { create: unexpected, execute: unexpected, close: async () => true, closeAll: async () => undefined },
  renderer: { render: unexpected, close: async () => undefined }, diagramRenderer: { render: unexpected, close: async () => undefined },
});

test('native endpoint authenticates, validates, preserves review failures and releases rejected bodies', async () => {
  let closed = false, calls = 0;
  const renderer: NativeRenderer = { render: async () => { calls++; return fakeResponse; }, close: async () => { closed = true; } };
  const app = createServer(renderer);
  try {
    assert.equal((await app.inject({ method: 'POST', url: '/v1/native-renders', payload: {} })).statusCode, 401);
    assert.equal((await app.inject({ method: 'POST', url: '/v1/native-renders', headers, payload: {} })).statusCode, 400);
    assert.equal((await app.inject({ method: 'POST', url: '/v1/native-renders', headers: { ...headers, 'content-type': 'application/json' }, payload: '{' })).statusCode, 400);
    assert.equal((await app.inject({ method: 'POST', url: '/v1/native-renders', headers: { ...headers, 'content-type': 'application/json' }, payload: ' '.repeat(20 * 1024 * 1024 + 1) })).statusCode, 413);
    assert.equal(calls, 0);
    assert.equal((await app.inject({ method: 'POST', url: '/v1/native-renders', headers, payload: input() })).statusCode, 200);
    for (const code of ['needs_confirmation', 'needs_batches']) {
      renderer.render = async () => { throw new NativeRendererError(code, 'Review required.\nUser action needed.', { issues: ['low-source-dpi'] }); };
      const response = await app.inject({ method: 'POST', url: '/v1/native-renders', headers, payload: input() });
      assert.equal(response.statusCode, 422); assert.deepEqual(response.json(), { error: { code, message: 'Review required. User action needed.', details: { issues: ['low-source-dpi'] } } });
    }
  } finally { await app.close(); }
  assert.equal(closed, true);
});

test('native capacity is reserved before request body reads and released on client disconnect', { timeout: 15_000 }, async () => {
  const app = createServer({ render: async () => fakeResponse, close: async () => undefined });
  const reserved = deferred();
  app.addHook('onRequest', async request => { if (request.headers['x-native-slow'] === '1') reserved.resolve(); });
  const address = await app.listen({ host: '127.0.0.1', port: 0 });
  const slow = httpRequest(`${address}/v1/native-renders`, { method: 'POST', headers: { ...headers, 'content-type': 'application/json', 'content-length': '1024', 'x-native-slow': '1' } });
  slow.on('error', () => undefined);
  try {
    slow.flushHeaders(); await reserved.promise;
    const busy = await app.inject({ method: 'POST', url: '/v1/native-renders', headers, payload: input() });
    assert.equal(busy.statusCode, 503); assert.equal(busy.json().error.code, 'native_renderer_busy');
    assert.equal((await app.inject({ method: 'POST', url: '/v1/native-renders', payload: {} })).statusCode, 401);
    slow.destroy();
    await new Promise<void>(resolve => slow.once('close', resolve));
    // A health request fences the socket close before the next render reservation.
    await fetch(`${address}/health`);
    assert.equal((await app.inject({ method: 'POST', url: '/v1/native-renders', headers, payload: input() })).statusCode, 200);
  } finally { slow.destroy(); await app.close(); }
});

test('native endpoint propagates client cancellation to the active renderer', { timeout: 15_000 }, async () => {
  const rendering = deferred(), cancelled = deferred();
  const app = createServer({ render: async (_input, signal) => {
    rendering.resolve();
    await new Promise<void>(resolve => { signal!.addEventListener('abort', () => { cancelled.resolve(); resolve(); }, { once: true }); });
    throw new NativeRendererError('native_render_cancelled', 'Cancelled');
  }, close: async () => undefined });
  const address = await app.listen({ host: '127.0.0.1', port: 0 });
  const controller = new AbortController();
  const pending = fetch(`${address}/v1/native-renders`, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(input()), signal: controller.signal }).catch(() => undefined);
  try { await rendering.promise; controller.abort(); await cancelled.promise; await pending; }
  finally { await app.close(); }
});
