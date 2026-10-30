import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { PDFDocument } from 'pdf-lib';
import { parseNativeExportSelection } from '@societas/editable-artifact-contracts/native-exports';
import { createNativeRenderer, FirefoxNativeRenderer, NativeRendererError, nativeEngine, nativeRendererVersion, verifyNativeRenderInput, type NativeRendererOptions } from '../src/native-renderer.js';
import { digest, digestJson, nativeRequest, sceneDocument, sceneWithGlb, posterWithFont } from '../scripts/native-smoke-fixtures.js';

const assetDirectory = fileURLToPath(new URL('../dist/native-renderer/', import.meta.url));
const outputDirectory = fileURLToPath(new URL('../../../output/native-server-exports/', import.meta.url));
const scenePng = () => nativeRequest(sceneDocument(), { kind: 'scene', format: 'png', options: { width: 640, height: 480, viewId: 'default' } });
const engine = nativeEngine(process.env['BROWSER_RUNNER_NATIVE_ENGINE']);
const version = nativeRendererVersion(engine);
const rendererForTest = (options: NativeRendererOptions) => createNativeRenderer(engine, options);

test('native engine selection is explicit and unsupported Firefox platforms cannot fall back', async () => {
  assert.equal(nativeEngine(undefined), 'chromium'); assert.equal(nativeEngine('firefox'), 'firefox');
  assert.throws(() => nativeEngine('auto'), /must be chromium or firefox/);
  assert.notEqual(nativeRendererVersion('firefox'), nativeRendererVersion('chromium'));
  if (process.platform !== 'linux') {
    const renderer = new FirefoxNativeRenderer({ maximumConcurrentRenders: 1, assetDirectory });
    try { await assert.rejects(renderer.render(scenePng()), /requires Linux sandbox verification/); }
    finally { await renderer.close(); }
  }
});

test('native input revalidates the domain, fixed source, options, exact manifest and resource bytes', async () => {
  const valid = scenePng();
  assert.deepEqual(verifyNativeRenderInput(valid), valid);
  for (const field of ['sourceContentHash', 'optionsHash', 'resourceManifestHash'] as const) {
    assert.throws(() => verifyNativeRenderInput({ ...valid, [field]: `sha256:${'a'.repeat(64)}` }), /hash does not match/);
  }
  const invalidDomain = structuredClone(valid);
  (invalidDomain.document['content'] as { scene: { views: unknown } }).scene.views = {};
  invalidDomain.sourceContentHash = digestJson(invalidDomain.document);
  assert.throws(() => verifyNativeRenderInput(invalidDomain));
  assert.throws(() => verifyNativeRenderInput({ ...valid, resources: [{ reference: { kind: 'canvas-resource', hash: digest('extra'), mediaType: 'image/png', sizeBytes: 5 }, base64: Buffer.from('extra').toString('base64') }] }), /manifest/);
  assert.throws(() => verifyNativeRenderInput({ ...valid, document: { ...valid.document, url: 'http://127.0.0.1/private' } }));
  const imported = await sceneWithGlb(), resourceInput = nativeRequest(imported.document, { kind: 'scene', format: 'glb', options: {} }, imported.resources);
  assert.deepEqual(verifyNativeRenderInput(resourceInput), resourceInput);
  resourceInput.resources[0]!.base64 = Buffer.alloc(imported.resources[0]!.reference.sizeBytes).toString('base64');
  assert.throws(() => verifyNativeRenderInput(resourceInput), /resource bytes failed integrity/);
});

test('compiled native renderer exports Poster PNG/JPEG/SVG/ordered PDF and Scene PNG/GLB', { timeout: 180_000 }, async () => {
  const renderer = rendererForTest({ maximumConcurrentRenders: 1, assetDirectory });
  const results: unknown[] = [];
  await mkdir(outputDirectory, { recursive: true });
  try {
    const fontFixture = await posterWithFont(), poster = fontFixture.document, pageId = poster.content.scene.pageOrder[0]!;
    for (const format of ['png', 'jpeg', 'svg'] as const) {
      const request = nativeRequest(poster, parseNativeExportSelection({ kind: 'poster', format, options: { pageId } }), fontFixture.resources);
      const result = await renderer.render(request), bytes = Buffer.from(result.base64, 'base64');
      assert.equal(result.rendererVersion, version); assert.equal(result.sha256, digest(bytes));
      assert.equal(result.sourceContentHash, request.sourceContentHash); assert.equal(result.optionsHash, request.optionsHash);
      assert.equal(result.pageCount, 1); assert.match(result.fontSetHash!, /^sha256:[a-f0-9]{64}$/);
      assert.ok(bytes.length > 100); if (format === 'svg') { assert.match(bytes.toString(), /<svg/); assert.doesNotMatch(bytes.toString(), /<script|https?:\/\/[^" ]+\.(?:png|jpg)/); }
      results.push({ ...result, base64: undefined }); await writeFile(join(outputDirectory, `poster.${format}`), bytes);
    }
    // Distinct page sizes make requested ordering independently observable in PDF.
    poster.content.scene.pages['export-second'] = { name: 'Second', background: '#ffffff', childIds: [], size: { width: 400, height: 300 } };
    poster.content.scene.pageOrder.push('export-second');
    const pdf = await renderer.render(nativeRequest(poster, { kind: 'poster', format: 'pdf', options: { pageIds: ['export-second', pageId], quality: .9 } }, fontFixture.resources));
    const pdfBytes = Buffer.from(pdf.base64, 'base64'), parsed = await PDFDocument.load(pdfBytes);
    assert.equal(parsed.getPageCount(), 2); assert.equal(pdf.pageCount, 2);
    assert.ok(parsed.getPage(0).getWidth() < parsed.getPage(1).getWidth());
    results.push({ ...pdf, base64: undefined }); await writeFile(join(outputDirectory, 'poster.pdf'), pdfBytes);
    const overflow = structuredClone(poster);
    const text = Object.values(overflow.content.scene.elements).find(element => element.type === 'text')!;
    text.height = 1;
    await assert.rejects(renderer.render(nativeRequest(overflow, { kind: 'poster', format: 'pdf', options: { pageIds: [pageId], quality: .9 } }, fontFixture.resources)), /文字溢出/);
    const warning = structuredClone(poster);
    const shape = Object.values(warning.content.scene.elements).find(element => element.type === 'shape')!;
    assert.equal(shape.type, 'shape');
    Object.assign(shape, { width: 1080, height: 1440, transform: [1, 0, 0, 1, 0, 0], kind: 'rect', cornerRadius: 0, shadow: { color: '#000000', blur: 4, offsetX: 1, offsetY: 1 } });
    await assert.rejects(renderer.render(nativeRequest(warning, { kind: 'poster', format: 'pdf', options: { pageIds: [pageId], quality: .9 } }, fontFixture.resources)), (error: unknown) => error instanceof NativeRendererError && error.code === 'needs_confirmation' && Array.isArray((error.details as { issues: unknown[] }).issues));
    for (const format of ['png', 'glb'] as const) {
      const fixture = await sceneWithGlb();
      const result = await renderer.render(nativeRequest(fixture.document, parseNativeExportSelection({ kind: 'scene', format, options: format === 'png' ? { width: 640, height: 480, viewId: 'default' } : {} }), fixture.resources));
      const bytes = Buffer.from(result.base64, 'base64'); assert.equal(result.sha256, digest(bytes));
      if (format === 'png') { assert.equal(result.widthPx, 640); assert.equal(result.heightPx, 480); }
      else { assert.equal(bytes.readUInt32LE(4), 2); assert.equal(bytes.readUInt32LE(8), bytes.length); assert.ok(bytes.length > 1000); }
      results.push({ ...result, base64: undefined }); await writeFile(join(outputDirectory, `scene.${format}`), bytes);
    }
    const first = await renderer.render(scenePng()), second = await renderer.render(scenePng());
    assert.equal(first.sha256, second.sha256);
    await assert.rejects(renderer.render({ ...scenePng(), maxOutputBytes: 1 }), /maxOutputBytes/);
    await writeFile(join(outputDirectory, 'report.json'), JSON.stringify({ rendererVersion: version, results }, null, 2));
  } finally { await renderer.close(); }
});

test('native renderer rejects cancelled, timed out and closed work and releases capacity', { timeout: 60_000 }, async () => {
  const renderer = rendererForTest({ maximumConcurrentRenders: 1, assetDirectory });
  const cancelled = new AbortController(); cancelled.abort();
  await assert.rejects(renderer.render(scenePng(), cancelled.signal), (error: unknown) => error instanceof NativeRendererError && error.code === 'native_render_cancelled');
  const active = renderer.render(scenePng());
  await assert.rejects(renderer.render(scenePng()), (error: unknown) => error instanceof NativeRendererError && error.code === 'native_renderer_busy');
  await renderer.close();
  await assert.rejects(active, (error: unknown) => error instanceof NativeRendererError && error.code === 'native_renderer_closed');
  await assert.rejects(renderer.render(scenePng()), /closed/);
  const timeout = rendererForTest({ maximumConcurrentRenders: 1, assetDirectory, timeoutMs: 1 });
  try { await assert.rejects(timeout.render(scenePng()), (error: unknown) => error instanceof NativeRendererError && error.code === 'native_render_timeout'); }
  finally { await timeout.close(); }
});

test('native browser cannot fetch arbitrary origins, local files or unlisted same-origin assets', { timeout: 60_000 }, async () => {
  // This trusted test package actively probes the same route/CSP as the real module.
  const isolatedAssets = await mkdtemp(join(tmpdir(), 'canvas-native-isolation-'));
  assert.ok(resolve(isolatedAssets).startsWith(`${resolve(tmpdir())}${sep}canvas-native-isolation-`));
  await writeFile(join(isolatedAssets, 'entry.js'), `window.canvasNativeRender = async () => {
    for (const url of ['https://example.com/private', 'http://127.0.0.1:9/private', 'file:///etc/passwd', '/missing.js', '/entry.js?secret=1']) {
      let blocked = false; try { await fetch(url); } catch { blocked = true; }
      if (!blocked) return {ok:false,code:'network_allowed',message:url};
    }
    return {ok:false,code:'isolation_verified',message:'All prohibited requests were blocked.'};
  };`);
  const renderer = rendererForTest({ maximumConcurrentRenders: 1, assetDirectory: isolatedAssets });
  try { await assert.rejects(renderer.render(scenePng()), (error: unknown) => error instanceof NativeRendererError && error.code === 'isolation_verified'); }
  finally { await renderer.close(); await rm(isolatedAssets, { recursive: true, force: true }); }
});
