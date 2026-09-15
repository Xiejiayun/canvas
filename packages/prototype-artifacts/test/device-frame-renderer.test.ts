import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import test from "node:test";
import { chromium } from "playwright";
import { generateDemoPrototype } from "../src/generator.js";
import { createUiReferencePrototype } from "../src/ui-reference-prototypes.js";
import { renderUiPrototypeHtml } from "../src/ui-renderer.js";

const NOW = "2026-09-15T08:00:00.000Z";

function executablePath(): string | undefined {
  return [process.env["BROWSER_EXECUTABLE_PATH"], chromium.executablePath(), "C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"].find((path): path is string => !!path && existsSync(path));
}

test("device previews reject an initial screen that is absent from the artifact", () => {
  const document = createUiReferencePrototype({ scenario: "booking", preset: "mobile", prototypeId: "booking", now: NOW });
  assert.throws(() => renderUiPrototypeHtml(document, { embedded: true, initialPageId: "missing" }), /initial page is invalid/u);
});

test("embedded device previews hide review chrome and preserve fixed or responsive screen geometry", { timeout: 60_000 }, async (t) => {
  const executable = executablePath();
  const browser = await chromium.launch({ headless: true, ...(executable === undefined ? {} : { executablePath: executable }) });
  const errors: string[] = [];
  try {
    const page = await browser.newPage({ viewport: { width: 375, height: 667 } });
    page.on("pageerror", (error) => errors.push(error.message));
    const measures = () => page.evaluate<{
      x: number; y: number; width: number; height: number;
      toolbar: string; skip: string; transform: string; padding: string; embedded: boolean;
    }>(`(() => {
      const surface = document.querySelector('.deliverable-page');
      const bounds = surface.getBoundingClientRect();
      return {
        x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height,
        toolbar: getComputedStyle(document.querySelector('.deliverable-toolbar')).display,
        skip: getComputedStyle(document.querySelector('.deliverable-skip')).display,
        transform: getComputedStyle(surface).transform,
        padding: getComputedStyle(document.querySelector('.deliverable-stage')).padding,
        embedded: document.querySelector('#prototype-root').classList.contains('deliverable-embedded'),
      };
    })()`);

    await t.test("fixed artboards retain authored dimensions at narrow and wide device viewports", async () => {
      const document = generateDemoPrototype({ kind: "mobile", prototypeId: "fixed-device", intent: "Booking", now: NOW });
      assert.equal(document.kind, "ui");
      if (document.kind !== "ui") return;
      const original = structuredClone(document);
      const initialPageId = document.pageOrder[1]!;
      const screen = document.pages[initialPageId]!;
      await page.setContent(renderUiPrototypeHtml(document, { embedded: true, initialPageId }));
      await page.locator(`.deliverable-page[data-page-id="${initialPageId}"]`).waitFor();
      for (const viewport of [{ width: 375, height: 667 }, { width: 440, height: 956 }]) {
        await page.setViewportSize(viewport);
        assert.deepEqual(await measures(), {
          x: 0, y: 0, width: screen.width, height: screen.height,
          toolbar: "none", skip: "none", transform: "matrix(1, 0, 0, 1, 0, 0)", padding: "0px", embedded: true,
        });
      }
      const navigation = Object.values(screen.nodes).find((node) => node.type === "button" && node.navigateToPageId !== undefined);
      assert.ok(navigation?.type === "button");
      await page.locator(`[data-node-id="${navigation.id}"]`).click();
      await page.locator(`.deliverable-page[data-page-id="${navigation.navigateToPageId}"]`).waitFor();
      assert.equal((await measures()).transform, "matrix(1, 0, 0, 1, 0, 0)");
      assert.deepEqual(document, original, "Device preview must not rewrite the authored document");

      await page.setViewportSize({ width: 375, height: 667 });
      await page.setContent(renderUiPrototypeHtml(document));
      await page.locator(".deliverable-page").waitFor();
      const standalone = await measures();
      assert.equal(standalone.toolbar, "flex", "Ordinary preview keeps its review controls");
      assert.equal(standalone.embedded, false);
      assert.ok(standalone.width < document.pages[document.pageOrder[0]!]!.width, "Ordinary fixed preview still fits its artboard");
    });

    await t.test("responsive artboards fill the selected device width without a nested toolbar", async () => {
      const document = createUiReferencePrototype({ scenario: "booking", preset: "mobile", prototypeId: "responsive-device", now: NOW });
      const initialPageId = document.pageOrder.find((id) => id.endsWith(":contact"))!;
      await page.setContent(renderUiPrototypeHtml(document, { embedded: true, initialPageId }));
      await page.locator(`.deliverable-page[data-page-id="${initialPageId}"]`).waitFor();
      for (const viewport of [{ width: 375, height: 667 }, { width: 440, height: 956 }]) {
        await page.setViewportSize(viewport);
        const current = await measures();
        assert.equal(current.embedded, true);
        assert.equal(current.toolbar, "none");
        assert.equal(current.skip, "none");
        assert.equal(current.transform, "none");
        assert.equal(current.padding, "0px");
        assert.equal(current.x, 0);
        assert.equal(current.y, 0);
        assert.equal(current.width, viewport.width);
        assert.ok(current.height >= viewport.height);
      }
    });
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});
