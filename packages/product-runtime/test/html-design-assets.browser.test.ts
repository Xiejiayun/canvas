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

test("portable fonts and icons load in sandboxed HTML downloads and original-source exports", { timeout: 60_000 }, async () => {
  const source = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="canvas-assets/typography.css"><style>
body{margin:0;background:#f7f5ef;color:#192d29;font-family:"Inter Variable",sans-serif}main{padding:48px 32px;max-width:900px;margin:auto}h1{font:600 clamp(42px,6vw,72px)/1.04 "Newsreader Variable",serif;max-width:640px;letter-spacing:-.035em;margin:24px 0}p{line-height:1.65;max-width:520px;font-weight:450}.eyebrow{font-size:12px;text-transform:uppercase;letter-spacing:.14em}.icon-row{display:flex;gap:24px;align-items:center;margin-top:36px}.mask{display:block;width:24px;height:24px;background:#a54723;mask:url("canvas-assets/icons/arrow-up-right.svg") center/contain no-repeat}img{width:24px;height:24px}
</style></head><body><main><p class="eyebrow">Portable typography and icons</p><h1>Made to travel with your work.</h1><p>Editorial headlines, clear interfaces, and a coherent set of useful icons. The original fonts and source assets remain inside the download.</p><div class="icon-row"><img id="search-icon" src="canvas-assets/icons/search.svg" alt="Search"><span id="tinted-icon" class="mask" aria-label="Open"></span></div></main></body></html>`;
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
    const errors: string[] = []; page.on("pageerror", (error: Error) => errors.push(error.message));
    for (const exported of [true, false]) {
      for (const width of [1280, 390]) {
        await page.setViewportSize({ width, height: 800 });
        await page.goto(`http://127.0.0.1:${address.port}/${exported ? "export.html" : "source/index.html"}`);
        if (exported) await page.locator('#canvas-html-app[data-canvas-html-ready="true"]').waitFor();
        const surface = exported ? await (await page.locator("#canvas-html-app").elementHandle())!.contentFrame() : page;
        assert.ok(surface);
        const result: { loadedFonts: string[]; imageWidth: number; mask: string; overflow: boolean } = await surface.evaluate(`(async()=>{
          await document.fonts.ready; const image=document.querySelector('#search-icon'); await image.decode();
          return {loadedFonts:Array.from(document.fonts).filter(font=>font.status==='loaded').map(font=>font.family),imageWidth:image.naturalWidth,mask:getComputedStyle(document.querySelector('#tinted-icon')).maskImage,overflow:document.documentElement.scrollWidth>innerWidth};
        })()`);
        assert.deepEqual(result.loadedFonts.map(family => family.replaceAll('"', "")).sort(), ["Inter Variable", "Newsreader Variable"]);
        assert.ok(result.imageWidth > 0);
        assert.equal(result.overflow, false);
        assert.match(result.mask, exported ? /data:image\/svg\+xml/u : /canvas-assets\/icons\/arrow-up-right\.svg/u);
        const evidenceDirectory = process.env["HTML_DESIGN_ASSET_EVIDENCE_DIR"];
        if (evidenceDirectory) { await mkdir(evidenceDirectory, { recursive: true }); await page.screenshot({ path: join(evidenceDirectory, `${engine.name()}-${exported ? "html" : "source"}-${width}.png`), fullPage: true }); }
      }
    }
    assert.deepEqual(errors, []);
    assert.deepEqual(unexpectedRequests, []);
  } finally {
    await browser.close();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});
