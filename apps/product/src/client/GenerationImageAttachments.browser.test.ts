import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it, onTestFinished } from "vitest";
import { BROWSER_TEST_MOUNT_TIMEOUT_MS, createIsolatedBrowserViteCache, startWarmBrowserViteServer } from "../test/browser-vite-harness";

const { chromium } = createRequire(new URL("../../../browser-runner/package.json", import.meta.url))("playwright");
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");

function createIsolatedViteCache(root: string): string {
  const cacheRoot = resolve(root, "node_modules/.cache/image-attachments-tests");
  const { cacheDir, cleanup } = createIsolatedBrowserViteCache(cacheRoot);
  onTestFinished(cleanup);
  return cacheDir;
}

it("releases parent busy on unmount and prevents old uploads from changing a new instance or Project", async () => {
  const root = fileURLToPath(new URL("../..", import.meta.url));
  const cacheDir = createIsolatedViteCache(root);
  const code = `import React,{useState,useCallback} from 'react';import{createRoot}from'react-dom/client';import{GenerationImageAttachments}from'/src/client/GenerationImageAttachments.tsx';
    import{WorkflowApiError}from'/src/client/workflow-api.ts';
    window.uploads=[];window.busyEvents=[];window.commits=[];
    function Test(){const[paused,pause]=useState(false),[disabled,disable]=useState(false),[shown,show]=useState(true),[scope,setScope]=useState('A'),[images,setImages]=useState([]),[busy,setBusy]=useState(false);
      const upload=useCallback(file=>new Promise((resolve,reject)=>window.uploads.push({scope,name:file.name,finish:()=>resolve({revisionId:scope+':'+file.name}),fail:()=>reject(new WorkflowApiError('image_upload_unconfirmed','Connection lost',0))})),[scope]);
      const onBusy=useCallback(value=>{window.busyEvents.push(value);setBusy(value)},[]);
      const onChange=useCallback(value=>{window.commits.push({scope,ids:value.map(image=>image.revisionId)});setImages(value)},[scope]);
      return React.createElement(React.Fragment,null,React.createElement('output',{id:'busy'},String(busy)),React.createElement('output',{id:'images'},images.map(image=>image.revisionId).join(',')),
        React.createElement('button',{id:'toggle',onClick:()=>show(value=>!value)},'Toggle attachments'),React.createElement('button',{id:'scope',onClick:()=>{setScope(value=>value==='A'?'B':'A');setImages([])}},'Change Project'),
        React.createElement('button',{id:'pause',onClick:()=>pause(value=>!value)},'Pause workspace'),
        React.createElement('button',{id:'readonly',onClick:()=>disable(value=>!value)},'Toggle editing'),
        React.createElement('button',{id:'generate',disabled:busy},'Generate'),
        shown?React.createElement(React.Activity,{mode:paused?'hidden':'visible'},React.createElement(GenerationImageAttachments,{images,onChange,onBusyChange:onBusy,upload,disabled})):null);}
    createRoot(document.getElementById('root')).render(React.createElement(Test));`;
  const vite = await startWarmBrowserViteServer({ root: resolve(root), cacheDir, configFile: false, appType: "custom", logLevel: "error", esbuild: { jsx: "automatic" },
    plugins: [{ name: "attachment-lifecycle-test", resolveId(id) { if (id === "virtual:attachment-test") return "\0attachment-test"; }, load(id) { if (id === "\0attachment-test") return code; },
      configureServer(server) { server.middlewares.use(async (request, response, next) => {
        if (request.url !== "/test") return next();
        response.setHeader("content-type", "text/html");
        response.end(await server.transformIndexHtml("/test", '<!doctype html><html><head><title>Attachment lifecycle</title></head><body><div id="root"></div><script type="module" src="/@id/virtual:attachment-test"></script></body></html>'));
      }); } }], server: { host: "127.0.0.1", port: 0, hmr: false, watch: null } }, ["virtual:attachment-test"]);
  const address = vite.httpServer!.address(); if (!address || typeof address === "string") throw new Error("Test server has no port");
  const executablePath = process.env["BROWSER_EXECUTABLE_PATH"] || undefined;
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) }).catch(async (error: unknown) => { await vite.close(); throw error; });
  try {
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${address.port}/test`, { waitUntil: "domcontentloaded", timeout: BROWSER_TEST_MOUNT_TIMEOUT_MS });
    await page.locator('input[type="file"]').waitFor({ state: "attached", timeout: BROWSER_TEST_MOUNT_TIMEOUT_MS });
    await page.locator('input[type="file"]').setInputFiles({ name: "first.png", mimeType: "image/png", buffer: png });
    await page.waitForFunction("window.uploads.length === 1");
    expect(await page.locator("#busy").textContent()).toBe("true");
    await page.locator("#toggle").click();
    expect(await page.locator("#busy").textContent()).toBe("false");
    expect(await page.locator("#generate").isEnabled()).toBe(true);
    await page.locator("#toggle").click();
    await page.locator('input[type="file"]').setInputFiles({ name: "second.png", mimeType: "image/png", buffer: png });
    await page.waitForFunction("window.uploads.length === 2");
    await page.evaluate("window.uploads[0].finish()");
    await page.evaluate("new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))");
    expect(await page.locator("#busy").textContent()).toBe("true");
    expect(await page.locator("#generate").isEnabled()).toBe(false);
    expect(await page.evaluate("window.commits")).toEqual([]);
    await page.locator("#scope").click();
    expect(await page.locator("#busy").textContent()).toBe("false");
    await page.locator('input[type="file"]').setInputFiles({ name: "third.png", mimeType: "image/png", buffer: png });
    await page.waitForFunction("window.uploads.length === 3");
    await page.evaluate("window.uploads[1].finish()");
    await page.evaluate("new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))");
    expect(await page.locator("#busy").textContent()).toBe("true");
    expect(await page.evaluate("window.commits")).toEqual([]);
    await page.evaluate("window.uploads[2].finish()");
    await page.waitForFunction("document.querySelector('#busy').textContent === 'false'");
    expect(await page.locator("#images").textContent()).toBe("B:third.png");
    expect(await page.evaluate("window.commits")).toEqual([{ scope: "B", ids: ["B:third.png"] }]);
    await page.locator("#scope").click();
    await page.evaluate("window.originalBitmap = window.createImageBitmap.bind(window); window.createImageBitmap = async (...args) => { const image = await window.originalBitmap(...args); return new Promise(resolve => { window.finishDecode = () => resolve(image); }); }");
    await page.locator('input[type="file"]').setInputFiles({ name: "stale-decode.png", mimeType: "image/png", buffer: png });
    await page.waitForFunction("typeof window.finishDecode === 'function'");
    await page.locator("#scope").click();
    expect(await page.locator("#busy").textContent()).toBe("false");
    await page.evaluate("window.finishDecode()");
    await page.evaluate("new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))");
    expect(await page.evaluate("window.uploads.length")).toBe(3);
    expect(await page.locator("#images").textContent()).toBe("");
    expect(await page.evaluate("window.commits")).toEqual([{ scope: "B", ids: ["B:third.png"] }]);
    expect(await page.evaluate("window.busyEvents")).toEqual([true, false, true, false, true, false, true, false]);
    await page.evaluate("window.createImageBitmap = window.originalBitmap");
    await page.locator('input[type="file"]').setInputFiles({ name: "unconfirmed.png", mimeType: "image/png", buffer: png });
    await page.waitForFunction("window.uploads.length === 4");
    await page.evaluate("window.uploads[3].fail()");
    await page.getByRole("alert").waitFor();
    expect(await page.getByRole("alert").textContent()).toBe("Image upload is still unconfirmed after one retry. Check your connection and attach the image again. (Connection lost)");
    expect(await page.locator("#busy").textContent()).toBe("false");
    expect(await page.locator("#images").textContent()).toBe("");
    expect(await page.getByRole("button", { name: "Attach image", exact: true }).isEnabled()).toBe(true);

    // React Activity disconnects effects while identity and Project membership
    // are checked. A response may arrive on either side of that check.
    const togglePause = () => page.locator("#pause").click();
    const settle = () => page.evaluate("new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))");
    const upload = (name: string) => ({ name, mimeType: "image/png", buffer: png });
    const input = page.locator('input[type="file"]');
    await input.setInputFiles([upload("one.png"), upload("two.png")]);
    await page.waitForFunction("window.uploads.length === 5");
    await togglePause();
    await page.evaluate("window.uploads[4].finish()");
    await settle();
    expect(await page.evaluate("window.uploads.length")).toBe(5);
    expect(await page.locator("#images").textContent()).toBe("");
    await togglePause();
    await expect.poll(() => page.locator("#images").textContent()).toBe("B:one.png");
    await page.waitForFunction("window.uploads.length === 6");
    await togglePause(); await togglePause();
    expect(await page.locator("#generate").isEnabled()).toBe(false);
    expect(await input.isDisabled()).toBe(true);
    await page.evaluate("window.uploads[5].finish()");
    await expect.poll(() => page.locator("#images").textContent()).toBe("B:one.png,B:two.png");
    expect(await page.locator("#generate").isEnabled()).toBe(true);
    expect(await input.isEnabled()).toBe(true);
    expect(await page.evaluate("window.uploads.slice(4).map(file=>file.name)")).toEqual(["one.png", "two.png"]);

    await input.setInputFiles(upload("interrupted.png"));
    await page.waitForFunction("window.uploads.length === 7");
    await togglePause();
    await page.evaluate("window.uploads[6].fail()");
    await settle(); await togglePause();
    await expect.poll(() => page.getByRole("alert").textContent()).toContain("Connection lost");
    expect(await page.locator("#images").textContent()).toBe("B:one.png,B:two.png");
    expect(await input.isEnabled()).toBe(true);

    await input.setInputFiles(upload("old-project.png"));
    await page.waitForFunction("window.uploads.length === 8");
    await togglePause();
    await page.evaluate("window.uploads[7].finish()");
    await settle(); await page.locator("#scope").click(); await togglePause();
    await settle();
    expect(await page.locator("#images").textContent()).toBe("");
    expect(await page.locator("#generate").isEnabled()).toBe(true);
    expect(await input.isEnabled()).toBe(true);
    expect(await page.evaluate("window.commits.length")).toBe(3);

    // A paused decoder must not start another upload if edit access changed.
    await page.evaluate("window.finishDecode=undefined;window.createImageBitmap=async(...args)=>{const image=await window.originalBitmap(...args);return new Promise(resolve=>{window.finishDecode=()=>resolve(image)})}");
    await input.setInputFiles(upload("read-only.png"));
    await page.waitForFunction("typeof window.finishDecode === 'function'");
    await togglePause(); await page.locator("#readonly").click();
    await page.evaluate("window.finishDecode()");
    await settle(); await togglePause();
    await expect.poll(() => page.getByRole("alert").textContent()).toContain("when editing is available");
    expect(await page.evaluate("window.uploads.length")).toBe(8);
    await page.locator("#readonly").click();
    expect(await input.isEnabled()).toBe(true);
  } finally { await browser.close(); await vite.close(); }
}, 60_000);

it("preserves WebP alpha transparency, exposes compact role picker, and re-prepares from the original File on role switches", async () => {
  const root = fileURLToPath(new URL("../..", import.meta.url));
  const cacheDir = createIsolatedViteCache(root);
  const code = `import React,{useState,useCallback} from 'react';import{createRoot}from'react-dom/client';
    import{GenerationImageAttachments}from'/src/client/GenerationImageAttachments.tsx';
    import{prepareGenerationImage}from'/src/client/generation-image-attachments.ts';
    window.prepareGenerationImage=prepareGenerationImage;
    window.uploads=[];window.currentImages=[];
    function Test(){const[images,setImages]=useState([]);
      const upload=useCallback(async file=>{window.uploads.push({name:file.name,type:file.type,size:file.size});return{revisionId:'rev-'+window.uploads.length}},[]);
      const onChange=useCallback(next=>{window.currentImages=next;setImages(next)},[]);
      return React.createElement(GenerationImageAttachments,{compact:true,images,onChange,upload});}
    createRoot(document.getElementById('root')).render(React.createElement(Test));`;
  const vite = await startWarmBrowserViteServer({ root: resolve(root), cacheDir, configFile: false, appType: "custom", logLevel: "error", esbuild: { jsx: "automatic" },
    plugins: [{ name: "attachment-alpha-role-test", resolveId(id) { if (id === "virtual:alpha-role-test") return "\0alpha-role-test"; }, load(id) { if (id === "\0alpha-role-test") return code; },
      configureServer(server) { server.middlewares.use(async (request, response, next) => {
        if (request.url !== "/test") return next();
        response.setHeader("content-type", "text/html");
        response.end(await server.transformIndexHtml("/test", '<!doctype html><html><head><title>Attachment alpha & role</title></head><body><div id="root"></div><script type="module" src="/@id/virtual:alpha-role-test"></script></body></html>'));
      }); } }], server: { host: "127.0.0.1", port: 0, hmr: false, watch: null } }, ["virtual:alpha-role-test"]);
  const address = vite.httpServer!.address(); if (!address || typeof address === "string") throw new Error("Test server has no port");
  const executablePath = process.env["BROWSER_EXECUTABLE_PATH"] || undefined;
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) }).catch(async (error: unknown) => { await vite.close(); throw error; });
  try {
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${address.port}/test`, { waitUntil: "domcontentloaded", timeout: BROWSER_TEST_MOUNT_TIMEOUT_MS });

    // 1. Compact mode exposes pre-upload role picker
    const rolePicker = page.getByRole("combobox", { name: "Purpose of attached images", exact: true });
    await rolePicker.waitFor({ timeout: BROWSER_TEST_MOUNT_TIMEOUT_MS });
    expect(await rolePicker.isVisible()).toBe(true);
    expect(await rolePicker.inputValue()).toBe("reference");

    // 2. Transparent WebP > 250 KB preserves alpha channel and stays image/webp (never #fff + image/jpeg!)
    const alphaResult = await page.evaluate(async () => {
      const canvas = document.createElement("canvas");
      canvas.width = 1800;
      canvas.height = 1200;
      const ctx = canvas.getContext("2d")!;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      // Draw colorful gradient only in bottom half; top-left remains alpha = 0!
      for (let y = 600; y < 1200; y += 4) {
        ctx.fillStyle = `rgba(${(y * 17) % 255}, ${(y * 53) % 255}, 180, 0.9)`;
        ctx.fillRect(0, y, 1800, 4);
      }
      const webpBlob = await new Promise<Blob>((resolve, reject) => canvas.toBlob(b => b ? resolve(b) : reject(new Error("no webp")), "image/webp", 1));
      const file = new File([webpBlob], "transparent-hero.webp", { type: "image/webp" });
      const prepared = await (window as unknown as { prepareGenerationImage: typeof import("./generation-image-attachments").prepareGenerationImage }).prepareGenerationImage(file, "reference");
      const decoded = await createImageBitmap(new Blob([Uint8Array.from(atob(prepared.base64), c => c.charCodeAt(0))], { type: prepared.mediaType }));
      const checkCanvas = document.createElement("canvas");
      checkCanvas.width = 10;
      checkCanvas.height = 10;
      const checkCtx = checkCanvas.getContext("2d")!;
      checkCtx.drawImage(decoded, 0, 0);
      const pixel = checkCtx.getImageData(2, 2, 1, 1).data;
      decoded.close();
      return { mediaType: prepared.mediaType, topLeftAlpha: pixel[3], width: prepared.width };
    });
    expect(alphaResult.mediaType).toBe("image/webp");
    expect(alphaResult.topLeftAlpha).toBe(0);
    expect(alphaResult.width).toBe(1600);

    // 3. Switching role reference -> asset -> reference reuses lossless original File / cached variant
    const largePngBytes = await page.evaluate(async () => {
      const canvas = document.createElement("canvas");
      canvas.width = 800;
      canvas.height = 800;
      const ctx = canvas.getContext("2d")!;
      const imgData = ctx.createImageData(800, 800);
      // Deterministic pseudo-random noisy pixels so PNG exceeds 250 KB (< 2 MiB)
      let seed = 1234567;
      for (let i = 0; i < imgData.data.length; i += 4) {
        seed = (seed * 1664525 + 1013904223) >>> 0;
        imgData.data[i] = seed & 0xff;
        imgData.data[i + 1] = (seed >>> 8) & 0xff;
        imgData.data[i + 2] = (seed >>> 16) & 0xff;
        imgData.data[i + 3] = 255;
      }
      ctx.putImageData(imgData, 0, 0);
      const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob(b => b ? resolve(b) : reject(new Error("no png")), "image/png"));
      return Array.from(new Uint8Array(await blob.arrayBuffer()));
    });
    await page.locator('input[type="file"]').setInputFiles({
      name: "lossless.png",
      mimeType: "image/png",
      buffer: Buffer.from(largePngBytes),
    });
    await page.waitForFunction("window.currentImages.length === 1");
    const initialAttachment = await page.evaluate("({ mediaType: window.currentImages[0].mediaType, revisionId: window.currentImages[0].revisionId, len: window.currentImages[0].base64.length })") as { mediaType: string; revisionId: string; len: number };
    expect(initialAttachment.mediaType).toBe("image/png");
    expect(initialAttachment.revisionId).toBe("rev-1");

    const itemRoleSelect = page.getByRole("combobox", { name: "Image purpose: lossless.png", exact: true });
    await itemRoleSelect.selectOption("asset");
    await page.waitForFunction("window.currentImages[0]?.role === 'asset'");
    const assetAttachment = await page.evaluate("({ mediaType: window.currentImages[0].mediaType, revisionId: window.currentImages[0].revisionId })") as { mediaType: string; revisionId: string };
    expect(assetAttachment.mediaType).toBe("image/webp");
    expect(assetAttachment.revisionId).toBe("rev-2");

    // Switching back to reference restores the exact lossless PNG revision without uploading a degraded copy!
    await itemRoleSelect.selectOption("reference");
    await page.waitForFunction("window.currentImages[0]?.role === 'reference'");
    const restoredAttachment = await page.evaluate("({ mediaType: window.currentImages[0].mediaType, revisionId: window.currentImages[0].revisionId, len: window.currentImages[0].base64.length, uploads: window.uploads.length })") as { mediaType: string; revisionId: string; len: number; uploads: number };
    expect(restoredAttachment.mediaType).toBe("image/png");
    expect(restoredAttachment.revisionId).toBe("rev-1");
    expect(restoredAttachment.len).toBe(initialAttachment.len);
    expect(restoredAttachment.uploads).toBe(2);
  } finally { await browser.close(); await vite.close(); }
}, 60_000);
