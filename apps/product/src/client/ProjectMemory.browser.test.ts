import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { expect, it, onTestFinished } from "vitest";
import { BROWSER_TEST_MOUNT_TIMEOUT_MS, createIsolatedBrowserViteCache, startWarmBrowserViteServer } from "../test/browser-vite-harness";

async function openWorkspace() {
  const root = fileURLToPath(new URL("../..", import.meta.url));
  const { cacheDir, cleanup } = createIsolatedBrowserViteCache(resolve(root, "node_modules/.cache/project-memory-tests"));
  onTestFinished(cleanup);
  const fixture = `
    import React from "react";
    import { createRoot } from "react-dom/client";
    import { App } from "/src/client/App.tsx";
    import { createFixtureProductAdapter, ProductApiError } from "/src/client/product-adapter.ts";
    import "/src/client/styles.css";
    const store = createFixtureProductAdapter();
    let context = await store.loadProjectContext();
    const snapshot = () => ({
      projectId: context.projectId, boardRevision: context.revisionNumber, contextRevisionId: context.id,
      projectName: "Memory test", intent: "", prototypes: [], conversations: []
    });
    window.saves = [];
    const adapter = {
      ...store,
      async loadWorkspace() { return snapshot(); },
      async saveProjectContext(request) {
        window.saves.push(request);
        const conflict = await new Promise(resolve => { window.finishSave = resolve; });
        context = await store.saveProjectContext(conflict ? { ...request, projectGoals: ["Another editor"] } : request);
        if (conflict) throw new ProductApiError("Stale revision", 409, "conflict");
        return context;
      }
    };
    createRoot(document.getElementById("root")).render(React.createElement(App, { adapter, initialSnapshot: snapshot() }));
  `;
  const vite = await startWarmBrowserViteServer({ root, cacheDir, plugins: [{
    name: "project-memory-test",
    resolveId(id) { if (id === "virtual:project-memory-test") return "\0project-memory-test"; },
    load(id) { if (id === "\0project-memory-test") return fixture; },
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        if (request.url !== "/") return next();
        response.setHeader("content-type", "text/html");
        response.end('<!doctype html><div id="root"></div><script type="module" src="/@id/virtual:project-memory-test"></script>');
      });
    },
  }] }, ["virtual:project-memory-test"]);
  onTestFinished(() => vite.close());
  const address = vite.httpServer?.address();
  if (!address || typeof address === "string") throw new Error("Project Memory fixture did not start");
  const browser = await chromium.launch({ executablePath: process.env["BROWSER_EXECUTABLE_PATH"] || undefined });
  onTestFinished(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 920 } });
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${address.port}/`, { waitUntil: "domcontentloaded" });
  const menu = page.getByLabel("More workspace tools");
  await menu.waitFor({ timeout: BROWSER_TEST_MOUNT_TIMEOUT_MS });
  const drawer = page.getByRole("dialog", { name: "Project memory" });
  const goals = drawer.locator('[name="project-goals"]');
  const open = async () => {
    await menu.click();
    await page.getByRole("button", { name: "Project Memory", exact: true }).click();
    await goals.waitFor();
  };
  await open();
  return { page, drawer, goals, open, errors, save: drawer.getByRole("button", { name: "Save revision" }) };
}

it("keeps changes made during a save and protects the draft when another revision wins", async () => {
  const { page, drawer, goals, errors, save } = await openWorkspace();
  await goals.fill("First change");
  await save.click();
  await drawer.getByRole("button", { name: "Saving" }).waitFor();
  await goals.fill("Later change");
  await page.evaluate("window.finishSave(false)");
  await drawer.getByText(/revision 2 ·/).waitFor();
  expect(await goals.inputValue()).toBe("Later change");
  expect(await save.isEnabled()).toBe(true);
  await save.click();
  await drawer.getByRole("button", { name: "Saving" }).waitFor();
  await page.evaluate("window.finishSave(true)");
  await drawer.getByText(/revision 3 ·/).waitFor();
  expect(await goals.inputValue()).toBe("Later change");
  expect(await save.isDisabled()).toBe(true);
  expect(await drawer.getByRole("alert").innerText()).toMatch(/copy/i);
  expect(await page.evaluate("window.saves")).toMatchObject([
    { expectedRevisionNumber: 1, expectedBoardRevision: 1, projectGoals: ["First change"] },
    { expectedRevisionNumber: 2, expectedBoardRevision: 2, projectGoals: ["Later change"] },
  ]);
  const reset = drawer.getByRole("button", { name: /Reset/ });
  page.once("dialog", dialog => dialog.dismiss());
  await reset.click();
  expect(await goals.inputValue()).toBe("Later change");
  page.once("dialog", dialog => dialog.accept());
  await reset.click();
  expect(await goals.inputValue()).toBe("Another editor");
  expect(await save.isDisabled()).toBe(true);
  expect(errors).toEqual([]);
}, 90_000);

it("retains Project Memory across drawer changes and warns before leaving with a draft", async () => {
  const { page, drawer, goals, open, errors, save } = await openWorkspace();
  await goals.fill("Keep this goal");
  await drawer.getByRole("button", { name: "Close Project Memory" }).click();
  expect(await drawer.isVisible()).toBe(false);
  await open();
  expect(await goals.inputValue()).toBe("Keep this goal");
  await page.getByRole("button", { name: "Comments", exact: true }).click();
  expect(await drawer.isVisible()).toBe(false);
  const home = page.getByRole("button", { name: "Back to sessions" });
  const confirmations: string[] = [];
  page.on("dialog", async dialog => { confirmations.push(dialog.message()); await dialog.dismiss(); });
  await home.click();
  expect(confirmations).toEqual([expect.stringMatching(/unsaved project memory/i)]);
  await open();
  expect(await goals.inputValue()).toBe("Keep this goal");
  await save.click();
  await drawer.getByRole("button", { name: "Saving" }).waitFor();
  await page.evaluate("window.finishSave(false)");
  await drawer.getByText(/revision 2 ·/).waitFor();
  expect(await save.isDisabled()).toBe(true);
  await home.click();
  await home.waitFor({ state: "detached" });
  expect(confirmations).toHaveLength(1);
  expect(errors).toEqual([]);
}, 90_000);
