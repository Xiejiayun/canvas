import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {mkdir, writeFile} from 'node:fs/promises';
import {dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createServer} from 'vite';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..'), workspace = resolve(root, '../..');
const require = createRequire(process.argv[2] ? resolve(process.argv[2], 'package.json') : import.meta.url);
const {chromium} = require('playwright');
assert.equal(require('playwright/package.json').version, '1.61.1', 'Use the exact Canvas Playwright version');
const output = resolve(workspace, 'output/poster-editor-browser'); await mkdir(output, {recursive: true});
const server = await createServer({root, configFile: false, plugins: [{name: 'compiled-editor-under-test', enforce: 'pre', resolveId(source, importer) {if (source === '../src/index.js' && importer?.replaceAll('\\', '/').endsWith('/test/browser-harness.tsx')) return resolve(root, 'dist/entry.js');}}], server: {port: 4182, strictPort: true, host: '127.0.0.1', fs: {allow: [workspace]}}});
await server.listen();
const browser = await chromium.launch({headless: true});
const page = await browser.newPage({viewport: {width: 1560, height: 1100}}), errors = [];
page.on('pageerror', error => errors.push(error.message));
page.on('console', message => {if (message.type() === 'error') errors.push(message.text());});
try {
  await page.goto('http://127.0.0.1:4182/test/browser.html');
  await page.getByTestId('poster-editor').waitFor({timeout: 60000});
  await page.locator('.canvas-loading').waitFor({state: 'hidden', timeout: 60000});
  assert.equal(await page.locator('.canvas-error').count(), 0);
  await page.screenshot({path: resolve(output, 'editor-loaded.png')});
  const countBeforeImmediateKey = await page.getByTestId('poster-editor').getAttribute('data-element-count');
  await page.keyboard.press('r');
  assert.equal(Number(await page.getByTestId('poster-editor').getAttribute('data-element-count')), Number(countBeforeImmediateKey) + 1);
  assert.equal(await page.getByRole('button', {name: '添加元素评论', exact: true}).count(), 0);
  await page.getByRole('button', {name: '键盘快捷键', exact: true}).click();
  await page.getByRole('dialog', {name: '键盘快捷键'}).waitFor();
  await page.keyboard.press('Delete');
  assert.equal(Number(await page.getByTestId('poster-editor').getAttribute('data-element-count')), Number(countBeforeImmediateKey) + 1);
  const escapesBeforeModal = await page.evaluate(() => globalThis.posterBrowserTest.hostEscapes());
  await page.keyboard.press('Escape');
  await page.getByRole('dialog', {name: '键盘快捷键'}).waitFor({state: 'hidden'});
  assert.equal(await page.evaluate(() => globalThis.posterBrowserTest.hostEscapes()), escapesBeforeModal);
  await page.keyboard.press('Escape');
  assert.equal(await page.evaluate(() => globalThis.posterBrowserTest.hostEscapes()), escapesBeforeModal);
  await page.keyboard.press('Escape');
  assert.equal(await page.evaluate(() => globalThis.posterBrowserTest.hostEscapes()), escapesBeforeModal + 1);
  await page.keyboard.press('Control+z');
  assert.equal(await page.getByTestId('poster-editor').getAttribute('data-element-count'), countBeforeImmediateKey);
  const pages = await page.locator('.page-tab').count(); assert.equal(pages, 6);
  await page.locator('.page-tab').nth(1).click();
  await page.getByTestId('poster-editor').locator('input[aria-label="页面名称"]').fill('第二页中文整合验证');
  await page.getByRole('button', {name: '图层', exact: true}).click();
  const textId = await page.evaluate(() => {
    const scene = globalThis.posterBrowserTest.value().content.scene, pageId = scene.pageOrder[1];
    const find = ids => {for (const id of ids) {const element = scene.elements[id]; if (element.type === 'text' && /[\u4e00-\u9fff]/.test(element.text)) return id; if (element.type === 'group') {const found = find(element.childIds); if (found) return found;}}};
    return find(scene.pages[pageId].childIds);
  });
  assert.ok(textId);
  await page.getByTestId(`layer-${textId}`).click(); await page.getByRole('button', {name: '编辑富文本与弧文…', exact: true}).click();
  const textarea = page.getByLabel('富文本内容', {exact: true}), dialog = page.getByRole('dialog', {name: '富文本编辑'});
  await textarea.dispatchEvent('compositionstart', {data: ''}); await textarea.fill('中文');
  assert.equal(await dialog.getByRole('button', {name: '完成编辑', exact: true}).isDisabled(), true);
  assert.equal(await page.evaluate(() => globalThis.posterBrowserTest.canClose()), false);
  await textarea.dispatchEvent('compositionend', {data: '中文'});
  await page.getByLabel('文字样式范围', {exact: true}).selectOption('whole'); await page.getByLabel('富文本字体', {exact: true}).selectOption('noto-regular');
  await dialog.getByRole('button', {name: '完成编辑', exact: true}).click();
  await page.getByTestId('save-version').click();
  await page.waitForFunction(() => globalThis.posterBrowserTest.value().content.scene.pages[globalThis.posterBrowserTest.value().content.scene.pageOrder[1]].name === '第二页中文整合验证');
  assert.match(await page.locator('.save-state').innerText(), /已保存为 #[0-9a-f]{8}$/i);
  assert.equal(await page.evaluate(id => globalThis.posterBrowserTest.value().content.scene.elements[id].text, textId), '中文');
  assert.equal(await page.evaluate(id => globalThis.posterBrowserTest.value().content.scene.elements[id].defaultStyle.fontId, textId), 'noto-regular');
  assert.equal(await page.evaluate(() => globalThis.posterBrowserTest.boardUndo()), 0);
  await page.getByTestId('placement-1').click(); await page.getByTestId('poster-editor').waitFor();
  assert.equal(await page.getByTestId('poster-editor').getAttribute('data-dirty'), 'false');
  await page.getByTestId('placement-0').click(); await page.getByTestId('poster-editor').waitFor();
  await page.locator('.page-tab').nth(1).click();
  assert.equal(await page.getByLabel('页面名称', {exact: true}).inputValue(), '第二页中文整合验证');
  await page.getByLabel('页面名称', {exact: true}).fill('未保存草稿恢复验证');
  await page.getByTestId('close-editor').click();
  await page.getByTestId('poster-preview-page-indicator').waitFor();
  assert.equal(await page.getByTestId('poster-preview-page-indicator').innerText(), '1 / 6');
  await page.getByRole('button', {name: '下一页', exact: true}).click();
  assert.equal(await page.getByTestId('poster-preview-page-indicator').innerText(), '2 / 6');
  assert.equal(await page.getByTestId('poster-preview-page-title').innerText(), '第二页中文整合验证');
  await page.evaluate(() => globalThis.posterBrowserTest.setPreviewWidth(1200));
  await page.locator('.canvas-poster-preview img.page-preview').waitFor({timeout: 60000});
  await page.evaluate(() => globalThis.posterBrowserTest.setPreviewWidth(280));
  await page.getByTestId('reopen-editor').click();
  await page.getByTestId('poster-editor').waitFor(); await page.locator('.canvas-loading').waitFor({state: 'hidden', timeout: 60000});
  await page.keyboard.press('Control+z');
  await page.locator('.page-tab').nth(1).click();
  assert.equal(await page.getByLabel('页面名称', {exact: true}).inputValue(), '第二页中文整合验证');
  assert.equal(await page.evaluate(() => globalThis.posterBrowserTest.boardUndo()), 0);
  await page.getByTestId('outside-input').focus(); await page.keyboard.press('Control+z');
  assert.equal(await page.evaluate(() => globalThis.posterBrowserTest.boardUndo()), 1);
  const beforeWrites = await page.evaluate(() => {globalThis.posterBrowserTest.setOnline(false); return globalThis.posterBrowserTest.stagedWrites();});
  const imageBase64 = await page.evaluate(() => {const canvas = globalThis.document.createElement('canvas'); canvas.width = 16; canvas.height = 16; const context = canvas.getContext('2d'); context.fillStyle = '#ee6644'; context.fillRect(0, 0, 16, 16); return canvas.toDataURL('image/png').split(',')[1];});
  await page.getByTestId('image-upload').setInputFiles({name: 'offline-new-image.png', mimeType: 'image/png', buffer: Buffer.from(imageBase64, 'base64')});
  await page.waitForFunction(() => globalThis.posterBrowserTest.projection()?.resourceState === 'local-only');
  assert.equal(await page.evaluate(() => globalThis.posterBrowserTest.projection().content), null);
  assert.equal(await page.evaluate(() => globalThis.posterBrowserTest.stagedWrites()), beforeWrites);
  await page.getByTestId('close-editor').click();
  const retained = await page.evaluate(() => JSON.stringify(globalThis.posterBrowserTest.storedDraft()));
  await page.evaluate(() => {globalThis.posterBrowserTest.setReadsOffline(true); globalThis.posterBrowserTest.pauseLoading();});
  await page.getByTestId('reopen-editor').click(); await page.getByRole('status', {name: ''}).waitFor();
  assert.equal(await page.evaluate(() => JSON.stringify(globalThis.posterBrowserTest.draft())), retained);
  await page.getByTestId('close-editor').click(); await page.evaluate(() => globalThis.posterBrowserTest.resumeLoading());
  assert.equal(await page.evaluate(() => JSON.stringify(globalThis.posterBrowserTest.storedDraft())), retained);
  const readsBeforeReopen = await page.evaluate(() => globalThis.posterBrowserTest.resourceReads());
  await page.getByTestId('reopen-editor').click(); await page.getByTestId('poster-editor').waitFor();
  assert.equal(await page.evaluate(() => globalThis.posterBrowserTest.resourceReads()), readsBeforeReopen);
  await page.getByTestId('save-version').click();
  await page.getByRole('alert').filter({hasText: 'test upload offline'}).waitFor();
  assert.equal(await page.getByTestId('poster-editor').getAttribute('data-dirty'), 'true');
  await page.evaluate(() => {globalThis.posterBrowserTest.setOnline(true); globalThis.posterBrowserTest.setReadsOffline(false);});
  await page.getByTestId('save-version').click();
  await page.waitForFunction(() => Object.values(globalThis.posterBrowserTest.value().content.scene.elements).some(element => element.name === 'offline-new-image.png'));
  assert.equal(await page.getByTestId('poster-editor').getAttribute('data-dirty'), 'false');
  for (const format of ['poster', 'png', 'jpeg', 'svg', 'pdf']) {
    const before = await page.evaluate(() => globalThis.posterBrowserTest.downloads.length);
    await page.getByLabel('导出格式', {exact: true}).selectOption(format); await page.getByTestId('export').click();
    // Multi-page SVG requires explicit batch confirmation.
    if (format === 'svg') {
      const dialog = page.getByRole('dialog');
      await Promise.race([dialog.waitFor({timeout: 60000}), page.waitForFunction(n => globalThis.posterBrowserTest.downloads.length > n, before, {timeout: 60000})]);
      if (await dialog.isVisible()) await dialog.getByRole('button', {name: /下载/}).first().click();
    }
    if (format === 'pdf') {
      await page.getByRole('button', {name: /确认并下载全部.*PDF/}).waitFor({timeout: 120000});
      await page.getByRole('button', {name: /确认并下载全部.*PDF/}).click();
    }
    await page.waitForFunction(n => globalThis.posterBrowserTest.downloads.length > n, before, {timeout: 60000});
  }
  const downloads = await page.evaluate(() => globalThis.posterBrowserTest.downloads);
  await page.getByRole('button', {name: '关闭 PDF 导出', exact: true}).click();
  for (const file of downloads) await writeFile(resolve(output, file.filename), Buffer.from(file.base64, 'base64'));
  const native = downloads.find(file => file.filename.endsWith('.poster')); assert.ok(native);
  await page.locator('.page-tab').nth(1).click(); await page.getByLabel('页面名称', {exact: true}).fill('Before native import');
  await page.getByTestId('native-upload').setInputFiles({name: native.filename, mimeType: native.contentType, buffer: Buffer.from(native.base64, 'base64')});
  await page.waitForFunction(() => globalThis.document.querySelector('input[aria-label="页面名称"]')?.value === '第二页中文整合验证');
  await page.locator('.canvas-poster-editor').first().focus(); await page.keyboard.press('Control+z');
  assert.equal(await page.getByLabel('页面名称', {exact: true}).inputValue(), 'Before native import');
  await page.keyboard.press('Control+Shift+z');
  assert.equal(await page.getByLabel('页面名称', {exact: true}).inputValue(), '第二页中文整合验证');
  assert.equal(errors.length, 0, errors.join('\n'));
  await page.screenshot({path: resolve(output, 'editor-after-roundtrip.png')});
  const pdf = downloads.find(file => file.contentType === 'application/pdf');
  assert.ok(pdf); assert.equal(Buffer.from(pdf.base64, 'base64').subarray(0, 5).toString(), '%PDF-');
  const exportOptionsCheck = await page.evaluate(async () => {
    const saved = structuredClone(globalThis.posterBrowserTest.value().content);
    const pageId = saved.scene.pageOrder[0];
    const transparentPng = await globalThis.posterBrowserTest.exportContent(saved, {format: 'png', pageId, transparent: true});
    const transparentSvg = await globalThis.posterBrowserTest.exportContent(saved, {format: 'svg', pageId, transparent: true});
    const shadowContent = structuredClone(saved);
    const pageSize = shadowContent.scene.pages[pageId].size ?? shadowContent.scene.pageSize;
    shadowContent.scene.elements['test-heavy-shadow'] = {
      type: 'shape', name: 'Heavy shadow', kind: 'rect',
      width: pageSize.width, height: pageSize.height,
      transform: [1, 0, 0, 1, 0, 0], opacity: 1, hidden: false, locked: false,
      fill: '#112233', stroke: 'transparent', strokeWidth: 0, cornerRadius: 0,
      ...(shadowContent.scene.schemaVersion === 4 ? {blendMode: 'normal'} : {}),
      shadow: {color: '#00000099', blur: 80, offsetX: 20, offsetY: 20},
    };
    shadowContent.scene.pages[pageId].childIds.push('test-heavy-shadow');
    let unconfirmedCode = null;
    try {
      await globalThis.posterBrowserTest.exportContent(shadowContent, {format: 'pdf', pageIds: [pageId]});
    } catch (err) {
      unconfirmedCode = globalThis.posterBrowserTest.isReviewRequiredError(err);
    }
    const confirmedPdf = await globalThis.posterBrowserTest.exportContent(shadowContent, {format: 'pdf', pageIds: [pageId], confirmIssues: true});
    return {
      pngMedia: transparentPng.mediaType,
      pngBytes: transparentPng.bytes.length,
      svgText: new TextDecoder().decode(transparentSvg.bytes).slice(0, 400),
      unconfirmedCode,
      pdfHeader: new TextDecoder().decode(confirmedPdf.bytes.subarray(0, 5)),
    };
  });
  assert.equal(exportOptionsCheck.pngMedia, 'image/png');
  assert.ok(exportOptionsCheck.pngBytes > 100);
  assert.match(exportOptionsCheck.svgText, /<svg/);
  assert.equal(exportOptionsCheck.unconfirmedCode, 'needs_confirmation');
  assert.equal(exportOptionsCheck.pdfHeader, '%PDF-');
  const report = {playwright: require('playwright/package.json').version, pages, formats: downloads.map(file => file.contentType), errors, results: ['real fonts/WASM/photos', 'six pages', 'second-page Chinese rich text/IME/font change', 'save CAS/reopen', 'independent placement B', 'draft restore/keyboard undo ownership', 'offline image draft/reopen/online save', 'close during loading preserves original envelope', 'native import/edit/undo/redo', 'native/PNG/JPEG/SVG/PDF exports']};
  await writeFile(resolve(output, 'report.json'), JSON.stringify(report, null, 2)); console.log(JSON.stringify(report));
} catch (error) {
  await page.screenshot({path: resolve(output, 'failure.png')});
  await writeFile(resolve(output, 'failure.json'), JSON.stringify({error: String(error), pageErrors: errors, text: await page.locator('body').innerText()}, null, 2));
  throw error;
} finally {await browser.close(); await server.close();}
