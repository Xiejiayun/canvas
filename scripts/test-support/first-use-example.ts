/** First-use acceptance against the real App, HTTP server and workspace store.
 * The calling canvas-sessions fixture explicitly supplies no connected model.
 * Authored sample behavior is not evidence of live generation quality.
 */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { resolve } from "node:path";

const { chromium } = createRequire(new URL("../../apps/browser-runner/package.json", import.meta.url))("playwright");

export async function verifyFirstUseExample(origin: string, output: string) {
  const executablePath = process.env["A26_CHROMIUM_PATH"] || process.env["BROWSER_EXECUTABLE_PATH"];
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const errors: string[] = [], writes: string[] = [], external: string[] = [];
    page.on("pageerror", (error: Error) => errors.push(error.message));
    page.on("request", (request: { url(): string; method(): string }) => {
      const target = new URL(request.url());
      if (!/^https?:$/u.test(target.protocol)) return;
      if (target.origin !== origin) external.push(target.href);
      if (target.origin === origin && target.pathname.startsWith("/api/") && !["GET", "HEAD"].includes(request.method())) writes.push(`${request.method()} ${target.pathname}`);
    });
    await page.goto(`${origin}/canvas-sessions?firstUse=1`);
    await page.getByLabel("需要配置模型", { exact: true }).waitFor({ timeout: 120_000 });
    const prompt = page.getByRole("textbox", { name: "Creation prompt", exact: true });
    const intent = "保留我的跑步产品想法，先体验交互示例";
    await prompt.fill(intent);
    const opener = page.getByRole("button", { name: /先试试交互示例/u });
    await opener.focus(); await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog", { name: "先体验一个可以操作的想法", exact: true });
    await dialog.locator('[data-app-state="ready"]').waitFor();
    const app = dialog.frameLocator(".html-app-frame > iframe").frameLocator("#canvas-html-app");
    await app.getByRole("button", { name: "调整目标", exact: true }).click();
    await app.getByLabel("每周距离目标").press("End");
    await app.getByRole("button", { name: "应用目标" }).click();
    assert.equal(await app.locator("#weekly-goal").textContent(), "40");
    await app.getByRole("button", { name: "体验开始跑步" }).click();
    assert.match(await app.getByRole("status").textContent(), /没有启动真实运动记录/u);
    await page.screenshot({ path: resolve(output, "00-first-use-interaction.png") });
    await page.keyboard.press("Escape"); await dialog.waitFor({ state: "detached" });
    await page.waitForFunction(() => document.activeElement?.classList.contains("home-example-entry"));
    assert.equal(await prompt.inputValue(), intent);
    await opener.click(); await dialog.locator('[data-app-state="ready"]').waitFor();
    assert.equal(await app.locator("#weekly-goal").textContent(), "20");
    await dialog.getByRole("button", { name: "回到我的想法", exact: true }).click();
    await page.waitForFunction(() => document.activeElement?.getAttribute("name") === "creation-prompt");
    assert.equal(await prompt.inputValue(), intent);
    const create = page.getByRole("button", { name: "Create session", exact: true });
    await create.click();
    const modelSettings = page.getByRole("dialog", { name: "Model connection", exact: true });
    await modelSettings.waitFor();
    assert.equal(await modelSettings.evaluate(element => element.contains(document.activeElement)), true);
    await prompt.evaluate(element => element.focus());
    assert.equal(await modelSettings.evaluate(element => element.contains(document.activeElement)), true, "Settings must prevent focus from returning to the background composer.");
    await page.screenshot({ path: resolve(output, "00-first-use-model-settings.png") });
    await page.keyboard.press("Escape"); await modelSettings.waitFor({ state: "detached" });
    assert.equal(await prompt.inputValue(), intent);
    assert.equal(await create.evaluate(element => element === document.activeElement), true, "Closing settings returns to the original Create action.");
    assert.deepEqual(errors, []);
    assert.deepEqual(writes, [], "The authored example and an unconfigured create attempt must not mutate the real workspace or account.");
    assert.deepEqual(external, [], "The sample must not require a network service.");
    return { status: "passed", model: "explicitly unconfigured account fixture", interaction: "authored local sample", persistedWrites: writes.length, pageErrors: errors.length };
  } finally { await browser.close(); }
}
