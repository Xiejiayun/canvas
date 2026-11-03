import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createEmptyDocument } from '@societas/scene-core';
import { SceneViewport } from '../src/viewport.js';
import { exportSceneContent, SceneExportError } from '../src/export-content.js';

vi.mock('../src/viewport.js', () => ({ SceneViewport: vi.fn() }));

const originalError = new Error('export failed');
let state: { disposed: boolean; contextLost: boolean; canvasConnected: boolean };
let viewport: { renderer: { setPixelRatio: ReturnType<typeof vi.fn>; setSize: ReturnType<typeof vi.fn> };
  setDocument: ReturnType<typeof vi.fn>; ready: ReturnType<typeof vi.fn>; setCamera: ReturnType<typeof vi.fn>;
  png: ReturnType<typeof vi.fn>; glb: ReturnType<typeof vi.fn>; exportState: ReturnType<typeof vi.fn>; dispose: ReturnType<typeof vi.fn> };
beforeEach(() => {
  state = { disposed: false, contextLost: false, canvasConnected: true };
  viewport = { renderer: { setPixelRatio: vi.fn(), setSize: vi.fn() }, setDocument: vi.fn().mockResolvedValue(undefined),
    ready: vi.fn().mockResolvedValue(undefined), setCamera: vi.fn(), png: vi.fn().mockResolvedValue(new Uint8Array([1])),
    glb: vi.fn().mockResolvedValue(new Uint8Array([2])), exportState: vi.fn(() => ({ ...state })),
    dispose: vi.fn(() => { state.disposed = true; state.canvasConnected = false; }) };
  vi.mocked(SceneViewport).mockImplementation(function () { return viewport as unknown as SceneViewport; });
  vi.stubGlobal('document', { body: { append: vi.fn() }, createElement: () => ({ style: {}, setAttribute: vi.fn(), remove: vi.fn() }) });
});
afterEach(() => { vi.clearAllMocks(); vi.unstubAllGlobals(); });

describe('saved Scene export failure diagnostics', () => {
  it.each(['load', 'ready', 'camera', 'encode'] as const)('captures %s failure before viewport cleanup', async stage => {
    const method = { load: 'setDocument', ready: 'ready', camera: 'setCamera', encode: 'png' }[stage] as 'setDocument' | 'ready' | 'setCamera' | 'png';
    viewport[method].mockImplementation(() => { state.contextLost = true; throw originalError; });
    let failure: unknown;
    try { await exportSceneContent(createEmptyDocument(), vi.fn(), { format: 'png' }); } catch (error) { failure = error; }
    expect(failure).toBeInstanceOf(SceneExportError);
    expect(failure).toMatchObject({ cause: originalError, message: originalError.message, details: {
      kind: 'scene-export', stage, format: 'png', widthPx: 640, heightPx: 480,
      viewport: { disposed: false, contextLost: true, canvasConnected: true },
    } });
    expect(viewport.dispose).toHaveBeenCalledOnce();
    expect(state.disposed).toBe(true);
  });

  it('reports initialization failure without inventing a viewport', async () => {
    vi.mocked(SceneViewport).mockImplementationOnce(function () { throw originalError; });
    await expect(exportSceneContent(createEmptyDocument(), vi.fn(), { format: 'glb' })).rejects.toMatchObject({
      cause: originalError, details: { kind: 'scene-export', stage: 'initialize', format: 'glb', viewport: null },
    });
    expect(viewport.dispose).not.toHaveBeenCalled();
  });

  it('keeps cancellation identity and successful bytes unchanged', async () => {
    const controller = new AbortController();
    viewport.ready.mockImplementationOnce(() => { controller.abort(originalError); controller.signal.throwIfAborted(); });
    await expect(exportSceneContent(createEmptyDocument(), vi.fn(), { format: 'png', signal: controller.signal })).rejects.toBe(originalError);
    expect(viewport.exportState).not.toHaveBeenCalled();
    expect(viewport.dispose).toHaveBeenCalled();
    expect(await exportSceneContent(createEmptyDocument(), vi.fn(), { format: 'glb' })).toEqual({ bytes: new Uint8Array([2]), mediaType: 'model/gltf-binary' });
  });
});
