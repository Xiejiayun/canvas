/* global window */
import assert from "node:assert/strict";
import console from "node:console";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const output = join(root, "output/submission-recovery/desktop");
await mkdir(output, { recursive: true });
const userData = join(output, `user-data-${Date.now()}`);
await mkdir(userData);
const require = createRequire(join(root, "apps/desktop/package.json"));
const { _electron: electron } = createRequire(join(root, "apps/browser-runner/package.json"))("playwright");
const report = { checks: [], pageErrors: [], modelCalls: 0, userData };
const source = {
  name: "Saved architecture", diagramType: "architecture", nodeOrderKeys: ["client", "server", "storage"],
  nodes: ["client", "server", "storage"].map((key, index) => ({ key, type: "service", label: key, x: 40 + index * 250, y: 40, width: 180, height: 90 })),
  edgeOrderKeys: ["request", "save"], edges: [{ key: "request", sourceNodeKey: "client", targetNodeKey: "server", kind: "association", label: "Request" }, { key: "save", sourceNodeKey: "server", targetNodeKey: "storage", kind: "association", label: "Save" }],
};
const provider = createServer(async (request, response) => {
  let raw = "";
  for await (const chunk of request) raw += chunk.toString();
  report.modelCalls++;
  response.setHeader("content-type", "application/json");
  if (raw.includes("Unknown result") && JSON.parse(raw).model !== "controlled-new-model") { response.statusCode = 503; response.end(JSON.stringify({ error: "Controlled unavailable provider" })); return; }
  response.end(JSON.stringify({ output: [{ content: [{ type: "output_text", text: JSON.stringify(source) }] }] }));
});
await new Promise(resolve => provider.listen(0, "127.0.0.1", resolve));
const baseUrl = `http://127.0.0.1:${provider.address().port}/v1`;
const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
let application, page;
const check = message => { report.checks.push(message); console.log(`PASS ${message}`); };
async function launch() {
  application = await electron.launch({ executablePath: require("electron"), args: [join(root, "apps/desktop/dist/main/index.js"), `--user-data-dir=${userData}`], env, timeout: 60000 });
  page = await application.firstWindow({ timeout: 60000 });
  page.setDefaultTimeout(30000);
  page.on("pageerror", error => report.pageErrors.push(error.stack ?? error.message));
  await page.waitForFunction(() => window.canvasDesktop?.models.retainedGeneration?.deliver !== undefined);
  await page.getByRole("textbox", { name: "Creation prompt", exact: true }).waitFor();
}
async function close() {
  const closed = application.waitForEvent("close", { timeout: 60000 });
  await application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
  await closed; application = undefined;
}
async function keepEditingThenClose(prompt, field = page.locator('textarea[name="canvas-prompt"]')) {
  // Control only the OS dialog response. Exercise the actual renderer,
  // preload flush, window close, cancellation and second close request.
  const first = await application.evaluate(({ BrowserWindow, dialog }) => {
    const window = BrowserWindow.getAllWindows()[0];
    return new Promise((resolve, reject) => {
      const timeout = globalThis.setTimeout(() => reject(new Error("No native discard confirmation")), 10000);
      dialog.showMessageBox = async (parent, options) => {
        const call = { sameWindow: parent === window, buttons: options.buttons, cancelId: options.cancelId, defaultId: options.defaultId, message: options.message };
        globalThis.clearTimeout(timeout);
        resolve(call);
        return { response: options.cancelId };
      };
      window.close();
    });
  });
  assert.deepEqual(first, { sameWindow: true, buttons: ["Keep editing", "Discard and close"], cancelId: 0, defaultId: 0, message: "Discard unsaved changes?" });
  assert.equal(await field.inputValue(), prompt);
  await application.evaluate(({ dialog }) => {
    dialog.showMessageBox = async (_parent, options) => ({ response: options.buttons.indexOf("Discard and close") });
  });
  await close();
}
// Drive the application menu and preload, controlling only the synchronous
// confirmation response in this isolated renderer.
async function requestNewCanvas(discard, expectedMessage) {
  await page.evaluate(discard => {
    window.originalConfirm = window.confirm;
    window.newCanvasConfirmations = [];
    window.confirm = message => { window.newCanvasConfirmations.push(message); return discard; };
  }, discard);
  await application.evaluate(({ Menu }) => {
    const file = Menu.getApplicationMenu().items.find(item => item.label === "File");
    file.submenu.items.find(item => item.label === "New Canvas").click();
  });
  await page.waitForFunction(() => window.newCanvasConfirmations.length > 0);
  const messages = await page.evaluate(() => {
    window.confirm = window.originalConfirm;
    return window.newCanvasConfirmations;
  });
  assert.equal(messages.length, 1);
  assert.match(messages[0], expectedMessage);
}
const recordCard = prompt => page.getByRole("article", { name: `本机提交：${prompt}`, exact: true });
async function savedSession(predicate) {
  const deadline = Date.now() + 30000;
  do {
    const session = await page.evaluate(() => window.canvasDesktop.sessions.read("original"));
    if (predicate(session)) return session;
    await delay(100);
  } while (Date.now() < deadline);
  throw new Error("The expected original Canvas state was not persisted.");
}
try {
  await launch();
  const home = page.getByRole("textbox", { name: "Creation prompt", exact: true });
  const homeBrief = "Unsent idea on Home";
  await home.fill(homeBrief);
  for (const discard of [false, true]) {
    await requestNewCanvas(discard, /首页/);
    if (discard) await page.waitForFunction(() => window.document.querySelector('textarea[name="creation-prompt"]').value === "");
    assert.equal(await home.inputValue(), discard ? "" : homeBrief);
  }
  await home.fill(homeBrief);
  await keepEditingThenClose(homeBrief, home);
  check("a Home draft survives cancelling New Canvas and window close, and clears only after approval");
  await launch();
  await page.evaluate(async baseUrl => {
    const api = window.canvasDesktop;
    await api.models.saveSettings({ protocol: "openai-responses", baseUrl, model: "controlled-original-model", timeoutMs: 5000 });
    await api.sessions.save({ sessionId: "original", snapshot: { projectId: "original-project", projectName: "Original retained Canvas", intent: "Original brief", prototypes: [], frames: [], conversations: [] }, expectedAccountId: null, expectedLocalRevision: 0 });
    for (const [id, intent] of [["saved", "Saved original request"], ["prepared", "Prepared original request"], ["unknown", "Unknown result"]]) {
      await api.models.retainedGeneration.prepare({ submissionId: id, expectedAccountId: null,
        generation: { sessionId: "original", prototypeId: `artifact-${id}`, artifactKind: "diagram", intent },
        presentation: { surface: "home", request: { desktopSessionId: "original", placeholderId: `artifact-${id}`, intent, anchor: { x: id === "saved" ? 25 : 950, y: 45 } } },
      });
      if (id !== "prepared") await api.models.retainedGeneration.resume({ sessionId: "original", submissionId: id });
    }
    // The last opened Canvas is deliberately unrelated to the retained records.
    await api.sessions.save({ sessionId: "unrelated", snapshot: { projectId: "unrelated-project", projectName: "Unrelated Canvas", intent: "Keep this work", prototypes: [], conversations: [] }, expectedAccountId: null, expectedLocalRevision: 0 });
  }, baseUrl);
  const beforeRecoveryCalls = report.modelCalls;
  await close(); await launch();
  await recordCard("Saved original request").waitFor();
  await recordCard("Prepared original request").waitFor();
  await recordCard("Unknown result").waitFor();
  await page.screenshot({ path: join(output, "01-reopened-home.png") });
  const savedButton = recordCard("Saved original request").getByRole("button", { name: "找回原结果", exact: true });
  await savedButton.focus(); await page.keyboard.press("Enter");
  await page.getByRole("heading", { name: "Original retained Canvas", exact: true }).waitFor();
  const recovered = await savedSession(session => session?.snapshot.prototypes.length === 1);
  assert.equal(report.modelCalls, beforeRecoveryCalls);
  assert.equal(recovered.snapshot.prototypes[0].generationId, "saved");
  assert.equal(recovered.snapshot.prototypes[0].x, 25);
  assert.equal(recovered.snapshot.prototypes[0].y, 45);
  assert.equal((await page.evaluate(() => window.canvasDesktop.sessions.read("unrelated"))).snapshot.prototypes.length, 0);
  await page.screenshot({ path: join(output, "02-original-result.png") });
  check("reopened Home discovers retained records across local canvases; keyboard recovery delivers to the original Canvas without inference");

  await page.getByRole("button", { name: "Ask Canvas", exact: true }).click();
  const nextPrompt = page.locator('textarea[name="canvas-prompt"]');
  await nextPrompt.fill("Preserve my next unsent request");
  await requestNewCanvas(false, /Canvas Chat/);
  assert.equal(await nextPrompt.inputValue(), "Preserve my next unsent request");
  assert.equal(await page.getByRole("textbox", { name: "Creation prompt", exact: true }).isVisible(), false);
  check("cancelling New Canvas keeps the current workspace and its unsent chat draft");

  await recordCard("Unknown result").getByRole("button", { name: "检查原结果", exact: true }).click();
  await page.getByText("原请求已开始执行，尚无已保存结果。原输入仍保留，本次检查没有再次调用模型。", { exact: true }).waitFor();
  assert.equal(report.modelCalls, beforeRecoveryCalls);
  check("checking an unconfirmed result does not execute its model again");

  // Simulate a second renderer saving from its pre-delivery snapshot. The real
  // preload/main/SQLite merge must preserve the recovered artifact.
  await page.evaluate(async () => {
    await window.canvasDesktop.sessions.saveChanges({ sessionId: "original", expectedAccountId: null,
      baseSnapshot: { projectId: "original-project", projectName: "Original retained Canvas", intent: "Original brief", prototypes: [], frames: [], conversations: [] },
      snapshot: { projectId: "original-project", projectName: "Original retained Canvas", intent: "Original brief", prototypes: [], frames: [{ id: "other-window-frame", name: "Preserved second window", x: 0, y: 0, width: 400, height: 300, locked: false, collapsed: false, bookmarked: false, childElementIds: [] }], conversations: [] },
    });
  });
  await recordCard("Prepared original request").getByRole("button", { name: "继续原提交", exact: true }).click();
  const continued = await savedSession(session => session?.snapshot.prototypes.some(item => item.generationId === "prepared"));
  assert.equal(report.modelCalls, beforeRecoveryCalls + 1);
  await recordCard("Prepared original request").waitFor({ state: "detached" });
  assert.equal(await nextPrompt.inputValue(), "Preserve my next unsent request");
  assert.deepEqual(continued.snapshot.prototypes.map(item => item.generationId).sort(), ["prepared", "saved"]);
  assert.equal(continued.snapshot.frames[0].id, "other-window-frame");
  assert.deepEqual(continued.snapshot.prototypes.find(item => item.generationId === "saved"), recovered.snapshot.prototypes[0]);
  await page.screenshot({ path: join(output, "03-continued-original.png") });
  check("an unstarted request executes once with its pinned model; stale saves preserve both recovered work and another window's frame");

  await page.setViewportSize({ width: 540, height: 900 });
  const unknownButton = recordCard("Unknown result").getByRole("button", { name: "检查原结果", exact: true });
  await unknownButton.focus(); await page.keyboard.press("Enter");
  const bounds = await unknownButton.boundingBox();
  assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= 540);
  await page.screenshot({ path: join(output, "04-narrow-recovery.png") });
  await page.evaluate(async baseUrl => window.canvasDesktop.models.saveSettings({ protocol: "openai-responses", baseUrl, model: "controlled-new-model", timeoutMs: 5000 }), baseUrl);
  await recordCard("Unknown result").locator("summary").click();
  await recordCard("Unknown result").getByRole("button", { name: "保留原请求并重新生成", exact: true }).click();
  const afterNewAttempt = await savedSession(session => session?.snapshot.prototypes.length === 3);
  assert.equal(report.modelCalls, beforeRecoveryCalls + 2);
  assert.equal(afterNewAttempt.snapshot.prototypes.some(item => item.generationId === "unknown"), false);
  const afterRecords = await page.evaluate(() => window.canvasDesktop.models.retainedGeneration.list({ sessionId: "original" }));
  assert.equal(afterRecords.records.find(record => record.id === "unknown").state, "started");
  const newRecord = afterRecords.records.find(record => !["saved", "prepared", "unknown"].includes(record.id));
  assert.equal(newRecord.state, "completed");
  assert.equal(newRecord.input.model.connection.model, "controlled-new-model");
  assert.equal(await nextPrompt.inputValue(), "Preserve my next unsent request");
  check("an explicit independent retry uses the current model and a new identity while preserving the unknown original and the next unsent prompt");
  await keepEditingThenClose("Preserve my next unsent request");
  check("a real window close keeps the draft on cancel and closes on explicit discard");
  await launch();
  assert.equal(await recordCard("Saved original request").count(), 0);
  assert.equal(await recordCard("Prepared original request").count(), 0);
  await recordCard("Unknown result").waitFor();
  const reopened = await page.evaluate(() => window.canvasDesktop.sessions.read("original"));
  assert.deepEqual(reopened.snapshot, afterNewAttempt.snapshot);
  assert.equal(report.modelCalls, beforeRecoveryCalls + 2);
  check("delivered records stay resolved across a full Electron restart; narrow recovery remains keyboard accessible and no request repeats");

  // Controlled question IPC isolates the App/preload interaction lifecycle from
  // Copilot entitlement. Earlier checks exercise the real generation controller.
  await page.evaluate(async () => window.canvasDesktop.models.retainedGeneration.prepare({
    submissionId: "question", expectedAccountId: null,
    generation: { sessionId: "original", prototypeId: "artifact-question", artifactKind: "diagram", intent: "Resume with a question" },
    presentation: { surface: "home", request: { desktopSessionId: "original", placeholderId: "artifact-question", intent: "Resume with a question", anchor: { x: 1800, y: 45 } } },
  }));
  await application.evaluate(({ ipcMain }) => {
    const fixture = { responses: [], finish: undefined };
    globalThis.recoveryQuestionFixture = fixture;
    ipcMain.removeHandler("models:resume-generation");
    ipcMain.removeHandler("models:respond-generation-interaction");
    ipcMain.handle("models:resume-generation", (event, input, requestId, supportsInteraction) => {
      if (input.submissionId !== "question" || supportsInteraction !== true) throw new Error("Unexpected controlled question request");
      return new Promise(resolve => {
        fixture.finish = resolve;
        event.senderFrame.send("models:generation-interaction", { requestId, interaction: { id: "recovery-question", kind: "question", question: "Which audience should this original request serve?", allowFreeform: true } });
      });
    });
    ipcMain.handle("models:respond-generation-interaction", (_event, id, response) => {
      if (id !== "recovery-question") throw new Error("Unexpected controlled question response");
      fixture.responses.push(response);
      fixture.finish({ status: "unconfirmed", message: "Controlled recovery stopped after the answer; original request retained." });
    });
  });
  await page.getByRole("button", { name: "刷新本机记录", exact: true }).click();
  await recordCard("Resume with a question").getByRole("button", { name: "继续原提交", exact: true }).click();
  await page.getByRole("button", { name: "Ask Canvas", exact: true }).click();
  // Ask Canvas focuses its composer on requestAnimationFrame. Wait for that
  // focus before filling a different input so the queued focus cannot steal it.
  await page.waitForFunction(() => window.document.activeElement === window.document.querySelector('textarea[name="canvas-prompt"]'));
  const recoveredPrompt = page.locator('textarea[name="canvas-prompt"]');
  const composerBeforeAnswer = await recoveredPrompt.inputValue();
  const question = page.getByRole("region", { name: "Question from Canvas", exact: true });
  await question.waitFor();
  const answer = question.getByRole("textbox", { name: "Your answer", exact: true });
  await answer.fill("Product managers");
  assert.equal(await answer.inputValue(), "Product managers");
  assert.equal(await recoveredPrompt.inputValue(), composerBeforeAnswer);
  assert.deepEqual(await application.evaluate(() => globalThis.recoveryQuestionFixture.responses), []);
  await page.screenshot({ path: join(output, "05-recovery-question.png") });
  await question.getByRole("button", { name: "Send answer", exact: true }).click();
  await question.waitFor({ state: "detached" });
  await page.getByText("Controlled recovery stopped after the answer; original request retained.", { exact: true }).waitFor();
  assert.deepEqual(await application.evaluate(() => globalThis.recoveryQuestionFixture.responses), [{ kind: "answer", answer: "Product managers", wasFreeform: true }]);
  await page.locator('[data-prototype="artifact-question"].failed').waitFor();
  await page.locator('textarea[name="canvas-prompt"]').fill("Next request after interrupted recovery");
  await page.waitForFunction(() => window.document.querySelector('[aria-label="Send prompt"]')?.disabled === false);
  const stopped = await page.evaluate(() => window.canvasDesktop.sessions.read("original"));
  // Pending cards belong to the retained journal, not saved artifact snapshots.
  assert.equal(stopped.snapshot.prototypes.some(item => item.id === "artifact-question"), false);
  assert.equal(stopped.snapshot.prototypes.filter(item => item.generationId !== undefined).length, 3);
  assert.equal(report.modelCalls, beforeRecoveryCalls + 2);
  check("controlled IPC question survives recovered execution until the user's answer; stopped recovery releases the busy placeholder and retains existing results");
  await keepEditingThenClose("Next request after interrupted recovery");
  assert.deepEqual(report.pageErrors, []);
  await writeFile(join(output, "report.json"), JSON.stringify(report, null, 2));
} catch (error) {
  if (page && !page.isClosed()) {
    report.savedState = await page.evaluate(async () => ({ session: await window.canvasDesktop.sessions.read("original"), records: await window.canvasDesktop.models.retainedGeneration.list({ sessionId: "original" }) }));
    await page.screenshot({ path: join(output, "failure.png") });
    await writeFile(join(output, "failure-dom.txt"), await page.locator("body").innerText());
  }
  await writeFile(join(output, "failure.json"), JSON.stringify({ ...report, error: String(error) }, null, 2));
  throw error;
} finally {
  if (application) await application.close();
  await new Promise(resolve => provider.close(resolve));
}
