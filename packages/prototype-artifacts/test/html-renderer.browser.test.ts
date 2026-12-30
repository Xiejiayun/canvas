import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import { chromium } from "playwright";
import { generateDemoHtmlPrototype, getHtmlContentTargets, renderHtmlContentEditorHtml, renderHtmlPrototypeHtml, type HtmlPrototypeDocument } from "../src/index.js";

function executablePath(): string | undefined {
  return process.env["BROWSER_EXECUTABLE_PATH"] || undefined;
}

test("literal replacement tokens and currency source survive bootstrap injection and navigation", { timeout: 60_000 }, async () => {
  const tokens = ["$'", "$`", "$&", "$1", "$$"];
  const html = '<!doctype html><html lang="en"><head data-kind="price"><title>Book prices</title></head><body><h1>Book price</h1><output id="price"></output><output id="tokens"></output><a href="detail.html">Details</a><script src="app.js"></script></body></html>';
  const document: HtmlPrototypeDocument = {
    schemaVersion: 1, kind: "html", prototypeId: "literal-currency", name: "Literal currency", preset: "web", defaultViewport: { width: 900, height: 700 }, entrypoint: "index.html", createdAt: "2026-09-14", updatedAt: "2026-09-14",
    files: [{ path: "index.html", content: html }, { path: "detail.html", content: html },
      { path: "app.js", content: `document.querySelector('#price').textContent = '$' + (24).toFixed(2); document.querySelector('#tokens').textContent = JSON.stringify(${JSON.stringify(tokens)});` }],
  };
  const original = structuredClone(document);
  const browser = await chromium.launch({ headless: true, ...(executablePath() ? { executablePath: executablePath()! } : {}) });
  try {
    const page = await browser.newPage();
    const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
    await page.setContent(renderHtmlPrototypeHtml(document));
    const app = page.frameLocator("#canvas-html-app");
    for (const pagePath of ["index.html", "detail.html"]) {
      if (pagePath === "detail.html") await app.getByRole("link", { name: "Details" }).click();
      await app.locator("#price").waitFor();
      assert.deepEqual(errors, [], "Authored replacement tokens must never corrupt the trusted bootstrap");
      await page.locator('#canvas-html-app[data-canvas-html-ready="true"]').waitFor();
      assert.equal(await app.locator("#price").textContent(), "$24.00");
      assert.equal(await app.locator("#tokens").textContent(), JSON.stringify(tokens));
      assert.equal(await page.locator("#canvas-html-app").getAttribute("data-canvas-html-path"), pagePath);
      assert.equal(await app.locator("h1").count(), 1, "Bootstrap insertion must not duplicate authored markup");
      assert.equal(await page.locator("#canvas-html-app").getAttribute("data-canvas-html-error"), null);
    }
    assert.deepEqual(document, original);
  } finally { await browser.close(); }
});

test("HTML runtime reports loading, failures and reload recovery only through its bound frame channel", { timeout: 60_000 }, async () => {
  const document: HtmlPrototypeDocument = {
    schemaVersion: 1, kind: "html", prototypeId: "frame-states", name: "Frame states", preset: "web", defaultViewport: { width: 900, height: 700 }, entrypoint: "index.html", createdAt: "2026-09-14", updatedAt: "2026-09-14",
    files: [
      { path: "index.html", content: '<!doctype html><html><body><h1>Ready App</h1><button onclick="throw new Error(\'The primary interaction failed\')">Fail interaction</button><button onclick="const image=new Image();image.src=\'data:image/png;base64,invalid\';document.body.append(image)">Fail resource</button><a href="detail.html#discount-50%">Open details</a></body></html>' },
      { path: "detail.html", content: '<!doctype html><html><body><h1 id="discount-50%">Detail page</h1></body></html>' },
      { path: "startup.html", content: '<!doctype html><html><body><h1>Failed startup</h1><script>throw new Error("Startup failed before load")</script></body></html>' },
    ],
  };
  const original = structuredClone(document);
  const channel = "host-render-channel", html = renderHtmlPrototypeHtml(document, { runtimeChannel: channel });
  const browser = await chromium.launch({ headless: true, ...(executablePath() ? { executablePath: executablePath()! } : {}) });
  try {
    const page = await browser.newPage();
    await page.setContent('<!doctype html><html><body><iframe id="host" sandbox="allow-scripts allow-forms" style="width:900px;height:700px"></iframe></body></html>');
    await page.evaluate(`(() => {
      const frame=document.getElementById("host");window.frameStates=[];
      window.addEventListener("message", event=>{if(event.source===frame.contentWindow && event.data?.type==="canvas-html-frame-state" && event.data.channel===${JSON.stringify(channel)}){window.frameStates.push(event.data);document.body.dataset.frameStatus=event.data.status;document.body.dataset.frameMessage=event.data.message||"";}});
      frame.srcdoc=${JSON.stringify(html)};
    })()`);
    await page.waitForFunction('document.body.dataset.frameStatus === "ready"');
    const outer = await (await page.locator("#host").elementHandle())!.contentFrame(); assert.ok(outer);
    if (outer.childFrames().length === 0) await page.evaluate('document.getElementById("host").srcdoc=document.getElementById("host").srcdoc');
    const app = page.frameLocator("#host").frameLocator("#canvas-html-app");
    await app.getByRole("heading", { name: "Ready App" }).waitFor();
    await page.evaluate('document.getElementById("host").contentWindow.postMessage({type:"canvas-html-runtime-error",channel:"spoofed",message:"Not this App"},"*")');
    const inner = await (await outer.locator("#canvas-html-app").elementHandle())!.contentFrame(); assert.ok(inner);
    await inner.evaluate('parent.postMessage({type:"canvas-html-runtime-error",channel:"wrong-page",message:"Wrong channel"},"*")');
    await outer.evaluate("new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))");
    assert.equal(await page.locator("body").getAttribute("data-frame-status"), "ready");
    await app.getByRole("button", { name: "Fail interaction" }).click();
    await page.waitForFunction('document.body.dataset.frameStatus === "error"');
    assert.match((await page.locator("body").getAttribute("data-frame-message"))!, /primary interaction failed/u);
    await page.evaluate(`document.getElementById("host").contentWindow.postMessage({type:"canvas-html-request-state",channel:${JSON.stringify(channel)}},"*")`);
    await outer.evaluate("new Promise(resolve=>requestAnimationFrame(resolve))");
    assert.equal(await page.locator("body").getAttribute("data-frame-status"), "error", "State requests retain the error instead of treating iframe load as success");
    await page.evaluate('document.getElementById("host").srcdoc=document.getElementById("host").srcdoc');
    await page.waitForFunction('document.body.dataset.frameStatus === "ready"');
    await app.getByRole("button", { name: "Fail resource" }).click();
    await page.waitForFunction('document.body.dataset.frameStatus === "error"');
    assert.match((await page.locator("body").getAttribute("data-frame-message"))!, /img resource could not load/u);
    await page.evaluate('document.getElementById("host").srcdoc=document.getElementById("host").srcdoc');
    await page.waitForFunction('document.body.dataset.frameStatus === "ready"');
    await app.getByRole("link", { name: "Open details" }).click();
    await app.getByRole("heading", { name: "Detail page" }).waitFor();
    await page.waitForFunction('document.body.dataset.frameStatus === "ready"');
    assert.equal(await page.locator("body").getAttribute("data-frame-message"), "", "Valid percent characters in anchor IDs do not strand loading");
    const states = await page.evaluate<string[]>('window.frameStates.map(state=>state.status)');
    assert.ok(states.includes("loading")); assert.ok(states.includes("ready")); assert.ok(states.includes("error"));
    const startup = renderHtmlPrototypeHtml({ ...document, entrypoint: "startup.html" }, { runtimeChannel: channel });
    await page.evaluate(`document.getElementById("host").srcdoc=${JSON.stringify(startup)}`);
    await page.waitForFunction('document.body.dataset.frameMessage?.includes("Startup failed before load")');
    await page.frameLocator("#host").locator('#canvas-html-app[data-canvas-html-ready="true"]').waitFor();
    assert.equal(await page.locator("body").getAttribute("data-frame-status"), "error", "Later load notification must not erase a startup error");
    assert.deepEqual(document, original, "Retry and navigation do not mutate canonical App source");
  } finally { await browser.close(); }
});

test("content editor selects authored text through the opaque wrapper while disabling App scripts and navigation", { timeout: 60_000 }, async () => {
  const document: HtmlPrototypeDocument = {
    schemaVersion: 1, kind: "html", prototypeId: "content-editor", name: "Content editor", preset: "web", defaultViewport: { width: 900, height: 700 }, entrypoint: "index.html", createdAt: "2026-09-14", updatedAt: "2026-09-14",
    files: [
      { path: "index.html", content: '<!doctype html><html><head><style>h1{color:red!important}</style></head><body><h1 onclick="this.textContent=\'Inline handler executed\'">Editable title</h1><a href="second.html">Stay on this page</a><script>document.querySelector("h1").textContent="Authored script executed";</script></body></html>' },
      { path: "second.html", content: '<!doctype html><html><body><h1>Second page</h1></body></html>' },
    ],
  };
  const preview = renderHtmlContentEditorHtml(document, "index.html", "trusted-test-channel");
  const expected = getHtmlContentTargets(document.files[0]!.content)[0]!;
  const hostHtml = '<!doctype html><html><head><title>Content editor host</title></head><body><iframe id="editor" sandbox="allow-scripts allow-forms" style="width:900px;height:700px"></iframe></body></html>';
  const server = createServer((request, response) => {
    response.writeHead(200, { "Content-Type": "text/html", "Set-Cookie": "host_session=host-secret; SameSite=Lax" });
    response.end(request.url === "/interactive" ? renderHtmlPrototypeHtml(document) : hostHtml);
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); assert.ok(address && typeof address === "object");
  const browser = await chromium.launch({ headless: true, ...(executablePath() ? { executablePath: executablePath()! } : {}) });
  try {
    const page = await browser.newPage();
    const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${address.port}/`);
    await page.evaluate(`(() => {
      const frame = document.querySelector("#editor");
      window.addEventListener("message", event => {
        if (event.source === frame.contentWindow && event.data?.type === "canvas-html-content-select") document.body.dataset.selection = JSON.stringify(event.data);
      });
      frame.srcdoc = ${JSON.stringify(preview)};
    })()`);
    const wrapper = page.frameLocator("#editor"), app = wrapper.frameLocator("#canvas-html-app");
    await wrapper.locator('#canvas-html-app[data-canvas-html-ready="true"]').waitFor();
    const outer = await (await page.locator("#editor").elementHandle())!.contentFrame(); assert.ok(outer);
    if (outer.childFrames().length === 0) {
      // Chromium can render nested srcdoc without exposing its frame to DevTools.
      // Reopen the unchanged outer document once after attachment, as in product acceptance.
      await page.evaluate('(() => { const frame = document.querySelector("#editor"); frame.srcdoc = frame.srcdoc; })()');
    }
    await app.locator("body").waitFor();
    const heading = app.getByRole("heading", { name: "Editable title" });
    await heading.click();
    const inner = await (await wrapper.locator("#canvas-html-app").elementHandle())!.contentFrame(); assert.ok(inner);
    await page.waitForFunction("document.body.dataset.selection !== undefined");
    assert.deepEqual(JSON.parse((await page.locator("body").getAttribute("data-selection"))!), { type: "canvas-html-content-select", channel: "trusted-test-channel", id: expected.id });
    assert.equal(await heading.getAttribute("data-canvas-content-selected"), "true");
    assert.equal(await inner.evaluate<string>('getComputedStyle(document.querySelector("h1")).color'), "rgb(255, 0, 0)");
    await app.getByRole("link", { name: "Stay on this page" }).click();
    assert.equal(await wrapper.locator("#canvas-html-app").getAttribute("data-canvas-html-path"), "index.html");
    await heading.focus(); await page.keyboard.press("Enter");
    await page.waitForFunction(`JSON.parse(document.body.dataset.selection ?? "{}").id === ${JSON.stringify(expected.id)}`);
    const isolated = await inner.evaluate<boolean>("(() => { let blocked = false; try { void parent.document.cookie; } catch { blocked = true; } return blocked; })()");
    assert.equal(isolated, true);
    await page.evaluate("delete document.body.dataset.selection");
    await page.evaluate('document.querySelector("#editor").contentWindow.postMessage({ type: "canvas-html-content-select", channel: "trusted-test-channel", id: "spoofed" }, "*")');
    await outer.evaluate("new Promise(resolve => requestAnimationFrame(() => resolve()))");
    assert.equal(await page.locator("body").getAttribute("data-selection"), null, "Wrapper ignores messages whose source is not its own inner frame");
    assert.deepEqual(errors, []);
    await page.goto(`http://127.0.0.1:${address.port}/interactive`);
    await page.frameLocator("#canvas-html-app").getByRole("heading", { name: "Authored script executed" }).waitFor();
  } finally { await browser.close(); await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
});

test("offline fetch preserves embedded bytes, excludes fragments and rejects malformed Base64", { timeout: 60_000 }, async () => {
  const browser = await chromium.launch({ headless: true, ...(executablePath() ? { executablePath: executablePath()! } : {}) });
  try {
    const page = await browser.newPage();
    const read = `(async () => {
      const results = [];
      for (const url of [
        "data:application/octet-stream,%00%01%02%FF",
        "data:,100%25%ZZ+%23?query#ignored",
        "data:;charset=UTF-8,测试%20%F0%9F%91%8B",
        "data:TEXT/PLAIN;CHARSET=utf-8; Base64,QQ%3D%3D",
        "data:application/octet-stream;base64,AAEC%2Fw%3D%3D%0A#fragment",
        "data:;base64,AAEC/w", "data:;base64,JTIw", "data:;base64,", "data:,", "data:invalid,ok",
        "data:;base64,B", "data:;base64,AA===", "data:;base64,%GG", "data:missing-comma",
      ]) {
        for (const method of ["GET", "HEAD"]) {
          try {
            const response = await fetch(new Request(url, { method }));
            results.push([response.url, response.headers.get("Content-Type"), Array.from(new Uint8Array(await response.arrayBuffer()))]);
          } catch (error) { results.push(error.name); }
        }
      }
      return results;
    })()`;
    const native = await page.evaluate(read);
    await page.setContent(renderHtmlPrototypeHtml(generateDemoHtmlPrototype({ kind: "mobile", prototypeId: "data-fetch", intent: "Embedded files", now: "2026-09-14" })));
    await page.locator('#canvas-html-app[data-canvas-html-ready="true"]').waitFor();
    const frame = await (await page.locator("#canvas-html-app").elementHandle())!.contentFrame(); assert.ok(frame);
    assert.deepEqual(await frame.evaluate(read), native);
    await frame.evaluate("Object.defineProperty(Uint8Array, 'fromBase64', { value: undefined, configurable: true })");
    assert.deepEqual(await frame.evaluate(read), native, "The atob fallback must decode the same bytes");
    await assert.rejects(frame.evaluate("fetch('data:,hello', { method: 'POST' })"), /local GET\/HEAD/);
  } finally { await browser.close(); }
});

test("native source works in an opaque browser frame with modules, CSS imports, SVG, local fetch and page navigation", { timeout: 60_000 }, async () => {
  const document: HtmlPrototypeDocument = {
    schemaVersion: 1, kind: "html", prototypeId: "browser-native", name: "Browser native", preset: "web", defaultViewport: { width: 1200, height: 800 }, entrypoint: "pages/index.html", createdAt: "2026-09-14", updatedAt: "2026-09-14",
    files: [
      { path: "pages/index.html", content: '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="../css/app.css"><script type="module" src="../js/app.js"></script><script>const resources="author-owned";const pagePath="author-owned";</script></head><body><main><section><h1>A real App</h1><button id="add">Add one</button><output>0</output><a href="detail.html#summary">Open details</a><a href="#summary">Jump to summary</a></section><section><img src="../assets/mark.svg" alt="Mark"><div id="loaded"></div><p id="summary" style="margin-top:900px">Summary within the App</p></section></main></body></html>' },
      { path: "pages/detail.html", content: '<!doctype html><html><head><link rel="stylesheet" href="../css/app.css"></head><body><h1 id="summary">The details</h1><a href="index.html">Return to App</a></body></html>' },
      { path: "css/app.css", content: '@import "./tokens.css";*{box-sizing:border-box}body{margin:0;padding:24px}main{display:grid;grid-template-columns:1fr 1fr;gap:var(--space)}section{background:#eaf0e7;padding:20px}button,a{display:inline-block;padding:12px;margin:12px}img{width:40px;height:40px}@media(max-width:600px){main{grid-template-columns:1fr}}' },
      { path: "css/tokens.css", content: ':root{--space:23px;font-family:Arial,sans-serif;color:#264932}' },
      { path: "js/app.js", content: 'import { increment } from "./counter.js";document.querySelector("#add").onclick=()=>document.querySelector("output").textContent=String(increment());const url=new URL("../data/items.json",import.meta.url);fetch(url).then(r=>r.json()).then(items=>document.querySelector("#loaded").textContent=items.join(","));' },
      { path: "js/counter.js", content: 'let value=0;export function increment(){return ++value;}' },
      { path: "assets/mark.svg", content: '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><circle cx="20" cy="20" r="18" fill="#34765b"/></svg>' },
      { path: "data/items.json", content: '["local","source"]' },
    ],
  };
  const html = renderHtmlPrototypeHtml(document);
  const requests: string[] = [];
  const server = createServer((request, response) => { requests.push(request.url ?? ""); response.writeHead(200, { "Content-Type": "text/html", "Set-Cookie": "host_session=host-secret; SameSite=Lax" }); response.end(html); });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); assert.ok(address && typeof address === "object");
  const browser = await chromium.launch({ headless: true, ...(executablePath() ? { executablePath: executablePath()! } : {}) });
  try {
    const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
    const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${address.port}/`);
    await page.locator('#canvas-html-app[data-canvas-html-ready="true"]').waitFor();
    const app = page.frameLocator("#canvas-html-app");
    await app.locator("#loaded").filter({ hasText: "local,source" }).waitFor();
    await app.getByRole("button", { name: "Add one" }).click(); await app.getByRole("button", { name: "Add one" }).click();
    assert.equal(await app.locator("output").textContent(), "2");
    const frame = await (await page.locator("#canvas-html-app").elementHandle())!.contentFrame(); assert.ok(frame);
    const desktop = await frame.evaluate<{ columns: number; gap: string; imageLoaded: boolean; parentBlocked: boolean; storageBlocked: boolean }>(`(()=>{let parentBlocked=false,storageBlocked=false;try{void parent.document.cookie}catch{parentBlocked=true}try{void localStorage.getItem('host_session')}catch{storageBlocked=true}return {columns:getComputedStyle(document.querySelector('main')).gridTemplateColumns.split(' ').length,gap:getComputedStyle(document.querySelector('main')).gap,imageLoaded:document.querySelector('img').naturalWidth===40,parentBlocked,storageBlocked}})()`);
    assert.deepEqual(desktop, { columns: 2, gap: "23px", imageLoaded: true, parentBlocked: true, storageBlocked: true });
    const blocked = await frame.evaluate<boolean>(`(async()=>{try{await fetch('https://example.com/credential');return false}catch{return true}})()`); assert.equal(blocked, true);
    assert.deepEqual(await frame.evaluate(`(async()=>await(await fetch('data:application/json,%7B%22embedded%22%3Atrue%7D')).json())()`), { embedded: true });
    await page.setViewportSize({ width: 390, height: 844 });
    const mobile = await frame.evaluate<{ columns: number; overflow: boolean }>(`({columns:getComputedStyle(document.querySelector('main')).gridTemplateColumns.split(' ').length,overflow:document.documentElement.scrollWidth>innerWidth})`);
    assert.deepEqual(mobile, { columns: 1, overflow: false });
    await app.getByRole("link", { name: "Jump to summary" }).click();
    assert.equal(await frame.evaluate("window.location.hash"), "#summary");
    assert.equal(await app.locator("output").textContent(), "2", "Fragment navigation must preserve the current document and its state");
    assert.equal(await frame.evaluate("document.getElementById('summary').getBoundingClientRect().bottom <= innerHeight"), true);
    await app.getByRole("link", { name: "Open details" }).click();
    await app.getByRole("heading", { name: "The details" }).waitFor();
    assert.equal(await page.locator("#canvas-html-app").getAttribute("data-canvas-html-path"), "pages/detail.html");
    await app.getByRole("link", { name: "Return to App" }).click(); await app.getByRole("heading", { name: "A real App" }).waitFor();
    await app.locator("#loaded").filter({ hasText: "local,source" }).waitFor();
    const dynamicFrame = await (await page.locator("#canvas-html-app").elementHandle())!.contentFrame(); assert.ok(dynamicFrame);
    await dynamicFrame.evaluate(`(()=>{const link=document.createElement('a');link.href='detail.html';link.textContent='Dynamically created link';document.body.append(link)})()`);
    await app.getByRole("link", { name: "Dynamically created link" }).click(); await app.getByRole("heading", { name: "The details" }).waitFor();
    assert.deepEqual(errors, []); assert.deepEqual(requests.filter(path => path !== "/favicon.ico"), ["/"]);
    assert.equal(await page.locator("#canvas-html-app").getAttribute("data-canvas-html-error"), null);
    const destination = `http://127.0.0.1:${address.port}/credentials`;
    for (const [directive, expression] of [
      ["connect-src", `(()=>{const request=new XMLHttpRequest();request.open('GET',${JSON.stringify(destination)});try{request.send()}catch{}})()`],
      ["form-action", `(()=>{const form=document.createElement('form');form.action=${JSON.stringify(destination)};document.body.append(form);form.submit()})()`],
      ["frame-src", `location.href=${JSON.stringify(destination)}`],
    ] as const) {
      await page.setContent(html); await page.locator('#canvas-html-app[data-canvas-html-ready="true"]').waitFor();
      const current = await (await page.locator("#canvas-html-app").elementHandle())!.contentFrame(); assert.ok(current);
      await Promise.all([
        page.waitForEvent("console", { predicate: message => message.type() === "error" && message.text().includes(directive) }),
        current.evaluate(expression).catch(cause => { if (!String(cause).includes("Execution context was destroyed")) throw cause; }),
      ]);
    }
    assert.deepEqual(requests.filter(path => path !== "/favicon.ico"), ["/"], "Authored form, XHR and frame navigation must not contact the host origin");
  } finally { await browser.close(); await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
});

test("development App preserves compact mobile navigation and its primary interactions", { timeout: 60_000 }, async () => {
  const browser = await chromium.launch({ headless: true, ...(executablePath() ? { executablePath: executablePath()! } : {}) });
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await page.setContent(renderHtmlPrototypeHtml(generateDemoHtmlPrototype({ kind: "mobile", prototypeId: "mobile-demo", intent: "Make room for good work", now: "2026-09-14" })));
    await page.locator('#canvas-html-app[data-canvas-html-ready="true"]').waitFor();
    const app = page.frameLocator("#canvas-html-app");
    await app.getByRole("textbox", { name: "A new priority" }).fill("Ship native App previews");
    await app.getByRole("button", { name: "Add", exact: true }).click();
    assert.equal(await app.locator("#feedback").textContent(), "Added to your priorities.");
    await app.getByRole("checkbox", { name: /Ship native App previews/u }).check();
    assert.equal(await app.locator("#completed-count").textContent(), "13");
    const frame = await (await page.locator("#canvas-html-app").elementHandle())!.contentFrame(); assert.ok(frame);
    assert.deepEqual(await frame.evaluate(`({navigation:getComputedStyle(document.querySelector('nav')).display,overflow:document.documentElement.scrollWidth>innerWidth})`), { navigation: "flex", overflow: false });
    assert.equal(await page.locator("#canvas-html-app").getAttribute("data-canvas-html-error"), null);
  } finally { await browser.close(); }
});

test("shared external scripts fetch document-relative data on root and nested HTML pages", { timeout: 60_000 }, async () => {
  const document: HtmlPrototypeDocument = {
    schemaVersion: 1, kind: "html", prototypeId: "fetch-bases", name: "Fetch bases", preset: "web", defaultViewport: { width: 900, height: 700 }, entrypoint: "index.html", createdAt: "2026-09-14", updatedAt: "2026-09-14",
    files: [
      { path: "index.html", content: '<!doctype html><html><head><script src="js/classic.js" defer></script><script type="module" src="js/app.js"></script></head><body><output id="classic"></output><output id="module"></output><a href="nested/index.html">Nested page</a></body></html>' },
      { path: "nested/index.html", content: '<!doctype html><html><head><script src="../js/classic.js" defer></script><script type="module" src="../js/app.js"></script></head><body><output id="classic"></output><output id="module"></output><a href="../index.html">Root page</a></body></html>' },
      { path: "js/classic.js", content: 'fetch("./data.json").then(response=>response.json()).then(value=>document.querySelector("#classic").textContent=value);' },
      { path: "js/app.js", content: 'import { load } from "./loader.js";load().then(value=>document.querySelector("#module").textContent=value);' },
      { path: "js/loader.js", content: 'export function load(){return fetch("./data.json").then(response=>response.json())}' },
      { path: "data.json", content: '"Root document data"' },
      { path: "nested/data.json", content: '"Nested document data"' },
    ],
  };
  const browser = await chromium.launch({ headless: true, ...(executablePath() ? { executablePath: executablePath()! } : {}) });
  try {
    const page = await browser.newPage(); const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
    await page.setContent(renderHtmlPrototypeHtml(document));
    const app = page.frameLocator("#canvas-html-app");
    for (const id of ["classic", "module"]) await app.locator(`#${id}`).filter({ hasText: "Root document data" }).waitFor();
    await app.getByRole("link", { name: "Nested page" }).click();
    for (const id of ["classic", "module"]) await app.locator(`#${id}`).filter({ hasText: "Nested document data" }).waitFor();
    await app.getByRole("link", { name: "Root page" }).click();
    for (const id of ["classic", "module"]) await app.locator(`#${id}`).filter({ hasText: "Root document data" }).waitFor();
    assert.deepEqual(errors, []);
    assert.equal(await page.locator("#canvas-html-app").getAttribute("data-canvas-html-error"), null);
  } finally { await browser.close(); }
});

test("hash and percent filenames survive entrypoints, local links and form queries", { timeout: 60_000 }, async () => {
  const document: HtmlPrototypeDocument = {
    schemaVersion: 1, kind: "html", prototypeId: "encoded-paths", name: "Encoded paths", preset: "web", defaultViewport: { width: 900, height: 700 }, entrypoint: "page#1.html", createdAt: "2026-09-14", updatedAt: "2026-09-14",
    files: [
      { path: "page#1.html", content: '<!doctype html><html><body><h1 id="result">Hash filename</h1><a href="nested/page%25done.html?via=static#summary">Percent page</a></body></html>' },
      { path: "nested/page%done.html", content: '<!doctype html><html><body><h1 id="summary">Percent filename</h1><form action="../page%231.html#result" method="get"><input name="q" value="a #%"><button>Submit query</button></form></body></html>' },
    ],
  };
  const browser = await chromium.launch({ headless: true, ...(executablePath() ? { executablePath: executablePath()! } : {}) });
  try {
    const page = await browser.newPage(); const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
    const app = page.frameLocator("#canvas-html-app");
    const location = async () => {
      const frame = await (await page.locator("#canvas-html-app").elementHandle())!.contentFrame(); assert.ok(frame);
      return frame.evaluate<{ pathname: string; search: string; hash: string }>("({pathname:canvasAppLocation.pathname,search:canvasAppLocation.search,hash:canvasAppLocation.hash})");
    };
    for (const entrypoint of ["page#1.html", "nested/page%done.html"]) {
      await page.setContent(renderHtmlPrototypeHtml({ ...document, entrypoint }));
      await page.locator('#canvas-html-app[data-canvas-html-ready="true"]').waitFor();
      await app.getByRole("heading", { name: entrypoint.startsWith("nested/") ? "Percent filename" : "Hash filename" }).waitFor();
      assert.equal(await page.locator("#canvas-html-app").getAttribute("data-canvas-html-path"), entrypoint);
      assert.deepEqual(await location(), { pathname: "/" + entrypoint.split("/").map(encodeURIComponent).join("/"), search: "", hash: "" });
    }
    await app.getByRole("button", { name: "Submit query" }).click();
    await app.getByRole("heading", { name: "Hash filename" }).waitFor();
    assert.deepEqual(await location(), { pathname: "/page%231.html", search: "?q=a+%23%25", hash: "#result" });
    await app.getByRole("link", { name: "Percent page" }).click(); await app.getByRole("heading", { name: "Percent filename" }).waitFor();
    assert.deepEqual(await location(), { pathname: "/nested/page%25done.html", search: "?via=static", hash: "#summary" });
    const frame = await (await page.locator("#canvas-html-app").elementHandle())!.contentFrame(); assert.ok(frame);
    await frame.evaluate(`(()=>{const link=document.createElement('a');link.href='../page%231.html?via=dynamic#result';link.textContent='Dynamic hash page';document.body.append(link)})()`);
    await app.getByRole("link", { name: "Dynamic hash page" }).click(); await app.getByRole("heading", { name: "Hash filename" }).waitFor();
    assert.deepEqual(await location(), { pathname: "/page%231.html", search: "?via=dynamic", hash: "#result" });
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test("top-level HTML comments mentioning <head>, tight-comma srcset, and new.target.url work in browser navigation", { timeout: 60_000 }, async () => {
  const document: HtmlPrototypeDocument = {
    schemaVersion: 1, kind: "html", prototypeId: "comment-head", name: "Comment head", preset: "web", defaultViewport: { width: 900, height: 700 }, entrypoint: "index.html", createdAt: "2026-09-14", updatedAt: "2026-09-14",
    files: [
      { path: "index.html", content: '<!DOCTYPE html><!-- <head> section notes --><html><head><title>First</title><script type="module" src="app.js"></script></head><body><h1>Commented Head</h1><img id="hero" srcset="a.svg 1x,b.svg 2x" src="a.svg" alt="Hero"><img id="dynamic"><output id="meta"></output><a href="second.html">Second</a></body></html>' },
      { path: "second.html", content: '<!DOCTYPE html><!-- another <head attr="x"> comment --><html><head><title>Second</title></head><body><h1>Second Commented Head</h1></body></html>' },
      { path: "a.svg", content: '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><rect width="24" height="24" fill="#166534"/></svg>' },
      { path: "b.svg", content: '<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48"><rect width="48" height="48" fill="#1d4ed8"/></svg>' },
      { path: "app.js", content: 'class Component { static url = "component-static"; constructor() { this.value = new.target.url; } } const img = document.getElementById("dynamic"); img.setAttribute("srcset", "a.svg 1x,b.svg 2x"); img.src = "a.svg"; document.getElementById("meta").textContent = new Component().value + ":" + new URL(".", import.meta.url).origin;' },
    ],
  };
  const browser = await chromium.launch({ headless: true, ...(executablePath() ? { executablePath: executablePath()! } : {}) });
  try {
    const page = await browser.newPage({ deviceScaleFactor: 1 });
    const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
    await page.setContent(renderHtmlPrototypeHtml(document));
    await page.locator('#canvas-html-app[data-canvas-html-ready="true"]').waitFor();
    const app = page.frameLocator("#canvas-html-app");
    await app.getByRole("heading", { name: "Commented Head" }).waitFor();
    assert.equal(await app.locator("#meta").textContent(), "component-static:https://canvas-app.invalid");
    const frame = await (await page.locator("#canvas-html-app").elementHandle())!.contentFrame(); assert.ok(frame);
    const loaded = await frame.evaluate<{ hero: number; dynamic: number; cspPresent: boolean }>(
      `({ hero: document.getElementById("hero").naturalWidth, dynamic: document.getElementById("dynamic").naturalWidth, cspPresent: Boolean(document.head.querySelector('meta[http-equiv="Content-Security-Policy"]')) })`
    );
    assert.deepEqual(loaded, { hero: 24, dynamic: 24, cspPresent: true });
    await app.getByRole("link", { name: "Second" }).click();
    await app.getByRole("heading", { name: "Second Commented Head" }).waitFor();
    await page.locator('#canvas-html-app[data-canvas-html-ready="true"]').waitFor();
    assert.equal(await page.locator("#canvas-html-app").getAttribute("data-canvas-html-error"), null);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
