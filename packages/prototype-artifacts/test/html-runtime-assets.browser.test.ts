import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { createServer } from "node:http";
import test from "node:test";
import { chromium, firefox } from "playwright";
import { renderHtmlPrototypeHtml, type HtmlPrototypeDocument } from "../src/index.js";

function browserExecutable(engine: typeof chromium | typeof firefox): string | undefined {
  return [process.env["BROWSER_EXECUTABLE_PATH"], engine.executablePath(), ...(engine === chromium ? ["C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"] : [])].find((path): path is string => !!path && existsSync(path));
}

const document: HtmlPrototypeDocument = {
  schemaVersion: 1, kind: "html", prototypeId: "dynamic-assets", name: "Dynamic assets", preset: "web", defaultViewport: { width: 900, height: 700 },
  entrypoint: "pages/index.html", createdAt: "2026-09-14", updatedAt: "2026-09-14",
  files: [
    { path: "pages/index.html", content: '<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0}img{display:inline-block}div{width:100px;height:40px}</style></head><body><h1>Dynamic source assets</h1><div id="from-sheet"></div><div id="from-rule"></div></body></html>' },
    { path: "assets/mark #%.svg", content: '<svg xmlns="http://www.w3.org/2000/svg" width="37" height="23"><rect width="37" height="23" fill="#235747"/></svg>' },
    { path: "assets/double.svg", content: '<svg xmlns="http://www.w3.org/2000/svg" width="74" height="46"><rect width="74" height="46" fill="#cb602f"/></svg>' },
    { path: "css/dynamic.css", content: '#from-sheet{color:rgb(20,30,40);background-image:url("../assets/mark%20%23%25.svg")}' },
    { path: "assets/invalid.png", content: "UTF-8 is not a PNG image" },
  ],
};

test("dynamic image, srcset, DOM markup and CSS sinks resolve declared assets synchronously without host requests", { timeout: 60_000 }, async () => {
  const html = renderHtmlPrototypeHtml(document);
  const requests: string[] = [];
  const server = createServer((request, response) => { requests.push(request.url ?? ""); response.writeHead(200, { "Content-Type": "text/html" }); response.end(html); });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); assert.ok(address && typeof address === "object");
  const engine = process.env["HTML_ASSET_BROWSER_ENGINE"] === "firefox" ? firefox : chromium;
  const executablePath = browserExecutable(engine);
  const browser = await engine.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
  try {
    const page = await browser.newPage();
    const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
    const consoleErrors: string[] = []; page.on("console", message => { if (message.type() === "error") consoleErrors.push(message.text()); });
    await page.goto(`http://127.0.0.1:${address.port}/`);
    await page.locator('#canvas-html-app[data-canvas-html-ready="true"]').waitFor();
    const frame = await (await page.locator("#canvas-html-app").elementHandle())!.contentFrame(); assert.ok(frame);
    const results = await frame.evaluate<Record<string, unknown>>(String.raw`(async()=>{
      const path='../assets/mark%20%23%25.svg';
      const loaded=(element,assign)=>new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('Dynamic asset did not load')),5000);element.onload=()=>{clearTimeout(timer);resolve(element)};element.onerror=()=>{clearTimeout(timer);reject(Error('Dynamic asset failed'))};assign()});
      const detached=new Image(); await loaded(detached,()=>detached.src=path); const detachedLoaded=!detached.isConnected&&detached.naturalWidth===37;document.body.append(detached);
      const attr=new Image(); await loaded(attr,()=>attr.setAttribute('src',path+'?version=2'));document.body.append(attr);
      const selected=new Image();await loaded(selected,()=>selected.srcset=path+' 1x, ../assets/double.svg 2x');document.body.append(selected);
      const selectedAttr=new Image();await loaded(selectedAttr,()=>selectedAttr.setAttribute('srcset',path+' 1x, ../assets/double.svg 2x'));document.body.append(selectedAttr);
      const picture=document.createElement('picture'),candidate=document.createElement('source'),pictureImage=new Image();candidate.srcset=path+' 1x, ../assets/double.svg 2x';picture.append(candidate,pictureImage);await loaded(pictureImage,()=>document.body.append(picture));
      const virtualImage=new Image();await loaded(virtualImage,()=>virtualImage.src=new URL(path,canvasAppLocation.href));document.body.append(virtualImage);
      const baseImage=new Image();await loaded(baseImage,()=>baseImage.src=new URL(path,document.baseURI));document.body.append(baseImage);
      const styled=document.createElement('div');styled.style.backgroundImage='url("'+path+'")';document.body.append(styled);
      const property=document.createElement('div');property.style.setProperty('background-image','url('+path+')');document.body.append(property);
      const cssText=document.createElement('div');cssText.style.cssText='width:80px;background-image:url("'+path+'")';document.body.append(cssText);
      const styleAttr=document.createElement('div');styleAttr.setAttribute('style','background-image:url("'+path+'")');document.body.append(styleAttr);
      const borrowed=document.createElement('div');CSSStyleDeclaration.prototype.setProperty.call(borrowed.style,'background-image','url("'+path+'")');document.body.append(borrowed);
      const sharedStyle=borrowed.style===borrowed.style&&borrowed.style instanceof CSSStyleDeclaration&&borrowed.style.constructor===Object.getPrototypeOf(borrowed.style).constructor;
      const clearing=document.createElement('div');clearing.style.backgroundImage='url("'+path+'")';clearing.style.backgroundImage=null;const cssCleared=clearing.style.backgroundImage==='';
      const imageSet=document.createElement('div');imageSet.style.backgroundImage='image-set("'+path+'" 1x, url("../assets/double.svg") 2x)';document.body.append(imageSet);
      const sheet=document.createElement('style');document.head.append(sheet);sheet.sheet.insertRule('#from-rule {background-image:url("'+path+'")}');
      const inline=document.createElement('style');inline.textContent='.dynamic-inline {background-image:url("'+path+'")}';document.head.append(inline);
      const inlineBox=document.createElement('div');inlineBox.className='dynamic-inline';document.body.append(inlineBox);
      const appendedStyle=document.createElement('style');appendedStyle.append('.dynamic-appended{background-image:url("'+path+'")}');document.head.append(appendedStyle);const appendedBox=document.createElement('div');appendedBox.className='dynamic-appended';document.body.append(appendedBox);
      const link=document.createElement('link');link.rel='stylesheet';link.href='../css/dynamic.css';await loaded(link,()=>document.head.append(link));
      const fragment=document.createElement('div');fragment.innerHTML='<img id="markup-image" src="'+path+'"><div id="markup-style" style="background-image:url('+path+')"></div>';document.body.append(fragment);await fragment.querySelector('img').decode();
      document.body.insertAdjacentHTML('beforeend','<img id="adjacent-image" src="'+path+'">');await document.querySelector('#adjacent-image').decode();
      const nested=document.createElement('div');nested.innerHTML='<template><img src="'+path+'"></template>';const nestedImage=nested.querySelector('template').content.querySelector('img');document.body.append(nestedImage);await nestedImage.decode();
      const svg=document.createElementNS('http://www.w3.org/2000/svg','svg'),svgImage=document.createElementNS('http://www.w3.org/2000/svg','image');svgImage.href.baseVal=path;svg.append(svgImage);document.body.append(svg);
      const backgrounds=[styled,property,cssText,styleAttr,borrowed,document.querySelector('#from-rule'),inlineBox,appendedBox,document.querySelector('#from-sheet'),document.querySelector('#markup-style')].map(el=>getComputedStyle(el).backgroundImage);
      for(const background of backgrounds){const image=new Image();await loaded(image,()=>image.src=background.slice(5,-2));if(image.naturalWidth!==37)throw Error('CSS image content mismatch')}
      return {detachedLoaded, widths:[attr,selected,selectedAttr,pictureImage,virtualImage,baseImage,document.querySelector('#markup-image'),document.querySelector('#adjacent-image'),nestedImage].map(image=>image.naturalWidth),embeddedBackgrounds:backgrounds.every(value=>value.startsWith('url("data:image/svg+xml')),stylesheetColor:getComputedStyle(document.querySelector('#from-sheet')).color,sharedStyle,cssCleared,imageSetEmbedded:getComputedStyle(imageSet).backgroundImage.includes('data:image/svg+xml'),svgEmbedded:svgImage.href.baseVal.startsWith('data:image/svg+xml')};
    })()`);
    assert.deepEqual(results, { detachedLoaded: true, widths: [37, 37, 37, 37, 37, 37, 37, 37, 37], embeddedBackgrounds: true, stylesheetColor: "rgb(20, 30, 40)", sharedStyle: true, cssCleared: true, imageSetEmbedded: true, svgEmbedded: true });
    assert.deepEqual(errors, []);
    // Firefox's browser chrome independently probes a favicon; it is also blocked
    // by CSP, but does not come from an authored App resource assignment.
    assert.deepEqual(consoleErrors.filter(message => !message.includes("FaviconLoader.sys.mjs")), [], "Normal dynamic assets must not first trigger blocked relative requests.");
    assert.equal(await page.locator("#canvas-html-app").getAttribute("data-canvas-html-error"), null);
    assert.deepEqual(requests.filter(path => path !== "/favicon.ico"), ["/"]);
    const failures = await frame.evaluate<string[]>(String.raw`(()=>{const messages=[];for(const path of ['missing.svg','https://example.com/remote.svg','../assets/invalid.png']){try{const image=new Image();image.src=path;messages.push('unexpected success')}catch(error){messages.push(error.message)}}return messages})()`);
    assert.match(failures[0]!, /Missing declared local file/);
    assert.match(failures[1]!, /External resource is unavailable offline/);
    assert.match(failures[2]!, /Binary asset must be embedded/);
    await page.waitForFunction("document.getElementById('canvas-html-app').dataset.canvasHtmlError?.includes('Binary asset')");
    assert.deepEqual(requests.filter(path => path !== "/favicon.ico"), ["/"], "Missing/external dynamic assets must never reach the Canvas host.");
  } finally { await browser.close(); await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
});

test("static image-set backgrounds retain local images across stylesheets, style elements and inline styles", { timeout: 60_000 }, async () => {
  const app: HtmlPrototypeDocument = {
    ...document,
    files: [
      { path: "pages/index.html", content: '<!doctype html><html><head><link rel="stylesheet" href="../css/app.css"><style>.inline{background-image:image-set("../assets/mark%20%23%25.svg" 1x, url("../assets/double.svg") 2x)}</style></head><body><div class="external"></div><div class="inline"></div><div class="attribute" style="background-image:-webkit-image-set(&quot;../assets/mark%20%23%25.svg&quot; 1x, &quot;../assets/double.svg&quot; 2x)"></div></body></html>' },
      { path: "css/app.css", content: 'body{margin:0}div{width:74px;height:46px}.external{background-image:image-set("../assets/mark\\20 %23%25.svg" type("image/svg+xml") 1x, url("../assets/double.svg") 2x)}' },
      ...document.files.filter(file => file.path.startsWith("assets/") && file.path.endsWith(".svg")).map(file => ({ ...file, content: file.content.replace("#cb602f", "#235747") })),
    ],
  };
  const original = structuredClone(app);
  const html = renderHtmlPrototypeHtml(app);
  assert.deepEqual(app, original);
  assert.equal(renderHtmlPrototypeHtml(JSON.parse(JSON.stringify(app)) as HtmlPrototypeDocument), html, "Persistence and standalone export prepare the same canonical source");
  assert.throws(() => renderHtmlPrototypeHtml({ ...app, files: app.files.filter(file => file.path !== "assets/mark #%.svg") }), /missing local file/u);
  const engine = process.env["HTML_ASSET_BROWSER_ENGINE"] === "firefox" ? firefox : chromium;
  const executablePath = browserExecutable(engine);
  const browser = await engine.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
  try {
    const page = await browser.newPage({ deviceScaleFactor: 1 });
    const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
    await page.setContent(html);
    await page.locator('#canvas-html-app[data-canvas-html-ready="true"]').waitFor();
    const appFrame = await (await page.locator("#canvas-html-app").elementHandle())!.contentFrame(); assert.ok(appFrame);
    for (const selector of [".external", ".inline", ".attribute"]) {
      const box = appFrame.locator(selector);
      const background: string = await appFrame.evaluate<string>(`getComputedStyle(document.querySelector(${JSON.stringify(selector)})).backgroundImage`);
      assert.ok(background.includes("data:image/svg+xml"), `${selector} embeds its image-set candidates`);
      assert.ok(!background.includes("../assets/"), `${selector} does not retain a URL relative to an embedded stylesheet`);
      const actual = await box.screenshot();
      await appFrame.evaluate(`document.querySelector(${JSON.stringify(selector)}).style.backgroundImage = 'url("../assets/mark%20%23%25.svg")'`);
      assert.deepEqual(actual, await box.screenshot(), `${selector} paints the selected image, matching the normal local URL`);
    }
    assert.deepEqual(errors, []);
    assert.equal(await page.locator("#canvas-html-app").getAttribute("data-canvas-html-error"), null);
  } finally { await browser.close(); }
});

test("dynamically attached classic and module scripts preserve imports, import.meta.url and document-relative fetch", { timeout: 60_000 }, async () => {
  const source = (prefix: string, next: string) => `<!doctype html><html><body><button id="load">Load details</button><output id="module"></output><output id="classic"></output><a href="${next}">Next page</a><script>document.getElementById('load').onclick=()=>{for(const [file,type] of [['widget.js','module'],['classic.js','']]){const script=document.createElement('script');script.src='${prefix}js/'+file;script.type=type;document.body.append(script)}};</script></body></html>`;
  const app: HtmlPrototypeDocument = {
    ...document, entrypoint: "index.html",
    files: [
      { path: "index.html", content: source("", "pages/index.html") },
      { path: "pages/index.html", content: source("../", "../index.html") },
      { path: "js/widget.js", content: 'import {label} from "./label.js";const metadata=await(await fetch(new URL("./metadata.json",import.meta.url))).json();const page=await(await fetch("./page.json")).json();document.getElementById("module").textContent=[label,metadata,page].join(" / ");' },
      { path: "js/label.js", content: 'export {label} from "./labels/en.js";' },
      { path: "js/labels/en.js", content: 'export const label="Loaded details";' },
      { path: "js/classic.js", content: 'with({label:"Classic loaded"}){document.getElementById("classic").textContent=label;}' },
      { path: "js/metadata.json", content: '"shared metadata"' },
      { path: "page.json", content: '"root page"' },
      { path: "pages/page.json", content: '"nested page"' },
    ],
  };
  const original = structuredClone(app), html = renderHtmlPrototypeHtml(app);
  assert.deepEqual(app, original, "Prepared dynamic JavaScript never overwrites saved or exported source");
  assert.equal(renderHtmlPrototypeHtml(JSON.parse(JSON.stringify(app)) as HtmlPrototypeDocument), html);
  const engine = process.env["HTML_ASSET_BROWSER_ENGINE"] === "firefox" ? firefox : chromium;
  const executablePath = browserExecutable(engine);
  const browser = await engine.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
  try {
    const page = await browser.newPage();
    const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
    await page.setContent(html);
    const frame = page.frameLocator("#canvas-html-app");
    for (const name of ["root page", "nested page"]) {
      await frame.getByRole("button", { name: "Load details" }).click();
      await frame.locator("#module").filter({ hasText: `Loaded details / shared metadata / ${name}` }).waitFor();
      assert.equal(await frame.locator("#classic").textContent(), "Classic loaded");
      if (name === "root page") await frame.getByRole("link", { name: "Next page" }).click();
    }
    assert.deepEqual(errors, []);
    assert.equal(await page.locator("#canvas-html-app").getAttribute("data-canvas-html-error"), null);
  } finally { await browser.close(); }
});
