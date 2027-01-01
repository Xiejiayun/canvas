import type { Locator, Page, Request, Response } from "playwright";
import { BROWSER_TEST_MOUNT_TIMEOUT_MS } from "./browser-vite-harness";

async function appState(page: Page) {
  if (page.isClosed()) return "closed";
  return page.locator("body").evaluate(body => {
    if (body.querySelector('.module-load-notice > [role="alert"]')) return "module-error";
    if (body.querySelector('.module-load-panel[role="alert"]')) return "render-error";
    if (body.querySelector('.module-load-notice > [role="status"], .session-loading')) return "loading";
    return body.querySelector("#root > *") ? "rendered" : "empty";
  }, undefined, { timeout: 1_000 }).catch(() => page.isClosed() ? "closed" : "unavailable");
}

export async function mountAppFixture(url: string, ready: Locator) {
  const page = ready.page();
  const origin = new URL(url).origin;
  let pageErrors = 0;
  const scripts = new Map<Request, string>();
  function record(request: Request, status: number | "network") {
    // Chromium can emit both response and requestfailed for the same script.
    if (request.resourceType() !== "script" || scripts.has(request) || scripts.size >= 4) return;
    const source = new URL(request.url());
    if (source.origin !== origin || request.serviceWorker() || request.frame() !== page.mainFrame()) return;
    const kind = source.pathname.startsWith("/@id/virtual:") ? "entry"
      : source.pathname === "/src/client/WorkspaceShell.tsx" ? "workspace" : "dependency";
    scripts.set(request, `${kind}=${status}`);
  }
  const failed = (request: Request) => record(request, "network");
  const responded = (response: Response) => {
    if (response.status() >= 400) record(response.request(), response.status());
  };
  const pageError = () => { pageErrors++; };
  page.on("requestfailed", failed);
  page.on("response", responded);
  page.on("pageerror", pageError);
  try {
    await page.goto(url, { waitUntil: "domcontentloaded" });
    await ready.waitFor({ timeout: BROWSER_TEST_MOUNT_TIMEOUT_MS }).catch(async (cause: unknown) => {
      // Keep the locator failure and report only categories, never script URLs or page contents.
      const details = { state: await appState(page), pageErrors, scripts: [...scripts.values()] };
      throw new Error(`${String(cause)}\nFixture mount ${JSON.stringify(details)}`, { cause });
    });
  } finally {
    page.off("requestfailed", failed);
    page.off("response", responded);
    page.off("pageerror", pageError);
  }
}
