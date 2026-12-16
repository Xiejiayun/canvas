import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it, onTestFinished } from "vitest";
import { BROWSER_TEST_MOUNT_TIMEOUT_MS, createIsolatedBrowserViteCache, startWarmBrowserViteServer } from "../test/browser-vite-harness";

const { chromium } = createRequire(new URL("../../../browser-runner/package.json", import.meta.url))("playwright");
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");

async function fixture() {
  const root = fileURLToPath(new URL("../..", import.meta.url));
  const cacheRoot = resolve(root, "node_modules/.cache/image-batch-tests");
  const { cacheDir, cleanup } = createIsolatedBrowserViteCache(cacheRoot);
  onTestFinished(cleanup);
  const code = `import React,{useState,useCallback}from'react';import{createRoot}from'react-dom/client';import{GenerationImageAttachments}from'/src/client/GenerationImageAttachments.tsx';
    window.uploaded=[];window.rejectBatch=true;
    function Test(){const[images,setImages]=useState([]),[busy,setBusy]=useState(false);
      const upload=useCallback(async file=>{window.uploaded.push({name:file.name,bytes:file.size});if(file.name==='failed.png'&&window.rejectBatch){window.rejectBatch=false;throw new Error('Controlled upload rejection')}return{revisionId:'saved:'+file.name}},[]);
      return React.createElement(React.Fragment,null,React.createElement('button',{id:'generate',disabled:busy},'Generate'),React.createElement(GenerationImageAttachments,{images,onChange:setImages,onBusyChange:setBusy,upload,locale:'zh'}));}
    createRoot(document.getElementById('root')).render(React.createElement(Test));`;
  const vite = await startWarmBrowserViteServer({ root, cacheDir, configFile: false, appType: "custom", logLevel: "error", esbuild: { jsx: "automatic" },
    plugins: [{ name: "image-batch-test", resolveId(id) { if (id === "virtual:image-batch") return "\0image-batch"; }, load(id) { if (id === "\0image-batch") return code; },
      configureServer(server) { server.middlewares.use(async (request, response, next) => {
        if (request.url !== "/test") return next();
        response.setHeader("content-type", "text/html");
        response.end(await server.transformIndexHtml("/test", '<!doctype html><html lang="zh"><head><title>Image batch test</title></head><body><div id="root"></div><script type="module" src="/@id/virtual:image-batch"></script></body></html>'));
      }); } }], server: { host: "127.0.0.1", port: 0 } }, ["virtual:image-batch"]);
  const address = vite.httpServer!.address();
  if (!address || typeof address === "string") { await vite.close(); throw new Error("Test server has no port"); }
  const executablePath = process.env["BROWSER_EXECUTABLE_PATH"] || undefined;
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) }).catch(async (error: unknown) => { await vite.close(); throw error; });
  const page = await browser.newPage();
  const errors: string[] = [];
  page.on("pageerror", (error: Error) => errors.push(error.message));
  page.on("response", (response: { status(): number; url(): string }) => { if (response.status() >= 400) errors.push(`HTTP ${response.status()}: ${response.url()}`); });
  return { page, errors, url: `http://127.0.0.1:${address.port}/test`, close: async () => { await browser.close(); await vite.close(); } };
}

it("keeps successful images when a later file in the same selection fails, then accepts only the missing files", async () => {
  const f = await fixture();
  try {
    const page = f.page;
    await page.goto(f.url, { waitUntil: "domcontentloaded", timeout: BROWSER_TEST_MOUNT_TIMEOUT_MS });
    await page.locator('input[type="file"]').waitFor({ state: "attached", timeout: BROWSER_TEST_MOUNT_TIMEOUT_MS });
    await page.locator('input[type="file"]').setInputFiles(["first.png", "failed.png", "third.png"].map(name => ({ name, mimeType: "image/png", buffer: png })));
    await page.getByRole("alert").waitFor();
    expect(await page.locator(".generation-image-list img").getAttribute("alt")).toBe("first.png");
    expect(await page.getByRole("alert").textContent()).toContain("failed.png");
    expect(await page.getByRole("alert").textContent()).toContain("已添加的图片已保留");
    expect(await page.evaluate("window.uploaded.map(file=>file.name)")).toEqual(["first.png", "failed.png"]);
    expect(await page.locator("#generate").isEnabled()).toBe(true);
    await page.locator('input[type="file"]').setInputFiles(["failed.png", "third.png"].map(name => ({ name, mimeType: "image/png", buffer: png })));
    await page.waitForFunction("document.querySelectorAll('.generation-image-list img').length === 3");
    expect(await page.locator(".generation-image-list img").evaluateAll((images: Element[]) => images.map(image => image.getAttribute("alt")))).toEqual(["first.png", "failed.png", "third.png"]);
    expect(await page.evaluate("window.uploaded.map(file=>file.name)")).toEqual(["first.png", "failed.png", "failed.png", "third.png"]);
    expect(await page.getByRole("alert").count()).toBe(0);
    expect(f.errors).toEqual([]);
  } catch (error) { throw new Error(`Image batch regression failed; browser diagnostics: ${JSON.stringify(f.errors)}`, { cause: error }); }
  finally { await f.close(); }
}, 90_000);

it("checks the total normalized image budget before uploading and retains the preceding accepted images", async () => {
  const f = await fixture();
  try {
    const page = f.page;
    await page.goto(f.url, { waitUntil: "domcontentloaded", timeout: BROWSER_TEST_MOUNT_TIMEOUT_MS });
    await page.locator('input[type="file"]').waitFor({ state: "attached", timeout: BROWSER_TEST_MOUNT_TIMEOUT_MS });
    // Pad a decodable tiny PNG so its preserved reference bytes exercise the
    // exact 2MiB/6MiB boundaries without a large image-generation fixture.
    const reference = Buffer.alloc(2 * 1024 * 1024); png.copy(reference);
    await page.locator('input[type="file"]').setInputFiles(["one.png", "two.png", "three.png", "four.png"].map(name => ({ name, mimeType: "image/png", buffer: reference })));
    await page.getByRole("alert").waitFor();
    expect(await page.evaluate("window.uploaded.map(file=>file.name)")).toEqual(["one.png", "two.png", "three.png"]);
    expect(await page.locator(".generation-image-list img").count()).toBe(3);
    expect(await page.getByRole("alert").textContent()).toContain("four.png");
    expect(await page.getByRole("alert").textContent()).toContain("6 MiB");
    expect(await page.getByRole("alert").textContent()).toContain("请移除一些已添加的图片，或缩小这张图片后再添加");
    expect(await page.locator("#generate").isEnabled()).toBe(true);
    expect(f.errors).toEqual([]);
  } catch (error) { throw new Error(`Image budget regression failed; browser diagnostics: ${JSON.stringify(f.errors)}`, { cause: error }); }
  finally { await f.close(); }
}, 90_000);
