import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { nativeGenerationFixture, nativeGenerationOperations } from '../../../scripts/test-support/native-generation.js';
import { startNativeModelHttpFixture } from '../../../scripts/test-support/native-model-http.js';
import { tableInput, tableProvider } from '../../../scripts/test-support/scene-modeling.js';
import { applyNativeArtifactEditOperations } from '../../../packages/editable-artifact-contracts/src/index.js';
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
        assert.match(rejected.feedback, /headline/); assert.match(rejected.feedback, /requiredHeight/);
        assert.match(rejected.feedback, /"horizontal":false/); assert.match(rejected.feedback, /"vertical":true/);
        const tracked = structuredClone(document), headline = tracked.content.scene.elements['headline'];
        assert.ok(headline?.type === 'text' && 'defaultStyle' in headline);
        const horizontalText = 'W';
        headline.text = horizontalText;
        headline.width = 20;
        headline.runs = [{ start: 0, end: horizontalText.length, style: { ...headline.defaultStyle } }];
        const horizontal = await reviewer.review(tracked);
        assert.equal(horizontal.approved, false); assert.match(horizontal.feedback, /"horizontal":true/); assert.match(horizontal.feedback, /"vertical":false/);
        assert.match(horizontal.feedback, /widen the text box/i);
        let horizontalRepairs = 0;
        const trackedRepair = await generateNativeArtifact({ id: 'tracked-repair', async generate() { throw new Error('unused'); }, async editNative(input) {
          horizontalRepairs++; assert.deepEqual(input.document, tracked);
          assert.match(input.intent, /"horizontal":true/); assert.match(input.intent, /focused repair/);
          const fixed = applyNativeArtifactEditOperations(input.document, [{ type: 'updateStyle', elementId: 'headline', patch: { width: 920 } }], input.editScope, input.now);
          return { document: fixed, providerId: 'tracked-repair', summary: 'Repair only text box width' };
        } }, { ...base, kind: 'poster', reviewer, resumeCheckpoint: { version: 1, prototypeId: base.prototypeId, providerId: 'tracked-repair', tasks: [], progress: { steps: [], sources: [] }, nativeDocument: tracked } });
        assert.equal(horizontalRepairs, 1); assert.equal(trackedRepair.progress.steps[2]!.status, 'complete');
        assert.ok(trackedRepair.document.kind === 'poster');
        const expectedTracked = structuredClone(tracked.content); expectedTracked.scene.elements['headline'] = { ...headline, width: 920 };
        assert.deepEqual(trackedRepair.document.content, expectedTracked);
        evidence.push({ horizontalOverflow: horizontal, horizontalRepairs, retainedAllOtherContent: true });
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

        const multiSecondText = '另一页的标题';
        const baseHeadline = overflowing.content.scene.elements['headline'];
        assert.ok(baseHeadline?.type === 'text' && 'defaultStyle' in baseHeadline);
        const multiOverflow = applyNativeArtifactEditOperations(overflowing, [
          { type: 'addPage', pageId: 'page-2', name: 'Another overflowing page', background: '#ffffff' },
          { type: 'addElement', pageId: 'page-2', elementId: 'second-headline', element: { ...baseHeadline, text: multiSecondText, runs: [{ start: 0, end: multiSecondText.length, style: { ...baseHeadline.defaultStyle } }] } },
          { type: 'addPage', pageId: 'page-3', name: 'Valid page', background: '#ffffff' },
          { type: 'addElement', pageId: 'page-3', elementId: 'third-headline', element: document.content.scene.elements['headline'] },
        ], { scope: 'document', pageId: '', objectIds: [] }, base.now);
        const allDefects = await reviewer.review(multiOverflow);
        assert.equal(allDefects.approved, false); assert.equal(allDefects.renderApproved, undefined);
        assert.match(allDefects.feedback, /page-1/); assert.match(allDefects.feedback, /page-2/);
        assert.match(allDefects.feedback, /second-headline/);
        let repairCalls = 0;
        const recovered = await generateNativeArtifact({ id: 'targeted-repair', async generate() { throw new Error('unused'); }, async editNative(input) {
          repairCalls++;
          assert.match(input.intent, /second-headline/); assert.match(input.intent, /page-1/);
          const repaired = structuredClone(input.document); assert.equal(repaired.kind, 'poster');
          if (repaired.kind !== 'poster') throw new Error('Poster required');
          for (const id of ['headline', 'second-headline']) repaired.content.scene.elements[id]!.height = 240;
          return { document: repaired, providerId: 'targeted-repair', summary: 'Repair both reported frames' };
        } }, { ...base, kind: 'poster', reviewer, resumeCheckpoint: { version: 1, prototypeId: base.prototypeId, providerId: 'targeted-repair', tasks: [], progress: { steps: [], sources: [] }, nativeDocument: multiOverflow } });
        assert.equal(repairCalls, 1, 'one repair receives defects from every page');
        assert.equal(recovered.progress.steps[2]!.status, 'complete');
        assert.equal(recovered.document.kind === 'poster' && recovered.document.content.scene.pageOrder.length, 3);
      }
    }
    const tilePoster = emptyNativeGenerationDocument({ ...base, kind: 'poster' }); assert.equal(tilePoster.kind, 'poster');
    if (tilePoster.kind !== 'poster') throw new Error('Poster fixture required');
    if (tilePoster.content.scene.schemaVersion !== 4) throw new Error('Generation uses Poster v4');
    tilePoster.content.scene.pages['page-1']!.size = { width: 64, height: 130 };
    tilePoster.content.scene.pages['page-1']!.childIds = ['tile-patch'];
    tilePoster.content.scene.elements['tile-patch'] = { type: 'shape', name: 'Across comparison rows', transform: [1, 0, 0, 1, 10, 60], width: 20, height: 20,
      opacity: 1, locked: false, hidden: false, blendMode: 'normal', kind: 'rect', fill: '#000000', stroke: '#000000', strokeWidth: 0, cornerRadius: 0 };
    const tileCheck = await nativeRenderer.render({ ...nativeRequest(tilePoster, { kind: 'poster', format: 'png', options: { pageId: 'page-1', scale: 1 } }), inspectContent: true });
    assert.deepEqual(tileCheck.contentInspection, { visiblePixels: 400, totalPixels: 64 * 130 });
    evidence.push({ tiledComparison: tileCheck.contentInspection });
    let semanticCheckpoint: PrototypeGenerationCheckpoint | undefined;
    const requiredCopy = '夏日音乐节', semanticImageStart = images.length;
    const model = await startNativeModelHttpFixture(call => {
      assert.equal(call.document.kind, 'poster');
      assert.equal(call.originalDocument, null, 'fresh generation and repairs must not use the candidate as factual evidence');
      if (call.sequence === 1) return { summary: 'Controlled wrong-subject fixture', operations: nativeGenerationOperations('poster') };
      assert.deepEqual(call.document, semanticCheckpoint!.nativeDocument);
      assert.match(call.intent, /wrong event/);
      return { summary: 'Correct the requested headline', operations: [{ type: 'updateText', elementId: 'headline', text: requiredCopy }] };
    }, call => {
      assert.equal(call.document.kind, 'poster');
      if (call.document.kind !== 'poster') throw new Error('Poster required');
      if (call.intent === 'Review both pages') return { approved: call.selection.kind === 'poster' && call.selection.pageId === 'page-1', feedback: 'Controlled model flags the second page for incomplete event content.' };
      assert.equal(call.intent, `Create an event poster titled ${requiredCopy}`);
      assert.deepEqual(call.document, semanticCheckpoint!.nativeDocument, 'the candidate is durable before the HTTP model review');
      const headline = call.document.content.scene.elements['headline']; assert.equal(headline?.type, 'text');
      const approved = headline?.type === 'text' && headline.text === requiredCopy;
      return { approved, feedback: approved ? 'Controlled model: the screenshot contains the requested event headline.' : 'Controlled model: the screenshot headline is for the wrong event; use the requested headline.' };
    });
    try {
      const provider = model.accountModels('review-owner').providerFor('review-owner');
      const generated = await generateNativeArtifact(provider, { ...base, kind: 'poster', intent: `Create an event poster titled ${requiredCopy}`, reviewer,
        onCheckpoint: async checkpoint => { semanticCheckpoint = checkpoint; } });
      assert.equal(model.calls.length, 2); assert.equal(model.reviewCalls.length, 2);
      assert.ok(semanticCheckpoint!.nativeQualityCheck); assert.ok(generated.progress.steps.every(step => step.status === 'complete'));
      assert.equal(images.length, semanticImageStart + 2);
      for (let index = 0; index < 2; index++) assert.equal(model.reviewCalls[index]!.image.base64, Buffer.from(images[semanticImageStart + index]!.bytes).toString('base64'));
      assert.notEqual(model.reviewCalls[0]!.image.base64, model.reviewCalls[1]!.image.base64, 'the repaired copy must change the actual rendered screenshot');
      assert.equal(generated.document.kind, 'poster');
      if (generated.document.kind !== 'poster') throw new Error('Poster required');
      const secondPageText = 'Second page';
      const generatedHeadline = generated.document.content.scene.elements['headline'];
      assert.ok(generatedHeadline?.type === 'text' && 'defaultStyle' in generatedHeadline);
      const multiPage = applyNativeArtifactEditOperations(generated.document, [
        { type: 'addPage', pageId: 'page-2', name: 'Second page', background: '#102C29' },
        { type: 'addElement', pageId: 'page-2', elementId: 'second-headline', element: { ...generatedHeadline, text: secondPageText, runs: [{ start: 0, end: secondPageText.length, style: { ...generatedHeadline.defaultStyle } }] } },
      ], { scope: 'document', pageId: '', objectIds: [] }, base.now);
      const multi = await reviewer.review(multiPage, undefined, { intent: 'Review both pages', originalDocument: generated.document, review: provider.reviewNative.bind(provider) });
      assert.equal(multi.approved, false); assert.equal(multi.renderApproved, true); assert.equal(multi.qualityApproved, false); assert.match(multi.feedback, /page-2/);
      assert.deepEqual(model.reviewCalls.slice(2).map(call => call.selection), [{ kind: 'poster', pageId: 'page-1' }, { kind: 'poster', pageId: 'page-2' }]);
      for (const call of model.reviewCalls.slice(2)) assert.deepEqual(call.originalDocument, generated.document, 'original facts traverse real HTTP separately from the rendered multi-page candidate');
      evidence.push({ semanticReview: { model: 'controlled HTTP model, not live inference', editCalls: model.calls.length, imageReviewCalls: model.reviewCalls.length,
        requiredCopy, qualityCheck: semanticCheckpoint!.nativeQualityCheck, multiPage: multi } });
    } finally { await model.close(); }
    const start = images.length;
    const reviewed: string[] = [];
    const table = await generateNativeArtifact(tableProvider({ async reviewNative(input) {
      assert.equal(input.document.kind, 'scene');
      assert.match(input.context!, /White matte table/);
      if (reviewed.length) assert.match(input.context!, /temporary side camera/);
      reviewed.push(input.image.base64);
      return { approved: true, feedback: 'Controlled review of real WebGL views' };
    } }), { ...tableInput, reviewer });
    assert.equal(table.document.kind, 'scene');
    assert.equal(table.document.content.scene.views.default!.name, '产品主视角');
    assert.equal(images.length, start + 2);
    assert.deepEqual(reviewed, images.slice(start).map(image => Buffer.from(image.bytes).toString('base64')));
    assert.notEqual(reviewed[0], reviewed[1]);
    assert.ok(table.progress.steps.every(step => step.status === 'complete'));
    evidence.push({ sceneViews: images.slice(start).map(image => image.filename), geometry: table.progress.steps.find(step => step.id === 'scene-geometry') });
    const output = fileURLToPath(new URL('../../../output/native-generation-review/', import.meta.url));
    await mkdir(output, { recursive: true });
    for (const image of images) await writeFile(`${output}/${image.filename}`, image.bytes);
    await writeFile(`${output}/summary.json`, JSON.stringify({ realBrowser: true, model: 'controlled fixture', images: images.map(image => image.filename), evidence }, null, 2));
  } finally { await app.close(); await nativeRenderer.close(); }
});
