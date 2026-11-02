import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { expect, it } from "vitest";

const { chromium } = createRequire(new URL("../../../browser-runner/package.json", import.meta.url))("playwright");
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");

it("releases parent busy on unmount and prevents old uploads from changing a new instance or Project", async () => {
  const root = fileURLToPath(new URL("../..", import.meta.url));
  const code = `import React,{useState,useCallback} from 'react';import{createRoot}from'react-dom/client';import{GenerationImageAttachments}from'/src/client/GenerationImageAttachments.tsx';
    import{WorkflowApiError}from'/src/client/workflow-api.ts';
    window.uploads=[];window.busyEvents=[];window.commits=[];
    function Test(){const[shown,show]=useState(true),[scope,setScope]=useState('A'),[images,setImages]=useState([]),[busy,setBusy]=useState(false);
      const upload=useCallback(file=>new Promise((resolve,reject)=>window.uploads.push({scope,name:file.name,finish:()=>resolve({revisionId:scope+':'+file.name}),fail:()=>reject(new WorkflowApiError('image_upload_unconfirmed','Connection lost',0))})),[scope]);
      const onBusy=useCallback(value=>{window.busyEvents.push(value);setBusy(value)},[]);
      const onChange=useCallback(value=>{window.commits.push({scope,ids:value.map(image=>image.revisionId)});setImages(value)},[scope]);
      return React.createElement(React.Fragment,null,React.createElement('output',{id:'busy'},String(busy)),React.createElement('output',{id:'images'},images.map(image=>image.revisionId).join(',')),
        React.createElement('button',{id:'toggle',onClick:()=>show(value=>!value)},'Toggle attachments'),React.createElement('button',{id:'scope',onClick:()=>{setScope(value=>value==='A'?'B':'A');setImages([])}},'Change Project'),
        React.createElement('button',{id:'generate',disabled:busy},'Generate'),shown?React.createElement(GenerationImageAttachments,{images,onChange,onBusyChange:onBusy,upload}):null);}
    createRoot(document.getElementById('root')).render(React.createElement(Test));`;
  const vite = await createServer({ root: resolve(root), configFile: false, appType: "custom", logLevel: "error", esbuild: { jsx: "automatic" },
    plugins: [{ name: "attachment-lifecycle-test", resolveId(id) { if (id === "virtual:attachment-test") return "\0attachment-test"; }, load(id) { if (id === "\0attachment-test") return code; },
      configureServer(server) { server.middlewares.use(async (request, response, next) => {
        if (request.url !== "/test") return next();
        response.setHeader("content-type", "text/html");
        response.end(await server.transformIndexHtml("/test", '<!doctype html><html><head><title>Attachment lifecycle</title></head><body><div id="root"></div><script type="module" src="/@id/virtual:attachment-test"></script></body></html>'));
      }); } }], server: { host: "127.0.0.1", port: 0 } });
  await vite.listen();
  const address = vite.httpServer!.address(); if (!address || typeof address === "string") throw new Error("Test server has no port");
  const executablePath = process.env["BROWSER_EXECUTABLE_PATH"] || undefined;
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) }).catch(async (error: unknown) => { await vite.close(); throw error; });
  try {
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${address.port}/test`);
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
  } finally { await browser.close(); await vite.close(); }
}, 60_000);
