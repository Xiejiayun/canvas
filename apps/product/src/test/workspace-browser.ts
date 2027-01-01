import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Locator, type Page } from "playwright";
import { afterAll, beforeAll, expect, onTestFinished } from "vitest";
import { mountAppFixture } from "./app-mount";
import { createIsolatedBrowserViteCache, startWarmBrowserViteServer } from "./browser-vite-harness";

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch({ executablePath: process.env["BROWSER_EXECUTABLE_PATH"] || undefined });
});
afterAll(async () => { await browser?.close(); });

// Share the process for this file, but give each fixture its own storage, clock and routes.
export async function openWorkspacePage(viewport: { width: number; height: number }) {
  const context = await browser.newContext({ viewport });
  onTestFinished(() => context.close());
  return context.newPage();
}

// A button may fit just inside the scrollport even when its focus outline would be clipped.
export async function expectTabFocusInside(target: Locator, container: string) {
  await target.evaluate((element, selector) => {
    const panel = element.closest<HTMLElement>(selector)!;
    panel.scrollTop += element.getBoundingClientRect().bottom - panel.getBoundingClientRect().bottom + 1;
  }, container);
  await target.page().keyboard.press("Tab");
  const { focused, clearance } = await target.evaluate((element, selector) => {
    const panel = element.closest(selector)!.getBoundingClientRect();
    const box = element.getBoundingClientRect();
    return { focused: element === document.activeElement, clearance: Math.min(box.top - panel.top, panel.bottom - box.bottom) };
  }, container);
  expect(focused, container).toBe(true);
  // The workspace uses a 2px outline with a 2px offset.
  expect(clearance, container).toBeGreaterThanOrEqual(4);
}

async function prepareDrawerFixture(fixture: string, prepare?: (page: Page) => Promise<void>) {
  const root = fileURLToPath(new URL("../..", import.meta.url));
  const { cacheDir, cleanup } = createIsolatedBrowserViteCache(resolve(root, "node_modules/.cache/workspace-drawer-tests"));
  onTestFinished(cleanup);
  const vite = await startWarmBrowserViteServer({ root, cacheDir, plugins: [{
    name: "workspace-drawer-test",
    resolveId(id) { if (id === "virtual:workspace-drawer-test") return "\0workspace-drawer-test"; },
    load(id) { if (id === "\0workspace-drawer-test") return fixture; },
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        if (request.url !== "/") return next();
        response.setHeader("content-type", "text/html");
        response.end('<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div><script type="module" src="/@id/virtual:workspace-drawer-test"></script>');
      });
    },
  }] }, ["virtual:workspace-drawer-test"]);
  onTestFinished(() => vite.close());
  const address = vite.httpServer?.address();
  if (!address || typeof address === "string") throw new Error("Workspace fixture did not start");
  const page = await openWorkspacePage({ width: 1440, height: 920 });
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await prepare?.(page);
  return { page, errors, url: `http://127.0.0.1:${address.port}/` };
}

export async function openDrawerFixture(fixture: string, prepare?: (page: Page) => Promise<void>) {
  const { page, errors, url } = await prepareDrawerFixture(fixture, prepare);
  await page.goto(url, { waitUntil: "domcontentloaded" });
  return { page, errors };
}

export async function openWorkspaceFixture(fixture: string, prepare?: (page: Page) => Promise<void>) {
  const { page, errors, url } = await prepareDrawerFixture(fixture, prepare);
  const menu = page.getByLabel("More workspace tools");
  await mountAppFixture(url, menu);
  return { page, menu, errors };
}
