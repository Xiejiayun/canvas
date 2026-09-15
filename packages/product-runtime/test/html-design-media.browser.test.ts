import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { join } from "node:path";
import test from "node:test";
import type { HtmlPrototypeDocument } from "@societas/prototype-artifacts";
import { materializeHtmlDesignAssets } from "../src/html-design-assets.js";
import { HTML_DESIGN_MEDIA_ASSETS } from "../src/html-design-media-data.js";
import { buildUiDeliverable } from "../src/ui-deliverable.js";

const { chromium, firefox } = createRequire(new URL("../../../apps/browser-runner/package.json", import.meta.url))("playwright");

test("commercial media renders through offline HTML and original-source exports with literal state changes", { timeout: 90_000 }, async () => {
  const avatarPaths = ["notionists-01", "open-peeps-01", "initials-01", "identicon-01"].map(name => "canvas-assets/avatars/" + name + ".svg");
  const illustration = "canvas-assets/illustrations/open-peeps/sitting-relaxed.svg";
  const source = '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>People and possibilities</title><style>' +
    'body{margin:0;background:#f7f5ef;color:#263a2e;font:15px system-ui,sans-serif}main{max-width:940px;margin:auto;padding:40px 24px}header{display:grid;grid-template-columns:1fr 230px;align-items:center;gap:24px;background:#e8eee1;padding:28px;border-radius:20px}h1{font-size:clamp(30px,5vw,50px);line-height:1.15;margin:16px 0}p{line-height:1.7;color:#5e7053}.eyebrow{font-size:11px;letter-spacing:.14em}header img{width:100%;height:230px;object-fit:contain}.styles{display:grid;grid-template-columns:repeat(4,1fr);gap:18px;margin-top:28px}.sample{border:1px solid #d9e1ce;border-radius:16px;background:#fff;padding:18px;min-width:0}.sample img{display:block;width:100%;height:128px;object-fit:contain}.sample p{font-size:12px;text-align:center}button{margin-top:22px;min-height:44px;background:#28664f;color:white;border:0;border-radius:9px;padding:10px 18px;font:inherit;cursor:pointer}.library{display:grid;grid-template-columns:repeat(8,1fr);gap:8px;margin-top:35px}.library img{width:100%;height:85px;object-fit:contain}footer{font-size:12px;color:#65745b;margin-top:22px}@media(max-width:600px){main{padding:24px 18px}header{grid-template-columns:1fr;padding:24px}header img{height:185px}.styles{grid-template-columns:repeat(2,1fr);gap:12px}.sample{padding:12px}.sample img{height:112px}.library{grid-template-columns:repeat(4,1fr)}}' +
    '</style></head><body><main><header><div><span class="eyebrow">A LITTLE MORE HUMAN</span><h1>People and possibilities.</h1><p>Four avatar styles and original character illustrations, ready to travel with your App.</p></div><img id="welcome-person" src="' + illustration + '" alt="A relaxed welcome illustration"></header><section class="styles" aria-label="Avatar styles">' +
    avatarPaths.map((path, index) => '<article class="sample"><img id="avatar-' + index + '" src="' + path + '" alt="' + ["Notionists", "Open Peeps", "Initials", "Identicon"][index] + ' sample"><p>' + ["Notionists", "Open Peeps", "Initials", "Identicon"][index] + '</p></article>').join("") +
    '</section><button id="next" type="button">Meet another maker</button><section class="library" aria-label="All curated media">' +
    Object.entries(HTML_DESIGN_MEDIA_ASSETS).map(([path, asset]) => '<img src="' + path + '" alt="' + asset.title + '">').join("") +
    '</section><footer>Curated DiceBear CC0 artwork and original Open Peeps SVGs.</footer></main><script src="app.js"></script></body></html>';
  const files = materializeHtmlDesignAssets([{ path: "index.html", content: source }, { path: "app.js", content: 'document.querySelector("#next").onclick=()=>{document.querySelector("#avatar-0").src="canvas-assets/avatars/notionists-02.svg";document.querySelector("#next").textContent="Another maker is here";};' }]);
  const document: HtmlPrototypeDocument = { schemaVersion: 1, kind: "html", prototypeId: "media-browser", name: "People and possibilities", preset: "web", defaultViewport: { width: 1280, height: 900 }, entrypoint: "index.html", files, createdAt: "2026-09-15", updatedAt: "2026-09-15" };
  const deliverable = buildUiDeliverable({ artifactId: document.prototypeId, projectId: "media-browser", revisionId: "media-browser-rev", revisionNumber: 1, status: "draft", document, contentHash: createHash("sha256").update(JSON.stringify(document)).digest("hex"), createdAt: document.createdAt, createdBy: "asset-test" });
  const unexpectedRequests: string[] = [];
  const server = createServer((request, response) => {
    const path = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
    if (path === "/export.html") { response.writeHead(200, { "content-type": "text/html" }).end(deliverable.html.bytes); return; }
    const file = files.find(file => "/source/" + file.path === path);
    if (file) { response.writeHead(200, { "content-type": file.path.endsWith(".svg") ? "image/svg+xml" : file.path.endsWith(".js") ? "text/javascript" : "text/html" }).end(file.content); return; }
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
    const page = await browser.newPage(), pixels = await browser.newPage();
    const errors: string[] = []; page.on("pageerror", (error: Error) => errors.push(error.message));
    page.on("request", (request: { url(): string }) => {
      if (/^https?:/u.test(request.url()) && !request.url().startsWith("http://127.0.0.1:" + address.port + "/")) unexpectedRequests.push(request.url());
    });
    for (const exported of [true, false]) for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto("http://127.0.0.1:" + address.port + (exported ? "/export.html" : "/source/index.html"));
      if (exported) await page.locator('#canvas-html-app[data-canvas-html-ready="true"]').waitFor();
      const surface = exported ? await (await page.locator("#canvas-html-app").elementHandle())!.contentFrame() : page;
      assert.ok(surface);
      const metrics = await surface.evaluate(async () => {
        await Promise.all(Array.from(globalThis.document.images).map(image => image.decode()));
        return { images: Array.from(globalThis.document.images).map(image => ({ width: image.naturalWidth, height: image.naturalHeight, source: image.getAttribute("src") })), overflow: globalThis.document.documentElement.scrollWidth > innerWidth };
      });
      assert.equal(metrics.images.length, Object.keys(HTML_DESIGN_MEDIA_ASSETS).length + 5);
      assert.equal(metrics.overflow, false);
      assert.ok(metrics.images.every((image: { width: number; height: number }) => image.width > 0 && image.height > 0));
      if (exported) assert.ok(metrics.images.every((image: { source: string }) => image.source.startsWith("data:image/svg+xml")));
      for (const id of ["welcome-person", "avatar-0"]) {
        const screenshot = await surface.locator("#" + id).screenshot();
        const dark = await pixels.evaluate(async (data: string) => {
          const image = new Image(); image.src = data; await image.decode();
          const canvas = globalThis.document.createElement("canvas"); canvas.width = image.width; canvas.height = image.height;
          const context = canvas.getContext("2d")!; context.drawImage(image, 0, 0);
          const rgba = context.getImageData(0, 0, canvas.width, canvas.height).data;
          let count = 0;
          for (let i = 0; i < rgba.length; i += 4) if (rgba[i]! < 80 && rgba[i + 1]! < 80 && rgba[i + 2]! < 80 && rgba[i + 3]! > 100) count++;
          return count;
        }, "data:image/png;base64," + screenshot.toString("base64"));
        assert.ok(dark > 50, id + " must contain visible original drawing pixels");
      }
      const before = await surface.locator("#avatar-0").screenshot();
      await surface.getByRole("button", { name: "Meet another maker" }).click();
      await surface.locator("#avatar-0").evaluate((image: HTMLImageElement) => image.decode());
      const after = await surface.locator("#avatar-0").screenshot();
      assert.notDeepEqual(after, before, "literal alternate avatar must actually render");
      assert.equal(await surface.getByRole("button", { name: "Another maker is here" }).count(), 1);
      const evidenceDirectory = process.env["HTML_DESIGN_MEDIA_EVIDENCE_DIR"];
      if (evidenceDirectory) { await mkdir(evidenceDirectory, { recursive: true }); await page.screenshot({ path: join(evidenceDirectory, engine.name() + "-" + (exported ? "html" : "source") + "-" + width + ".png"), fullPage: true }); }
    }
    assert.deepEqual(errors, []);
    assert.deepEqual(unexpectedRequests, []);
  } finally {
    await browser.close();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
