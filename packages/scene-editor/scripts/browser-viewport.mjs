import assert from 'node:assert/strict';
import {readFile, writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';

/** Real renderer regression alongside the compiled editor's user-interaction checks. */
export async function runViewportChecks(browser, baseURL, output) {
  const page = await browser.newPage({viewport: {width: 900, height: 700}, deviceScaleFactor: 1}), errors = [];
  const report = {
    status: 'running', startedAt: new Date().toISOString(), browser: browser.version(),
    limitations: ['Real WebGL renderer with local fixture assets and TransformControls events; no pointer-driven gesture or production host.', 'Resource identity and lifecycle assertions; no timing or hardware GPU performance claim.'],
  };
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => {if (message.type() === 'error') errors.push(message.text());});
  try {
    await page.goto(`${baseURL}/test/viewport-incremental.html`);
    await page.waitForFunction(() => typeof globalThis.sceneViewportProbe === 'function');
    const rawBytes = [...await readFile(new URL('../test/fixtures/hierarchy-box.glb', import.meta.url))];
    const result = await page.evaluate(bytes => globalThis.sceneViewportProbe(bytes), rawBytes);
    assert.equal(result.checks.length, 10); assert.deepEqual(result.errors, []); assert.deepEqual(errors, []);
    Object.assign(report, result, {status: 'passed', consoleErrors: errors});
    console.log(`Scene viewport incrementality passed; ${result.checks.length} checks; no console/page errors`);
    return result.checks;
  } catch (error) {
    Object.assign(report, {status: 'failed', consoleErrors: errors, error: error instanceof Error ? error.stack : String(error)});
    await page.screenshot({path: resolve(output, 'viewport-failure.png')}); throw error;
  } finally {
    report.finishedAt = new Date().toISOString();
    await writeFile(resolve(output, 'viewport-report.json'), JSON.stringify(report, null, 2) + '\n');
    await page.close();
  }
}
