import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { join } from "node:path";
import test from "node:test";
import type { HtmlPrototypeDocument } from "@societas/prototype-artifacts";
import { materializeHtmlDesignAssets } from "../src/html-design-assets.js";
import { buildUiDeliverable } from "../src/ui-deliverable.js";

const { chromium, firefox } = createRequire(new URL("../../../apps/browser-runner/package.json", import.meta.url))("playwright");

test("portable fonts and semantic icons render and change state in sandboxed HTML downloads and original-source exports", { timeout: 60_000 }, async () => {
  const source = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="canvas-assets/typography.css"><style>
body{margin:0;background:#f7f5ef;color:#192d29;font-family:"Inter Variable",sans-serif}main{padding:40px 24px;max-width:900px;margin:auto}h1{font:600 clamp(42px,6vw,64px)/1.04 "Newsreader Variable",serif;max-width:640px;letter-spacing:-.035em;margin:24px 0}p{line-height:1.65;max-width:560px;font-weight:450}.eyebrow{font-size:12px;text-transform:uppercase;letter-spacing:.14em}.tools{display:flex;flex-wrap:wrap;gap:24px 32px;padding:28px;border-radius:20px;background:#192d29;color:#b8e6cb;margin:28px 0}.tool{display:flex;align-items:center;gap:12px;min-width:120px}.tool-name{font-size:14px;color:#f7f5ef}.icon{display:inline-block;width:24px;height:24px;flex-shrink:0;background:currentColor;mask:var(--icon) center/contain no-repeat}.actions{display:flex;gap:20px;align-items:center}button{display:inline-flex;gap:10px;align-items:center;min-height:44px;padding:10px 14px;border:1px solid #d3cec0;border-radius:10px;background:transparent;color:#a54723;font:500 14px "Inter Variable",sans-serif;cursor:pointer}button[aria-pressed="true"]{color:#276e50}#save-icon{--icon:url("canvas-assets/icons/bookmark.svg")}button[aria-pressed="true"] #save-icon{--icon:url("canvas-assets/icons/bookmark-check.svg")}img{width:24px;height:24px}
</style></head><body><main><p class="eyebrow">Portable typography and icons</p><h1>Everyday tools,<br>clearly marked.</h1><p>Useful symbols make each destination easier to find. Labels keep their meaning clear, while one outline style brings the interface together.</p><section class="tools" aria-label="Your tools">
<div class="tool"><span id="workspace-icon" class="icon" style="--icon:url('canvas-assets/icons/panels-top-left.svg')" aria-hidden="true"></span><span class="tool-name">Workspace</span></div>
<div class="tool"><span id="messages-icon" class="icon" style="--icon:url('canvas-assets/icons/mailbox.svg')" aria-hidden="true"></span><span class="tool-name">Messages</span></div>
<div class="tool"><span id="care-icon" class="icon" style="--icon:url('canvas-assets/icons/stethoscope.svg')" aria-hidden="true"></span><span class="tool-name">Care</span></div>
<div class="tool"><span id="travel-icon" class="icon" style="--icon:url('canvas-assets/icons/train-front.svg')" aria-hidden="true"></span><span class="tool-name">Travel</span></div>
<div class="tool"><span id="dining-icon" class="icon" style="--icon:url('canvas-assets/icons/utensils.svg')" aria-hidden="true"></span><span class="tool-name">Dining</span></div>
</section><div class="actions"><img id="search-icon" src="canvas-assets/icons/search.svg" alt="Search"><button id="save" type="button" aria-pressed="false"><span id="save-icon" class="icon" aria-hidden="true"></span><span id="save-label">Save collection</span></button></div></main><script>
document.querySelector('#save').addEventListener('click',function(){const saved=this.getAttribute('aria-pressed')!=='true';this.setAttribute('aria-pressed',String(saved));document.querySelector('#save-label').textContent=saved?'Collection saved':'Save collection';});
</script></body></html>`;
  const files = materializeHtmlDesignAssets([{ path: "index.html", content: source }]);
  const document: HtmlPrototypeDocument = { schemaVersion: 1, kind: "html", prototypeId: "asset-browser", name: "Portable design", preset: "web", defaultViewport: { width: 1280, height: 800 }, entrypoint: "index.html", files, createdAt: "2026-09-14", updatedAt: "2026-09-14" };
  const deliverable = buildUiDeliverable({ artifactId: document.prototypeId, projectId: "asset-browser", revisionId: "asset-rev", revisionNumber: 1, status: "draft", document, contentHash: createHash("sha256").update(JSON.stringify(document)).digest("hex"), createdAt: document.createdAt, createdBy: "asset-test" });
  const unexpectedRequests: string[] = [];
  const server = createServer((request, response) => {
    const path = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
    if (path === "/export.html") { response.writeHead(200, { "content-type": "text/html" }).end(deliverable.html.bytes); return; }
    const file = files.find(file => `/source/${file.path}` === path);
    if (file) { response.writeHead(200, { "content-type": file.path.endsWith(".css") ? "text/css" : file.path.endsWith(".svg") ? "image/svg+xml" : "text/html" }).end(file.content); return; }
    if (path !== "/favicon.ico") unexpectedRequests.push(path);
    response.writeHead(404).end();
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); assert.ok(address && typeof address === "object");
  const engine = process.env["HTML_ASSET_BROWSER_ENGINE"] === "firefox" ? firefox : chromium;
  const browser = await engine.launch({ headless: true }).catch(async (error: unknown) => {
    await new Promise<void>(resolve => server.close(() => resolve()));
    throw error;
  });
  try {
    const page = await browser.newPage();
    const pixelInspector = await browser.newPage();
    const assertVisibleOutline = async (screenshot: Buffer, color: number[], label: string) => {
      const pixels: { colored: number; total: number } = await pixelInspector.evaluate(async ({ data, color }: { data: string; color: number[] }) => {
        const image = new Image(); image.src = data; await image.decode();
        const canvas = globalThis.document.createElement("canvas"); canvas.width = image.width; canvas.height = image.height;
        const context = canvas.getContext("2d")!; context.drawImage(image, 0, 0);
        const rgba = context.getImageData(0, 0, canvas.width, canvas.height).data;
        let colored = 0;
        for (let offset = 0; offset < rgba.length; offset += 4) {
          // Include antialiased edge pixels in the 1.75px strokes at a 1x viewport.
          if (color.every((value, channel) => Math.abs(rgba[offset + channel]! - value) <= 32)) colored++;
        }
        return { colored, total: canvas.width * canvas.height };
      }, { data: `data:image/png;base64,${screenshot.toString("base64")}`, color });
      assert.ok(pixels.colored > 30, `${label}: expected visible strokes in the inherited color, got ${pixels.colored} pixels`);
      assert.ok(pixels.colored < pixels.total / 2, `${label}: expected an outline, not a solid mask rectangle`);
    };
    const errors: string[] = []; page.on("pageerror", (error: Error) => errors.push(error.message));
    page.on("request", (request: { url(): string }) => {
      if (/^https?:/u.test(request.url()) && !request.url().startsWith(`http://127.0.0.1:${address.port}/`)) unexpectedRequests.push(request.url());
    });
    for (const exported of [true, false]) {
      for (const width of [1280, 390]) {
        await page.setViewportSize({ width, height: 800 });
        await page.goto(`http://127.0.0.1:${address.port}/${exported ? "export.html" : "source/index.html"}`);
        if (exported) await page.locator('#canvas-html-app[data-canvas-html-ready="true"]').waitFor();
        const surface = exported ? await (await page.locator("#canvas-html-app").elementHandle())!.contentFrame() : page;
        assert.ok(surface);
        const result: { loadedFonts: string[]; imageWidth: number; masks: string[]; colors: string[]; overflow: boolean } = await surface.evaluate(`(async()=>{
          await document.fonts.ready; const image=document.querySelector('#search-icon'); await image.decode();
          const icons=Array.from(document.querySelectorAll('.tools .icon'));
          return {loadedFonts:Array.from(document.fonts).filter(font=>font.status==='loaded').map(font=>font.family),imageWidth:image.naturalWidth,masks:icons.map(icon=>getComputedStyle(icon).maskImage),colors:icons.map(icon=>getComputedStyle(icon).backgroundColor),overflow:document.documentElement.scrollWidth>innerWidth};
        })()`);
        const evidenceDirectory = process.env["HTML_DESIGN_ASSET_EVIDENCE_DIR"];
        if (evidenceDirectory) { await mkdir(evidenceDirectory, { recursive: true }); await page.screenshot({ path: join(evidenceDirectory, `${engine.name()}-${exported ? "html" : "source"}-${width}.png`), fullPage: true }); }
        assert.deepEqual(result.loadedFonts.map(family => family.replaceAll('"', "")).sort(), ["Inter Variable", "Newsreader Variable"]);
        assert.ok(result.imageWidth > 0);
        assert.equal(result.overflow, false);
        assert.equal(result.masks.length, 5);
        for (const mask of result.masks) assert.match(mask, exported ? /data:image\/svg\+xml/u : /canvas-assets\/icons\/[a-z-]+\.svg/u);
        assert.deepEqual(result.colors, Array(5).fill("rgb(184, 230, 203)"));
        for (const id of ["workspace", "messages", "care", "travel", "dining"]) {
          await assertVisibleOutline(await surface.locator(`#${id}-icon`).screenshot(), [184, 230, 203], `${id} (${width}, ${exported ? "export" : "source"})`);
        }
        const beforeSave = await surface.locator("#save-icon").screenshot();
        const beforeMask = await surface.locator("#save-icon").evaluate((icon: Element) => getComputedStyle(icon).maskImage);
        await assertVisibleOutline(beforeSave, [165, 71, 35], "unsaved bookmark");
        await surface.getByRole("button", { name: "Save collection" }).click();
        assert.equal(await surface.getByRole("button", { name: "Collection saved" }).getAttribute("aria-pressed"), "true");
        const afterSave = await surface.locator("#save-icon").screenshot();
        const afterMask = await surface.locator("#save-icon").evaluate((icon: Element) => getComputedStyle(icon).maskImage);
        assert.notEqual(afterMask, beforeMask, "saving must select the checked bookmark asset");
        await assertVisibleOutline(afterSave, [39, 110, 80], "saved bookmark");
        assert.notDeepEqual(afterSave, beforeSave, "saving must change the rendered icon and inherited color");
        if (evidenceDirectory) { await page.screenshot({ path: join(evidenceDirectory, `${engine.name()}-${exported ? "html" : "source"}-${width}-saved.png`), fullPage: true }); }
      }
    }
    assert.deepEqual(errors, []);
    assert.deepEqual(unexpectedRequests, []);
  } finally {
    await browser.close();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});
