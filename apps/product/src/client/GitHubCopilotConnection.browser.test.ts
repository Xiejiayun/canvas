import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { expect, it, onTestFinished } from "vitest";

const { chromium } = createRequire(new URL("../../../browser-runner/package.json", import.meta.url))("playwright");

it("keeps Copilot loading and action spinners rotating and fits desktop and mobile", async () => {
  const root = fileURLToPath(new URL("../..", import.meta.url));
  const connection = {
    enabled: true,
    connection: { version: 3, authorized: true, selected: true, githubUser: { id: "test-user", login: "canvas-test-user" }, model: "grok-4.6", timeoutMs: 180_000 },
  };
  // Exercise the actual dialog, connection component, and HTTP client against a local
  // API fixture. This regression performs no real GitHub authorization or inference.
  const code = `import React from 'react';import{createRoot}from'react-dom/client';
    import{ModelConnectionDialog}from'/src/client/ModelConnectionDialog.tsx';
    import{createGitHubCopilotClient}from'/src/client/github-copilot-client.ts';
    import'/src/client/styles.css';import'/src/client/home.css';import'/src/client/workspace-theme.css';
    const models={getSettings:async()=>({protocol:'openai-responses',baseUrl:'',model:'',timeoutMs:180000,hasApiKey:false})};
    createRoot(document.getElementById('root')).render(React.createElement(ModelConnectionDialog,{
      open:true,models,accountAvailable:true,copilot:createGitHubCopilotClient(),copilotState:${JSON.stringify(connection)},onClose:()=>{}
    }));`;
  const testBodies: unknown[] = [];
  const accountBodies: { method: string; body: unknown }[] = [];
  let finishLoading: (() => void) | undefined;
  let finishTest: (() => void) | undefined;
  let finishAction: (() => void) | undefined;
  let initialLoading = true;
  let disconnected = false;
  const cacheRoot = resolve(root, "node_modules/.cache/copilot-connection-tests");
  mkdirSync(cacheRoot, { recursive: true });
  const cacheDir = mkdtempSync(resolve(cacheRoot, "vite-"));
  onTestFinished(() => {
    if (dirname(cacheDir) !== cacheRoot) throw new Error("Vite test cache escaped its cleanup directory.");
    rmSync(cacheDir, { recursive: true, force: true });
  });
  const vite = await createServer({
    root, cacheDir, configFile: false, appType: "custom", logLevel: "error", esbuild: { jsx: "automatic" },
    plugins: [{
      name: "copilot-connection-test",
      resolveId(id) { if (id === "virtual:copilot-connection-test") return "\0copilot-connection-test"; },
      load(id) { if (id === "\0copilot-connection-test") return code; },
      configureServer(server) {
        server.middlewares.use(async (request, response, next) => {
          if (request.url === "/test") {
            response.setHeader("content-type", "text/html");
            response.end(await server.transformIndexHtml("/test", '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="icon" href="data:,"><title>Local Copilot connection regression</title></head><body><div id="root"></div><script type="module" src="/@id/virtual:copilot-connection-test"></script></body></html>'));
            return;
          }
          if (!request.url?.startsWith("/api/")) return next();
          response.setHeader("content-type", "application/json");
          if (request.method === "GET" && request.url === "/api/account/github-copilot") {
            const respond = () => response.end(JSON.stringify(disconnected ? { ...connection, connection: { version: 0, authorized: false, selected: false, timeoutMs: 180_000 } } : connection));
            if (initialLoading) finishLoading = () => { initialLoading = false; respond(); };
            else respond();
          } else if (request.method === "GET" && request.url === "/api/account/github-copilot/models") {
            response.end(JSON.stringify({ models: [{ id: "grok-4.6", name: "Grok 4.6" }] }));
          } else if (request.method === "POST" && request.url === "/api/account/github-copilot/test") {
            let body = "";
            for await (const chunk of request) body += String(chunk);
            testBodies.push(JSON.parse(body));
            finishTest = () => response.end(JSON.stringify({ ok: true, models: ["grok-4.6"], message: "Connected. Verified GitHub Copilot generation with grok-4.6." }));
          } else if ((request.method === "PUT" || request.method === "DELETE") && request.url === "/api/account/github-copilot") {
            let body = "";
            for await (const chunk of request) body += String(chunk);
            accountBodies.push({ method: request.method, body: JSON.parse(body) });
            finishAction = () => {
              if (request.method === "DELETE") { disconnected = true; response.statusCode = 204; response.end(); }
              else response.end(JSON.stringify(connection));
            };
          } else if (request.method === "POST" && request.url === "/api/auth/github-copilot/start") {
            finishAction = () => { response.statusCode = 503; response.end(JSON.stringify({ error: { message: "Local fixture authorization unavailable." } })); };
          } else {
            response.statusCode = 404;
            response.end(JSON.stringify({ error: { message: "Unexpected local fixture request." } }));
          }
        });
      },
    }],
    server: { host: "127.0.0.1", port: 0, hmr: false, watch: null },
  });
  await vite.listen();
  const address = vite.httpServer!.address();
  if (!address || typeof address === "string") throw new Error("Test server has no port");
  const executablePath = [process.env["BROWSER_EXECUTABLE_PATH"], chromium.executablePath(), "C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"].find(path => path && existsSync(path));
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) }).catch(async (error: unknown) => { await vite.close(); throw error; });
  const output = resolve(root, "../../output/playwright/copilot-connection");
  mkdirSync(output, { recursive: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
    const errors: string[] = [];
    page.on("pageerror", (error: Error) => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${address.port}/test`);
    const testButton = page.getByRole("button", { name: "Test connection", exact: true });
    const useButton = page.getByRole("button", { name: "Use Copilot", exact: true });
    const dialog = page.getByRole("dialog");
    const model = dialog.locator("form select");
    await page.getByText("Loading GitHub Copilot…", { exact: true }).waitFor();
    const loadingSpinner = page.getByRole("status").locator("svg.spin");
    for (const reducedMotion of ["no-preference", "reduce"] as const) {
      await page.emulateMedia({ reducedMotion });
      expect(await loadingSpinner.evaluate((element: SVGElement) => element.getAnimations()[0]?.playState)).toBe("running");
      const transform = await loadingSpinner.evaluate((element: SVGElement) => getComputedStyle(element).transform);
      await expect.poll(() => loadingSpinner.evaluate((element: SVGElement) => getComputedStyle(element).transform)).not.toBe(transform);
    }
    await page.setViewportSize({ width: 390, height: 844 });
    const loadingBounds = await page.getByRole("status").boundingBox();
    expect(loadingBounds?.height).toBeLessThan(25);
    expect(await dialog.evaluate((element: HTMLElement) => element.scrollWidth <= element.clientWidth)).toBe(true);
    await dialog.screenshot({ path: resolve(output, "loading-mobile.png") });
    await expect.poll(() => finishLoading !== undefined).toBe(true);
    finishLoading!();
    await page.waitForFunction(() => [...document.querySelectorAll("button")].some(button => button.textContent === "Test connection" && !button.disabled));
    await dialog.screenshot({ path: resolve(output, "connected-mobile.png") });
    expect(await dialog.locator("footer button").count()).toBe(2);
    await page.setViewportSize({ width: 1280, height: 1000 });
    expect(await model.inputValue()).toBe("grok-4.6");
    expect(await useButton.isEnabled()).toBe(false);
    await testButton.click();
    await expect.poll(() => testBodies.length).toBe(1);
    expect(await page.getByRole("status").count()).toBe(0);
    expect(await page.getByRole("dialog").textContent()).not.toMatch(/Waiting for GitHub Copilot|Testing Grok|elapsed/);
    expect(await testButton.getAttribute("aria-busy")).toBe("true");
    for (const name of ["Test connection", "Disconnect", "Reconnect GitHub", "Use Copilot"]) {
      expect(await page.getByRole("button", { name, exact: true }).isEnabled()).toBe(false);
    }
    expect(await model.isEnabled()).toBe(false);
    const spinner = testButton.locator("svg.spin");
    for (const reducedMotion of ["no-preference", "reduce"] as const) {
      await page.emulateMedia({ reducedMotion });
      expect(await spinner.isVisible()).toBe(true);
      const initialMotion = await spinner.evaluate((element: SVGElement) => ({
        playState: element.getAnimations()[0]?.playState,
        time: Number(element.getAnimations()[0]?.currentTime ?? 0),
        transform: getComputedStyle(element).transform,
      }));
      expect(initialMotion.playState).toBe("running");
      await expect.poll(() => spinner.evaluate((element: SVGElement) => getComputedStyle(element).transform)).not.toBe(initialMotion.transform);
      const currentTime = await spinner.evaluate((element: SVGElement) => Number(element.getAnimations()[0]?.currentTime ?? 0));
      expect(currentTime).toBeGreaterThan(initialMotion.time);
      expect(await testButton.evaluate((element: HTMLButtonElement) => getComputedStyle(element).opacity)).toBe("1");
      await page.getByRole("dialog").screenshot({ path: resolve(output, reducedMotion === "reduce" ? "testing-reduced-motion.png" : "testing.png") });
    }

    expect(finishTest).toBeDefined();
    finishTest!();
    await page.getByText("Connected. Verified GitHub Copilot generation with grok-4.6.", { exact: true }).waitFor();
    expect(await page.getByRole("alert").count()).toBe(0);
    expect(await testButton.isEnabled()).toBe(true);
    expect(await testButton.getAttribute("aria-busy")).toBe("false");
    expect(await spinner.count()).toBe(0);
    expect(await model.isEnabled()).toBe(true);
    expect(await useButton.isEnabled()).toBe(true);
    expect(testBodies).toEqual([{ connection: { model: "grok-4.6", timeoutMs: 180_000 } }]);
    await page.getByRole("dialog").screenshot({ path: resolve(output, "connected.png") });
    for (const [name, completedText] of [
      ["Use Copilot", "GitHub Copilot is now selected for Canvas generation."],
      ["Reconnect GitHub", "Local fixture authorization unavailable."],
      ["Disconnect", "GitHub Copilot disconnected from Canvas."],
    ] as const) {
      finishAction = undefined;
      const action = page.getByRole("button", { name, exact: true });
      await action.click();
      await expect.poll(() => finishAction !== undefined).toBe(true);
      expect(await action.getAttribute("aria-busy")).toBe("true");
      expect(await action.isEnabled()).toBe(false);
      expect(await action.evaluate((element: HTMLButtonElement) => getComputedStyle(element).opacity)).toBe("1");
      const actionSpinner = action.locator("svg.spin");
      expect(await actionSpinner.evaluate((element: SVGElement) => element.getAnimations()[0]?.playState)).toBe("running");
      const transform = await actionSpinner.evaluate((element: SVGElement) => getComputedStyle(element).transform);
      await expect.poll(() => actionSpinner.evaluate((element: SVGElement) => getComputedStyle(element).transform)).not.toBe(transform);
      finishAction!();
      await page.getByText(completedText, { exact: true }).waitFor();
      expect(await dialog.locator("svg.spin").count()).toBe(0);
    }
    expect(accountBodies).toEqual([
      { method: "PUT", body: { expectedVersion: 3, connection: { model: "grok-4.6", timeoutMs: 180_000 } } },
      { method: "DELETE", body: { expectedVersion: 3 } },
    ]);
    expect(await page.getByRole("button", { name: "Connect GitHub", exact: true }).isEnabled()).toBe(true);
    expect(await page.getByText("canvas-test-user", { exact: true }).count()).toBe(0);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
    await vite.close();
  }
}, 60_000);
