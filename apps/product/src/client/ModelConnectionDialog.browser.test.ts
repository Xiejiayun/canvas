import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it, onTestFinished } from "vitest";
import { BROWSER_TEST_MOUNT_TIMEOUT_MS, createIsolatedBrowserViteCache, startWarmBrowserViteServer } from "../test/browser-vite-harness";

const { chromium } = createRequire(new URL("../../../browser-runner/package.json", import.meta.url))("playwright");

it("keeps connection attempts inside their dialog session and locks the exact draft being tested or saved", async () => {
  const root = fileURLToPath(new URL("../..", import.meta.url));
  const settings = { protocol: "openai-responses", baseUrl: "https://provider.example.com/v1", model: "original-model", timeoutMs: 180_000, hasApiKey: false };
  // Local HTTP fixtures control response ordering; no credentials, OAuth or live
  // model requests are used. The real dialog executes each asynchronous action.
  const code = `import React,{useState}from'react';import{createRoot}from'react-dom/client';
    import{ModelConnectionDialog}from'/src/client/ModelConnectionDialog.tsx';
    import'/src/client/styles.css';import'/src/client/home.css';import'/src/client/workspace-theme.css';
    const request=async(path,body)=>{const response=await fetch('/fixture/'+path,body===undefined?undefined:{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});return response.json()};
    const models={getSettings:()=>request('settings'),testConnection:draft=>request('probe',draft),saveSettings:draft=>request('save',draft)};
    const state={enabled:true,connection:{version:1,authorized:true,selected:true,model:'copilot-model',timeoutMs:180000}};
    function Harness(){const[open,setOpen]=useState(false),[saved,setSaved]=useState(0),[deactivated,setDeactivated]=useState(0);
      const[copilot]=useState(()=>({getConnection:async()=>state,getModels:async()=>[{id:'copilot-model',name:'Copilot model'}],deactivate:async()=>{setDeactivated(n=>n+1)}}));
      return React.createElement(React.Fragment,null,React.createElement('button',{onClick:()=>setOpen(true)},'Open settings'),
        React.createElement('output',{'data-testid':'callbacks'},'Saved '+saved+'; deactivated '+deactivated),
        React.createElement(ModelConnectionDialog,{open,models,accountAvailable:true,accountId:'fixture-actor',copilot,copilotState:state,onSaved:()=>setSaved(n=>n+1),onClose:()=>setOpen(false)}));}
    createRoot(document.getElementById('root')).render(React.createElement(Harness));`;
  const probes: unknown[] = [], saves: unknown[] = [];
  let finishProbe: (() => void) | undefined, finishSave: (() => void) | undefined;
  const cacheRoot = resolve(root, "node_modules/.cache/model-connection-state-tests");
  const { cacheDir, cleanup } = createIsolatedBrowserViteCache(cacheRoot);
  onTestFinished(cleanup);
  const vite = await startWarmBrowserViteServer({
    root, cacheDir, configFile: false, appType: "custom", logLevel: "error", esbuild: { jsx: "automatic" },
    plugins: [{
      name: "model-connection-state-test",
      resolveId(id) { if (id === "virtual:model-connection-state-test") return "\0model-connection-state-test"; },
      load(id) { if (id === "\0model-connection-state-test") return code; },
      configureServer(server) {
        server.middlewares.use(async (request, response, next) => {
          if (request.url === "/test") {
            response.setHeader("content-type", "text/html");
            response.end(await server.transformIndexHtml("/test", '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="icon" href="data:,"><title>Local model connection regression</title></head><body><div id="root"></div><script type="module" src="/@id/virtual:model-connection-state-test"></script></body></html>'));
            return;
          }
          if (!request.url?.startsWith("/fixture/")) return next();
          response.setHeader("content-type", "application/json");
          if (request.url === "/fixture/settings") { response.end(JSON.stringify(settings)); return; }
          let body = "";
          for await (const chunk of request) body += String(chunk);
          const draft = JSON.parse(body);
          if (request.url === "/fixture/probe") {
            probes.push(draft);
            finishProbe = () => response.end(JSON.stringify({ ok: true, models: [draft.model], message: `Verified ${draft.model}` }));
          } else if (request.url === "/fixture/save") {
            saves.push(draft);
            finishSave = () => response.end(JSON.stringify({ ...settings, ...draft, apiKey: undefined, hasApiKey: Boolean(draft.apiKey) }));
          } else { response.statusCode = 404; response.end(JSON.stringify({ error: "Unexpected fixture request" })); }
        });
      },
    }], server: { host: "127.0.0.1", port: 0, hmr: false, watch: null },
  }, ["virtual:model-connection-state-test"]);
  const address = vite.httpServer!.address();
  if (!address || typeof address === "string") throw new Error("Test server has no port");
  const executablePath = process.env["BROWSER_EXECUTABLE_PATH"] || undefined;
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) }).catch(async (error: unknown) => { await vite.close(); throw error; });
  const output = resolve(root, "../../output/model-connection-state/browser");
  mkdirSync(output, { recursive: true });
  const errors: string[] = [];
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
    page.on("pageerror", (error: Error) => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${address.port}/test`, { waitUntil: "domcontentloaded", timeout: BROWSER_TEST_MOUNT_TIMEOUT_MS });
    const opener = page.getByRole("button", { name: "Open settings", exact: true });
    await opener.waitFor({ timeout: BROWSER_TEST_MOUNT_TIMEOUT_MS });
    await opener.focus(); await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog", { name: "Model connection", exact: true });
    await dialog.waitFor();
    expect(await dialog.evaluate((element: HTMLElement) => element.contains(document.activeElement))).toBe(true);
    await opener.evaluate((element: HTMLElement) => element.focus());
    expect(await dialog.evaluate((element: HTMLElement) => element.contains(document.activeElement))).toBe(true);
    for (let index = 0; index < 18; index++) {
      await page.keyboard.press(index < 9 ? "Tab" : "Shift+Tab");
      // The browser's own controls may take focus; background page controls may not.
      expect(await dialog.evaluate((element: HTMLElement) => document.activeElement === document.body || element.contains(document.activeElement))).toBe(true);
    }
    await page.keyboard.press("Escape"); await dialog.waitFor({ state: "detached" });
    expect(await opener.evaluate((element: HTMLElement) => element === document.activeElement)).toBe(true);
    await page.keyboard.press("Enter"); await dialog.waitFor();
    const chooseApi = async () => {
      const provider = page.getByLabel("Provider", { exact: false });
      await expect.poll(() => provider.isEnabled()).toBe(true);
      await provider.selectOption("openai");
      await expect.poll(() => page.getByLabel("Model ID", { exact: true }).isEnabled()).toBe(true);
    };
    const settleResponse = async (path: string, finish: () => void) => {
      const response = page.waitForResponse((value: { url(): string }) => value.url().endsWith(path));
      finish();
      await (await response).finished();
      await page.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
    };
    await chooseApi();
    const model = page.getByLabel("Model ID", { exact: true });
    const baseUrl = page.getByLabel("Base URL", { exact: false });
    const protocol = page.getByLabel("API protocol", { exact: false });
    const secret = page.locator('input[type="password"]');
    const testButton = page.getByRole("button", { name: "Test connection", exact: true });
    const saveButton = page.getByRole("button", { name: "Save locally", exact: true });
    await model.fill("first-attempt");
    await secret.fill("fixture-only-key");
    await testButton.click();
    await expect.poll(() => probes.length).toBe(1);
    for (const input of [model, baseUrl, protocol, secret]) expect(await input.isEnabled()).toBe(false);
    expect(await saveButton.isEnabled()).toBe(false);
    await page.getByRole("dialog").screenshot({ path: resolve(output, "01-testing-exact-draft.png") });
    await page.getByRole("button", { name: "Close model settings" }).click();
    await page.getByRole("button", { name: "Open settings", exact: true }).click();
    await chooseApi();
    expect(await secret.inputValue()).toBe("");
    await model.fill("second-attempt");
    await settleResponse("/fixture/probe", finishProbe!);
    expect(await model.inputValue()).toBe("second-attempt");
    expect(await page.getByText("Verified first-attempt", { exact: true }).count()).toBe(0);
    expect(await saveButton.isEnabled()).toBe(false);

    await testButton.click();
    await expect.poll(() => probes.length).toBe(2);
    await settleResponse("/fixture/probe", finishProbe!);
    await expect.poll(() => saveButton.isEnabled()).toBe(true);
    await saveButton.click();
    await expect.poll(() => saves.length).toBe(1);
    for (const input of [model, baseUrl, protocol, secret]) expect(await input.isEnabled()).toBe(false);
    await page.getByRole("button", { name: "Close model settings" }).click();
    await page.getByRole("button", { name: "Open settings", exact: true }).click();
    await chooseApi();
    await model.fill("third-attempt");
    await settleResponse("/fixture/save", finishSave!);
    expect(await model.inputValue()).toBe("third-attempt");
    expect(await page.getByTestId("callbacks").textContent()).toBe("Saved 0; deactivated 0");
    expect(await saveButton.isEnabled()).toBe(false);

    await testButton.click();
    await expect.poll(() => probes.length).toBe(3);
    await settleResponse("/fixture/probe", finishProbe!);
    await expect.poll(() => saveButton.isEnabled()).toBe(true);
    await model.fill("changed-after-test");
    expect(await saveButton.isEnabled()).toBe(false);
    await testButton.click();
    await expect.poll(() => probes.length).toBe(4);
    await settleResponse("/fixture/probe", finishProbe!);
    await expect.poll(() => saveButton.isEnabled()).toBe(true);
    await saveButton.click();
    await expect.poll(() => saves.length).toBe(2);
    await settleResponse("/fixture/save", finishSave!);
    await expect.poll(() => page.getByTestId("callbacks").textContent()).toBe("Saved 1; deactivated 1");
    expect((saves[1] as { model: string }).model).toBe("changed-after-test");
    for (const viewport of [{ width: 320, height: 580 }, { width: 390, height: 844 }]) {
      await page.setViewportSize(viewport);
      expect(await dialog.evaluate((element: HTMLElement) => element.scrollWidth <= element.clientWidth)).toBe(true);
      const panel = dialog.locator(".model-connection-dialog");
      await panel.evaluate((element: HTMLElement) => { element.scrollTop = 0; });
      expect(await panel.evaluate((element: HTMLElement) => element.scrollWidth <= element.clientWidth)).toBe(true);
      for (const action of [testButton, saveButton]) {
        expect(await action.evaluate((button: HTMLButtonElement) => {
          const bounds = button.getBoundingClientRect();
          return bounds.bottom <= innerHeight && button.contains(document.elementFromPoint(bounds.left + bounds.width / 2, bounds.top + bounds.height / 2));
        })).toBe(true);
      }
      await panel.evaluate((element: HTMLElement) => { element.scrollTop = element.scrollHeight; });
      const close = page.getByRole("button", { name: "Close model settings" });
      expect(await close.evaluate((button: HTMLButtonElement) => button.getBoundingClientRect().top >= 0)).toBe(true);
    }
    await page.getByRole("dialog").screenshot({ path: resolve(output, "02-saved-current-session.png") });
    expect(errors).toEqual([]);
  } finally {
    const page = browser.contexts()[0]?.pages()[0];
    if (page) {
      await page.screenshot({ path: resolve(output, "last-state.png") });
      writeFileSync(resolve(output, "last-state.json"), JSON.stringify({ errors, body: await page.locator("body").innerText() }, null, 2));
    }
    await browser.close();
    await vite.close();
  }
}, 90_000);
