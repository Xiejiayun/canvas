/* global window */
import assert from "node:assert/strict";
import console from "node:console";
import { mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../.."), output = resolve(process.env.CANVAS_NATIVE_DESKTOP_OUTPUT ?? join(root, "output/desktop-native-artifacts"));
const require = createRequire(join(root, "apps/desktop/package.json")), runner = createRequire(join(root, "apps/browser-runner/package.json"));
const { _electron: electron } = runner("playwright"), { build } = createRequire(require.resolve("tsup"))("esbuild");
await mkdir(output, { recursive: true });
const userData = join(output, `user-data-${Date.now()}`); await mkdir(userData);
const fixturePath = join(output, "fixtures.mjs");
await build({ entryPoints: [join(root, "apps/desktop/scripts/native-artifact-smoke-fixtures.ts")], outfile: fixturePath, bundle: true, format: "esm", platform: "node", target: "node24", logLevel: "silent" });
const fixtures = await (await import(pathToFileURL(fixturePath).href)).prepareFixtures(root);
const report = { checks: [], pageErrors: [], consoleErrors: [], networkRequests: [], userData };
const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
let application, page;
function check(message) { report.checks.push(message); console.log(`PASS ${message}`); }
async function launch() {
  application = await electron.launch({ executablePath: require("electron"), args: [join(root, "apps/desktop/dist/main/index.js"), `--user-data-dir=${userData}`, "--use-angle=swiftshader-webgl", "--enable-unsafe-swiftshader"], env, timeout: 60000 });
  page = await application.firstWindow({ timeout: 60000 });
  page.on("pageerror", error => report.pageErrors.push(error.message));
  page.on("console", message => { if (message.type() === "error") report.consoleErrors.push(message.text()); });
  page.on("request", request => { if (/^https?:/u.test(request.url())) report.networkRequests.push(request.url()); });
  await page.context().setOffline(true);
  await page.waitForFunction(() => window.canvasDesktop?.artifacts?.mutate !== undefined, { timeout: 60000 });
}
async function openScene() {
  await page.getByText("Native artifact smoke", { exact: true }).first().click();
  await page.getByRole("button", { name: "Open Scene", exact: true }).click();
  await page.getByRole("dialog", { name: "场景编辑器", exact: true }).waitFor();
  await page.locator(".canvas-scene-editor .viewport canvas").waitFor({ timeout: 60000 });
}
async function expectSaveBadge(dirty) {
  // Canvas saved means the local workspace is persisted; no cloud sync is implied.
  await page.waitForFunction(expected => window.document.querySelector(".sync-badge")?.textContent === expected, dirty ? "Canvas savedEditor unsaved" : "Canvas saved");
}
async function closeWindow() {
  const closed = application.waitForEvent("close", { timeout: 60000 });
  await application.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].close(); });
  await closed; application = undefined;
}
try {
  await launch();
  const beforeExample = await page.evaluate(() => window.canvasDesktop.sessions.list());
  const examplePrompt = page.getByRole("textbox", { name: "Creation prompt", exact: true });
  await examplePrompt.fill("保留我的离线产品想法");
  const exampleOpener = page.getByRole("button", { name: /先试试交互示例/u });
  await exampleOpener.focus(); await page.keyboard.press("Enter");
  const exampleDialog = page.getByRole("dialog", { name: "先体验一个可以操作的想法", exact: true });
  await exampleDialog.locator('[data-app-state="ready"]').waitFor();
  // Electron exposes the rendered opaque frames even when Playwright omits them.
  // Read through WebFrameMain; all interaction remains real keyboard input.
  const readExample = script => application.evaluate(({ BrowserWindow }, expression) => {
    const wrappers = BrowserWindow.getAllWindows()[0].webContents.mainFrame.frames.filter(frame => frame.url === "about:srcdoc");
    if (wrappers.length !== 1 || wrappers[0].frames.length !== 1 || wrappers[0].frames[0].url !== "about:srcdoc") throw new Error("Expected the example's two opaque sandbox frames.");
    return wrappers[0].frames[0].executeJavaScript(expression);
  }, script);
  const focusExample = async selector => {
    for (let attempt = 0; attempt < 12; attempt++) {
      await page.keyboard.press("Tab");
      if (await readExample(`document.hasFocus() && document.activeElement?.matches(${JSON.stringify(selector)})`)) return;
    }
    throw new Error(`The example control is not keyboard reachable: ${selector}`);
  };
  await focusExample('.section-title button[data-view="plan"]'); await page.keyboard.press("Enter");
  await focusExample("#goal"); await page.keyboard.press("End");
  await focusExample('#goal-form button[type="submit"]'); await page.keyboard.press("Enter");
  assert.equal(await readExample('document.getElementById("weekly-goal").textContent'), "40");
  await page.screenshot({ path: join(output, "offline-first-use-example.png") });
  await page.keyboard.press("Escape"); await exampleDialog.waitFor({ state: "detached" });
  await page.waitForFunction(() => window.document.activeElement?.classList.contains("home-example-entry"));
  assert.equal(await examplePrompt.inputValue(), "保留我的离线产品想法");
  assert.deepEqual(await page.evaluate(() => window.canvasDesktop.sessions.list()), beforeExample);
  check("authored first-use sample works offline in Electron, preserves the prompt and creates no local session");
  const created = await page.evaluate(async ({ blankScene, fontPoster, uploads }) => {
    const api = window.canvasDesktop;
    await api.sessions.save({ sessionId: "native-smoke", snapshot: { projectId: "native-smoke-project", projectName: "Native artifact smoke", intent: "Offline native artifact smoke", prototypes: [], frames: [], conversations: [] } });
    const base = { clientTimestamp: new Date().toISOString(), operation: "create", placement: { placementId: "scene-placement", x: 80, y: 80, width: 720, height: 480 } };
    const scene = await api.artifacts.mutate({ sessionId: "native-smoke", mutation: { ...base, mutationId: "create-scene", document: blankScene, resources: [] } });
    for (const upload of uploads) await api.artifacts.stageResource({ sessionId: "native-smoke", ...upload, bytes: new Uint8Array(upload.bytes) });
    const poster = await api.artifacts.mutate({ sessionId: "native-smoke", mutation: { ...base, mutationId: "create-font-poster", document: fontPoster,
      placement: { ...base.placement, placementId: "poster-placement", x: 900 }, resources: uploads.map(upload => ({ hash: upload.resource.hash, source: { kind: "upload", uploadId: upload.uploadId } })) } });
    const wrongFont = structuredClone(fontPoster); wrongFont.content.scene.fonts["uploaded-face"].family = "Forged font family";
    let rejected = false;
    try { await api.artifacts.mutate({ sessionId: "native-smoke", mutation: { operation: "save", mutationId: "reject-font", clientTimestamp: base.clientTimestamp,
      target: { placementId: "poster-placement", artifactId: "font-poster", revisionId: poster.revision.revisionId, elementRevision: poster.placement.elementRevision }, expectedHeadRevisionId: poster.revision.revisionId,
      document: wrongFont, resources: uploads.map(upload => ({ hash: upload.resource.hash, source: { kind: "revision", artifactId: "font-poster", revisionId: poster.revision.revisionId } })) } }); } catch { rejected = true; }
    return { scene, poster, rejected, library: await api.artifacts.list({ sessionId: "native-smoke", limit: 20 }) };
  }, fixtures);
  assert.equal(created.rejected, true); assert.equal(created.library.items.length, 2);
  check("real preload/main IPC and copied WASM admit an uploaded font; forged metadata rejected");
  await page.reload(); await openScene();
  await expectSaveBadge(false);
  const reviewPanel = () => page.locator(".native-user-review");
  await reviewPanel().locator("summary").click();
  await reviewPanel().getByRole("button", { name: "标记可用", exact: true }).click();
  await page.waitForFunction(() => window.document.querySelector(".native-user-review summary")?.textContent?.includes("我的验收 · 可用"));
  const firstDecision = await page.evaluate(async revisionId => {
    const request = { sessionId: "native-smoke", artifactId: "offline-scene", revisionId };
    let forgedRejected = false;
    try { await window.canvasDesktop.artifacts.getUserReview({ ...request, actorId: "cloud-owner" }); } catch { forgedRejected = true; }
    return { state: await window.canvasDesktop.artifacts.getUserReview(request), forgedRejected };
  }, created.scene.revision.revisionId);
  assert.equal(firstDecision.forgedRejected, true); assert.equal(firstDecision.state.latest.decision, "ready"); assert.equal(firstDecision.state.latest.actorId, "desktop:local");
  await reviewPanel().locator("summary").click();
  await page.getByLabel("导入模型文件", { exact: true }).setInputFiles(join(root, "packages/scene-core/test/fixtures/hierarchy-box.glb"));
  await page.waitForFunction(() => window.document.querySelector('[data-testid="scene-editor"]')?.getAttribute("data-dirty") === "true");
  await expectSaveBadge(true);
  await page.screenshot({ path: join(output, "offline-dirty-scene.png") });
  // Keep the native flusher and workspace flusher real; a third observer proves the bridge waits for all.
  await page.evaluate(() => { window.canvasDesktop.lifecycle.onBeforeClose(() => new Promise(resolve => { window.releaseSmokeClose = resolve; })); });
  await application.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].close(); });
  await page.waitForFunction(() => typeof window.releaseSmokeClose === "function"); await delay(200);
  assert.equal(await application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), 1);
  const closed = application.waitForEvent("close", { timeout: 60000 }); await page.evaluate(() => window.releaseSmokeClose()); await closed; application = undefined;
  check("offline GLB import remains dirty; real window close waits for all draft flushers");
  await launch(); await openScene();
  await page.waitForFunction(() => window.document.querySelector('[data-testid="scene-editor"]')?.getAttribute("data-dirty") === "true");
  assert.equal(await page.getByRole("button", { name: "载入桌面样例", exact: true }).count(), 0);
  await expectSaveBadge(true);
  await page.getByRole("button", { name: "保存版本", exact: true }).click();
  await page.waitForFunction(() => window.document.querySelector('[data-testid="scene-editor"]')?.getAttribute("data-dirty") === "false");
  await expectSaveBadge(false);
  // Poll synchronous UI completion, then await the persisted record explicitly.
  // An async waitForFunction predicate can return a truthy Promise before saving.
  const savedScene = await page.evaluate(async () => {
    const record = await window.canvasDesktop.sessions.read("native-smoke");
    return record.snapshot.prototypes.find(value => value.id === "scene-placement");
  });
  assert.equal(savedScene?.version, 2);
  assert.equal(Object.keys(savedScene.document.content.scene.assets).length, 1);
  await page.waitForFunction(() => window.document.querySelector(".native-user-review summary")?.textContent?.includes("待验收"));
  await reviewPanel().locator("summary").click();
  await reviewPanel().getByLabel("验收备注", { exact: true }).fill("Review the imported GLB");
  await reviewPanel().getByRole("button", { name: "需要修改", exact: true }).click();
  await page.waitForFunction(() => window.document.querySelector(".native-user-review summary")?.textContent?.includes("需要修改"));
  await page.screenshot({ path: join(output, "reopened-scene-saved-offline.png") });
  check("full process restart restores native GLB draft; editor commits formal revision offline");
  check("workspace badge distinguishes persisted local canvas from restored unsaved editor, then clears after SQLite save");
  await closeWindow(); await launch();
  const persisted = await page.evaluate(async () => {
    const api = window.canvasDesktop, record = await api.sessions.read("native-smoke"), scene = record.snapshot.prototypes.find(value => value.id === "scene-placement");
    const asset = Object.values(scene.document.content.scene.assets)[0];
    const bytes = await api.artifacts.readResource({ sessionId: "native-smoke", resource: asset.blob, source: { kind: "revision", artifactId: scene.artifactId, revisionId: scene.artifactRevisionId } });
    return { version: scene.version, length: bytes.length, magic: [...bytes.slice(0, 4)], revisions: await api.artifacts.listRevisions({ sessionId: "native-smoke", artifactId: scene.artifactId, limit: 20 }) };
  });
  assert.equal(persisted.version, 2); assert.deepEqual(persisted.magic, [103, 108, 84, 70]); assert.equal(persisted.revisions.items.length, 2);
  check("second process restart reads committed GLB bytes and immutable revision history");
  const coverPoster = await page.evaluate(async ({ coverPoster: fontPoster, uploads }) => {
    const api = window.canvasDesktop, sessionId = "native-cover-poster";
    await api.sessions.save({ sessionId, snapshot: { projectId: "native-cover-project", projectName: "Separate uploaded-font poster", intent: "Saved Home cover", prototypes: [], frames: [], conversations: [] } });
    for (const upload of uploads) await api.artifacts.stageResource({ sessionId, ...upload, bytes: new Uint8Array(upload.bytes) });
    return api.artifacts.mutate({ sessionId, mutation: { operation: "create", mutationId: "cover-poster", clientTimestamp: new Date().toISOString(), document: fontPoster,
      placement: { placementId: "cover-poster", x: 0, y: 0, width: 420, height: 300 }, resources: uploads.map(upload => ({ hash: upload.resource.hash, source: { kind: "upload", uploadId: upload.uploadId } })) } });
  }, fixtures);
  await page.reload();
  const waitHomeCover = async (title, revisionId) => {
    const card = page.locator(`.home-recent-card[title="${title}"]`); await card.scrollIntoViewIfNeeded();
    await page.waitForFunction(({ title, revisionId }) => {
      const image = window.document.querySelector(`.home-recent-card[title="${title}"] .recent-card-native-cover img`);
      return image?.complete && image.naturalWidth > 1 && image.dataset.revisionId === revisionId;
    }, { title, revisionId }, { timeout: 60000 });
  };
  await waitHomeCover("Native artifact smoke", persisted.revisions.items[0].revisionId);
  await waitHomeCover("Separate uploaded-font poster", coverPoster.revision.revisionId);
  await page.screenshot({ path: join(output, "native-home-two-session-covers.png") });
  await closeWindow(); await launch();
  await waitHomeCover("Native artifact smoke", persisted.revisions.items[0].revisionId);
  await waitHomeCover("Separate uploaded-font poster", coverPoster.revision.revisionId);
  const posterCard = page.locator('.home-recent-card[title="Separate uploaded-font poster"]');
  await posterCard.focus(); await page.keyboard.press("Enter");
  await page.getByRole("button", { name: "Open Poster", exact: true }).click();
  await page.getByRole("dialog", { name: "海报编辑器", exact: true }).waitFor({ timeout: 60000 });
  await page.locator(".native-artifact-host__toolbar").getByRole("button", { name: "关闭", exact: true }).click();
  await page.getByRole("button", { name: "Back to sessions", exact: true }).click();
  await waitHomeCover("Native artifact smoke", persisted.revisions.items[0].revisionId);
  check("Home renders GLB and uploaded-font covers from separate session IPC stores, survives process restart and opens the selected card by keyboard");
  await openScene();
  await expectSaveBadge(false);
  const reopenedSessions = await page.evaluate(async () => Promise.all((await window.canvasDesktop.sessions.list()).map(async ({ sessionId }) => {
    const session = await window.canvasDesktop.sessions.read(sessionId);
    return { sessionId, projectId: session.projectId };
  })));
  assert.deepEqual(reopenedSessions.sort((a, b) => a.sessionId.localeCompare(b.sessionId)), [
    { sessionId: "native-cover-poster", projectId: "native-cover-project" },
    { sessionId: "native-smoke", projectId: "native-smoke-project" },
  ], "Switching projects must reopen the saved native editor without creating or retargeting a local session");
  check("cross-project navigation preserves both saved session identities and reopens the original Scene editor");
  await page.waitForFunction(() => window.document.querySelector(".native-user-review summary")?.textContent?.includes("需要修改"));
  const savedReview = await page.evaluate(async revisionId => window.canvasDesktop.artifacts.getUserReview({ sessionId: "native-smoke", artifactId: "offline-scene", revisionId }), persisted.revisions.items[0].revisionId);
  assert.equal(savedReview.latest.note, "Review the imported GLB");
  assert.equal(savedReview.latest.actorId, "desktop:local");
  check("offline personal reviews bind saved revisions, reject forged actors and survive a full restart without cloud identity");
  await page.getByRole("button", { name: "从已保存版本创建海报", exact: true }).click();
  await page.getByRole("dialog", { name: "海报编辑器", exact: true }).waitFor({ timeout: 60000 });
  await page.locator(".canvas-poster-editor").waitFor({ timeout: 60000 });
  await expectSaveBadge(false);
  await page.getByText("场景来源 · 固定版本", { exact: true }).click();
  const derived = await page.evaluate(async () => {
    const record = await window.canvasDesktop.sessions.read("native-smoke");
    const poster = record.snapshot.prototypes.find(value => value.kind === "poster" && value.artifactId !== "font-poster");
    const origin = Object.values(poster.document.resourceOrigins)[0], resource = Object.values(poster.document.content.resources)[0];
    const bytes = await window.canvasDesktop.artifacts.readResource({ sessionId: "native-smoke", resource, source: { kind: "revision", artifactId: poster.artifactId, revisionId: poster.artifactRevisionId } });
    const header = new DataView(new Uint8Array(bytes).buffer);
    return { artifactId: poster.artifactId, revisionId: poster.artifactRevisionId, resource, origin, png: { bytes: bytes.length, width: header.getUint32(16), height: header.getUint32(20) } };
  });
  assert.equal(derived.origin.source.artifactId, "offline-scene"); assert.equal(derived.origin.source.revisionId, persisted.revisions.items[0].revisionId);
  assert.equal(derived.origin.imageHash, derived.resource.hash); assert.equal(derived.png.width, 1600); assert.equal(derived.png.height, 1200);
  await reviewPanel().locator("summary").click();
  await reviewPanel().getByRole("button", { name: "标记可用", exact: true }).click();
  await page.waitForFunction(() => window.document.querySelector(".native-user-review summary")?.textContent?.includes("可用"));
  await page.screenshot({ path: join(output, "scene-derived-poster-offline.png") });
  check("native UI renders the saved GLB Scene to a real 1600x1200 PNG, commits Poster and displays immutable source provenance offline");
  await closeWindow(); await launch();
  const retained = await page.evaluate(async derived => {
    const api = window.canvasDesktop, record = await api.sessions.read("native-smoke"), scene = record.snapshot.prototypes.find(value => value.id === "scene-placement");
    await api.artifacts.mutate({ sessionId: "native-smoke", mutation: { operation: "remove", mutationId: "remove-render-source", clientTimestamp: new Date().toISOString(), target: { placementId: scene.id, artifactId: scene.artifactId, revisionId: scene.artifactRevisionId, elementRevision: scene.elementRevision } } });
    const revision = await api.artifacts.getRevision({ sessionId: "native-smoke", artifactId: derived.artifactId, revisionId: derived.revisionId });
    const bytes = await api.artifacts.readResource({ sessionId: "native-smoke", resource: derived.resource, source: { kind: "revision", artifactId: derived.artifactId, revisionId: derived.revisionId } });
    return { origin: Object.values(revision.revision.document.resourceOrigins)[0], bytes: bytes.length,
      review: await api.artifacts.getUserReview({ sessionId: "native-smoke", artifactId: derived.artifactId, revisionId: derived.revisionId }) };
  }, derived);
  assert.deepEqual(retained.origin, derived.origin); assert.equal(retained.bytes, derived.png.bytes);
  assert.equal(retained.review.latest.decision, "ready"); assert.equal(retained.review.latest.actorId, "desktop:local");
  check("derived Poster PNG and exact Scene source metadata survive a full restart and removal of the source placement");
  assert.deepEqual(report.pageErrors, []); assert.deepEqual(report.consoleErrors, []); assert.deepEqual(report.networkRequests, []);
  await writeFile(join(output, "report.json"), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  if (page && !page.isClosed()) await page.screenshot({ path: join(output, "failure.png") });
  await writeFile(join(output, "failure.json"), JSON.stringify({ ...report, error: String(error) }, null, 2)); throw error;
} finally { if (application) await application.close(); }
