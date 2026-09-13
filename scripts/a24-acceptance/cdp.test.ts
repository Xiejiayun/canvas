import assert from "node:assert/strict";
import test from "node:test";

import { CdpBrowser } from "./cdp.ts";

async function withBrowser(run: (browser: CdpBrowser) => Promise<void>): Promise<void> {
  const browser = new CdpBrowser();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      (async () => { await browser.launch(); await run(browser); })(),
      new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error("Chromium navigation regression timed out")), 10_000); }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    await browser.close();
  }
}

async function waitForElement(browser: CdpBrowser, id: string): Promise<void> {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    if (await browser.evaluate<boolean>(`document.getElementById(${JSON.stringify(id)}) !== null`)) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`Navigation target ${id} did not load`);
}

async function makeDirtyFixture(browser: CdpBrowser): Promise<void> {
  await browser.navigate("data:text/html,<button id=edit>Edit</button>");
  await waitForElement(browser, "edit");
  await browser.evaluate(`addEventListener("beforeunload", event => { event.preventDefault(); event.returnValue = ""; }); true;`);
  await browser.dispatchMouse("mousePressed", 20, 20);
  await browser.dispatchMouse("mouseReleased", 20, 20);
}

test("explicit fixture reload accepts a real beforeunload dialog and reaches the next cohort", { timeout: 15_000 }, async () => {
  await withBrowser(async (browser) => {
    await makeDirtyFixture(browser);
    const dialog = browser.waitForEvent<{ type: string }>("Page.javascriptDialogOpening", { timeoutMs: 5_000 });
    const navigation = browser.navigate("data:text/html,<main id=next-cohort>Next cohort</main>", { acceptBeforeUnload: true });
    const [observed] = await Promise.all([dialog, navigation]);
    assert.equal(observed.type, "beforeunload");
    await waitForElement(browser, "next-cohort");
  });
});

test("fixture navigation does not accept unrelated JavaScript dialogs", { timeout: 15_000 }, async () => {
  await withBrowser(async (browser) => {
    const dialog = browser.waitForEvent<{ type: string }>("Page.javascriptDialogOpening", { timeoutMs: 5_000 });
    const closed = browser.waitForEvent("Page.javascriptDialogClosed", { timeoutMs: 5_000 }).then(() => true, () => false);
    const navigation = browser.navigate("data:text/html,<script>alert('Inspect this alert')</script><main id=after-alert>Loaded</main>", { acceptBeforeUnload: true });
    void navigation.catch(() => undefined);
    assert.equal((await dialog).type, "alert");
    const automaticallyAccepted = await Promise.race([closed, new Promise<false>((resolve) => setTimeout(() => resolve(false), 500))]);
    assert.equal(automaticallyAccepted, false);
  });
});
