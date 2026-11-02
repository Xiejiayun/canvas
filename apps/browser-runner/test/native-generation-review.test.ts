import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { nativeGenerationFixture } from '../../../scripts/test-support/native-generation.js';
import { emptyNativeGenerationDocument, generateNativeArtifact } from '../../../packages/product-runtime/src/native-artifact-generation.js';
import { HttpNativeExportRenderer } from '../../../packages/product-runtime/src/native-export-renderer.js';
import { RenderedNativeGenerationReviewer } from '../../../packages/product-runtime/src/native-generation-review.js';
import type { PrototypeGenerationCheckpoint } from '../../../packages/product-runtime/src/prototype-generation-provider.js';
import { createNativeRenderer, nativeEngine } from '../src/native-renderer.js';
import { createBrowserRunnerServer } from '../src/server.js';
import { nativeRequest } from '../scripts/native-smoke-fixtures.js';

const base = { prototypeId: 'native-review', intent: 'Create a useful editable draft', now: '2026-11-02T00:00:00.000Z' };

test('real HTTP native review rejects off-camera, off-page and overflowing results and repairs a durable candidate', { timeout: 180_000 }, async () => {
  const nativeRenderer = createNativeRenderer(nativeEngine(process.env['BROWSER_RUNNER_NATIVE_ENGINE']), { maximumConcurrentRenders: 1,
    assetDirectory: fileURLToPath(new URL('../dist/native-renderer/', import.meta.url)) });
  const app = createBrowserRunnerServer({ token: 'native-review-controlled-test-token', nativeRenderer,
    manager: { async create() { throw new Error('unused'); }, async execute() { throw new Error('unused'); }, async close() { return false; }, async closeAll() {} },
    renderer: { async render() { throw new Error('unused'); }, async close() {} } });
  const address = await app.listen({ host: '127.0.0.1', port: 0 });
  const client = new HttpNativeExportRenderer({ baseUrl: address, tokenFile: 'test-only', readToken: async () => 'native-review-controlled-test-token', timeoutMs: 60_000 });
  const images: Array<{ filename: string; bytes: Uint8Array }> = [];
  const reviewer = new RenderedNativeGenerationReviewer({ async render(input) {
    const result = await client.render(input);
    images.push({ filename: `${images.length + 1}-${input.job.kind}.png`, bytes: result.bytes });
    return result;
  } });
  const evidence: unknown[] = [];
  try {
    for (const kind of ['scene', 'poster'] as const) {
      const document = nativeGenerationFixture({ ...base, document: emptyNativeGenerationDocument({ ...base, kind }), editScope: { scope: 'document', pageId: '', objectIds: [] } }).document;
      const valid = await reviewer.review(document); assert.equal(valid.approved, true, JSON.stringify(valid));
      const invisible = structuredClone(document);
      if (invisible.kind === 'scene') invisible.content.scene.views['default'] = { name: 'Looking away', projection: 'perspective', position: [0, 50, 0], target: [0, 100, 0], fovDegrees: 45 };
      else for (const element of Object.values(invisible.content.scene.elements)) element.transform[4] = 10000;
      const blank = await reviewer.review(invisible); assert.equal(blank.approved, false, JSON.stringify(blank));
      evidence.push({ kind, valid, blank });
      if (document.kind === 'poster') {
        const overflowing = structuredClone(document); overflowing.content.scene.elements['headline']!.height = 1;
        const rejected = await reviewer.review(overflowing); assert.equal(rejected.approved, false); evidence.push({ kind, overflow: rejected });
        let calls = 0, checkpoint: PrototypeGenerationCheckpoint | undefined;
        const result = await generateNativeArtifact({ id: 'controlled-native-model', async generate() { throw new Error('unused'); }, async editNative(input) {
          calls++;
          if (calls === 1) return { document: overflowing, providerId: 'controlled-native-model', summary: 'overflowing fixture' };
          assert.deepEqual(input.document, checkpoint!.nativeDocument); assert.equal(input.document.kind, 'poster');
          const repaired = structuredClone(input.document);
          if (repaired.kind === 'poster') repaired.content.scene.elements['headline']!.height = 240;
          return { document: repaired, providerId: 'controlled-native-model', summary: 'repair text frame' };
        } }, { ...base, kind, reviewer, onCheckpoint: async value => { checkpoint = value; } });
        assert.equal(calls, 2); assert.ok(checkpoint!.nativeRenderCheck); assert.deepEqual(result.document, document);
        evidence.push({ repairCalls: calls, renderCheck: checkpoint!.nativeRenderCheck, warnings: result.progress.warnings });
      }
    }
    const tilePoster = emptyNativeGenerationDocument({ ...base, kind: 'poster' }); assert.equal(tilePoster.kind, 'poster');
    if (tilePoster.kind !== 'poster') throw new Error('Poster fixture required');
    if (tilePoster.content.scene.schemaVersion !== 3) throw new Error('Generation uses Poster v3');
    tilePoster.content.scene.pages['page-1']!.size = { width: 64, height: 130 };
    tilePoster.content.scene.pages['page-1']!.childIds = ['tile-patch'];
    tilePoster.content.scene.elements['tile-patch'] = { type: 'shape', name: 'Across comparison rows', transform: [1, 0, 0, 1, 10, 60], width: 20, height: 20,
      opacity: 1, locked: false, hidden: false, kind: 'rect', fill: '#000000', stroke: '#000000', strokeWidth: 0, cornerRadius: 0 };
    const tileCheck = await nativeRenderer.render({ ...nativeRequest(tilePoster, { kind: 'poster', format: 'png', options: { pageId: 'page-1', scale: 1 } }), inspectContent: true });
    assert.deepEqual(tileCheck.contentInspection, { visiblePixels: 400, totalPixels: 64 * 130 });
    evidence.push({ tiledComparison: tileCheck.contentInspection });
    const output = fileURLToPath(new URL('../../../output/native-generation-review/', import.meta.url));
    await mkdir(output, { recursive: true });
    for (const image of images) await writeFile(`${output}/${image.filename}`, image.bytes);
    await writeFile(`${output}/summary.json`, JSON.stringify({ realBrowser: true, model: 'controlled fixture', images: images.map(image => image.filename), evidence }, null, 2));
  } finally { await app.close(); await nativeRenderer.close(); }
});
