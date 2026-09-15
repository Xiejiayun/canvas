import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { expect, it, onTestFinished } from "vitest";

const { chromium } = createRequire(new URL("../../../browser-runner/package.json", import.meta.url))("playwright");

it("keeps the Copilot connection spinner rotating while waiting and clears it on success", async () => {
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
  let finishTest: (() => void) | undefined;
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
            response.end(JSON.stringify(connection));
          } else if (request.method === "GET" && request.url === "/api/account/github-copilot/models") {
            response.end(JSON.stringify({ models: [{ id: "grok-4.6", name: "Grok 4.6" }] }));
          } else if (request.method === "POST" && request.url === "/api/account/github-copilot/test") {
            let body = "";
            for await (const chunk of request) body += String(chunk);
            testBodies.push(JSON.parse(body));
            finishTest = () => response.end(JSON.stringify({ ok: true, models: ["grok-4.6"], message: "Connected. Verified GitHub Copilot generation with grok-4.6." }));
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
    const model = page.getByRole("dialog").locator("form select");
    await page.waitForFunction(() => [...document.querySelectorAll("button")].some(button => button.textContent === "Test connection" && !button.disabled));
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
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
    await vite.close();
  }
}, 60_000);
