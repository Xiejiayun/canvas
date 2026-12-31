import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { expect, it, onTestFinished } from "vitest";
import { createIsolatedBrowserViteCache, startWarmBrowserViteServer } from "../test/browser-vite-harness";

it("recovers the original page only on request when the entry or a required import fails", async () => {
  const root = fileURLToPath(new URL("../..", import.meta.url));
  const { cacheDir, cleanup } = createIsolatedBrowserViteCache(resolve(root, "node_modules/.cache/startup-tests"));
  onTestFinished(cleanup);
  const server = await startWarmBrowserViteServer({ cacheDir, appType: "spa" }, ["/src/client/main.tsx"]);
  onTestFinished(() => server.close());
  const address = server.httpServer?.address();
  if (!address || typeof address === "string") throw new Error("Missing test port");
  const browser = await chromium.launch({ executablePath: process.env["BROWSER_EXECUTABLE_PATH"] || undefined });
  onTestFinished(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 568 } });
  const url = `http://127.0.0.1:${address.port}/?from=library&canvasId=board-1#selection`;
  const navigations: string[] = [];
  page.on("request", (request) => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) navigations.push(request.url());
  });
  await page.route("**/src/client/main.tsx*", (route) => route.fulfill({
    status: 503, contentType: "text/javascript", body: "private-diagnostic-marker",
  }), { times: 1 });
  await page.goto(url);
  const reload = page.getByRole("button", { name: "重新加载页面", exact: true });
  expect(await reload.isVisible()).toBe(true);
  expect(await reload.evaluate((button) => button.getBoundingClientRect().height)).toBeGreaterThanOrEqual(38);
  expect(await page.getByRole("alert").innerText()).not.toContain("private-diagnostic-marker");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(navigations).toHaveLength(1);

  await page.route("**/src/client/App.tsx*", (route) => route.abort("failed"), { times: 1 });
  await page.keyboard.press("Tab");
  expect(await reload.evaluate((button) => document.activeElement === button)).toBe(true);
  await Promise.all([page.waitForNavigation(), page.keyboard.press("Enter")]);
  expect(await reload.isVisible()).toBe(true);
  expect(page.url()).toBe(url);
  expect(navigations).toHaveLength(2);

  await Promise.all([page.waitForNavigation(), reload.click()]);
  await page.locator("#home-main").waitFor();
  expect(await reload.count()).toBe(0);
  expect(page.url()).toBe(url);
  expect(navigations).toHaveLength(3);
}, 90_000);
