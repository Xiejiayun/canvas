import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright";
import { getHtmlContentTargets, renderHtmlPrototypeHtml, updateHtmlContent, type HtmlPrototypeDocument } from "../src/index.js";

test("live content editing retains the third App tab, input and scripts while patching source-backed text", { timeout: 60_000 }, async () => {
  const source = `<!doctype html><html><head><style>section[hidden]{display:none}body{font:20px sans-serif}nav{display:flex;gap:16px}#three h1{color:green!important}</style></head><body>
    <nav><button data-tab="one">First tab</button><button data-tab="two">Second tab</button><button data-tab="three">Third tab</button></nav>
    <section id="one"><h1>First heading</h1></section><section id="two" hidden><h1>Second heading</h1></section>
    <section id="three" hidden><h1 style="color:red;font-size:31px!important">Third heading</h1><input aria-label="Retained input"><p>Hello <strong>world</strong>!</p><a href="detail.html">Details</a></section>
    <script>window.runtimeToken=String(crypto.getRandomValues(new Uint32Array(1))[0]);document.querySelector('#three h1').style.backgroundColor='gold';document.querySelector('nav').addEventListener('click',event=>{const id=event.target.dataset.tab;if(id)for(const section of document.querySelectorAll('section'))section.hidden=section.id!==id;});</script>
    </body></html>`;
  const document: HtmlPrototypeDocument = {
    schemaVersion: 1, kind: "html", prototypeId: "live-tabs", name: "Live tabs", preset: "web", defaultViewport: { width: 900, height: 700 }, entrypoint: "index.html", createdAt: "2026-09-15", updatedAt: "2026-09-15",
    files: [{ path: "index.html", content: source }, { path: "detail.html", content: '<!doctype html><html><body><h1>Detail heading</h1><a href="index.html">Back to tabs</a></body></html>' }],
  };
  const original = structuredClone(document), channel = "live-content-test";
  const rendered = renderHtmlPrototypeHtml(document, { runtimeChannel: channel, liveContentEditor: true });
  assert.ok(!renderHtmlPrototypeHtml(document).includes("canvas-html-content-state"), "Normal exports carry no editing instrumentation");
  assert.throws(() => renderHtmlPrototypeHtml(document, { liveContentEditor: true }), /runtime channel/u);
  const executablePath = process.env["BROWSER_EXECUTABLE_PATH"] || undefined;
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
  try {
    const page = await browser.newPage(), errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.setContent('<!doctype html><html><body><iframe id="host" sandbox="allow-scripts allow-forms" style="width:900px;height:700px"></iframe></body></html>');
    await page.evaluate(`(() => {
      const frame = document.querySelector("#host");
      window.addEventListener("message", event => {
        if (event.source === frame.contentWindow && event.data?.channel === ${JSON.stringify(channel)} && event.data.type === "canvas-html-content-state") document.body.dataset.contentState = JSON.stringify(event.data);
      });
      frame.srcdoc = ${JSON.stringify(rendered)};
    })()`);
    const wrapper = page.frameLocator("#host"), app = wrapper.frameLocator("#canvas-html-app");
    await wrapper.locator('#canvas-html-app[data-canvas-html-ready="true"]').waitFor();
    const outer = await (await page.locator("#host").elementHandle())!.contentFrame(); assert.ok(outer);
    if (outer.childFrames().length === 0) await page.evaluate('document.querySelector("#host").srcdoc=document.querySelector("#host").srcdoc');
    await app.getByRole("button", { name: "Third tab", exact: true }).click();
    const input = app.getByRole("textbox", { name: "Retained input", exact: true });
    await input.fill("Keep this session");
    const inner = await (await wrapper.locator("#canvas-html-app").elementHandle())!.contentFrame(); assert.ok(inner);
    const token = await inner.evaluate<string>("window.runtimeToken"), frameSource = await wrapper.locator("#canvas-html-app").getAttribute("srcdoc");
    const command = async (message: Record<string, unknown>) => page.evaluate(`document.querySelector("#host").contentWindow.postMessage(${JSON.stringify({ ...message, channel })},"*")`);
    const third = getHtmlContentTargets(source).find(target => target.text === "Third heading")!;
    const first = getHtmlContentTargets(source).find(target => target.text === "First heading")!;
    await command({ type: "canvas-html-edit-mode", enabled: true });
    await app.locator("html[data-canvas-live-editing]").waitFor();
    await page.evaluate(`document.querySelector("#host").contentWindow.postMessage({type:"canvas-html-edit-mode",enabled:false,channel:"wrong-channel"},"*")`);
    await outer.evaluate(`window.postMessage({type:"canvas-html-edit-mode",enabled:false,channel:${JSON.stringify(channel)}},"*")`);
    await inner.evaluate("new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))");
    assert.equal(await app.locator("html[data-canvas-live-editing]").count(), 1, "Commands require both the bound host window and runtime channel");
    await app.getByRole("heading", { name: "Third heading", exact: true }).click();
    await page.waitForFunction(`JSON.parse(document.body.dataset.contentState ?? "{}").selectedId === ${JSON.stringify(third.id)}`);
    const state = JSON.parse((await page.locator("body").getAttribute("data-content-state"))!);
    assert.ok(state.ids.includes(third.id)); assert.ok(!state.ids.includes(first.id), "Hidden first-tab text is never offered for editing");
    const appearance = async () => inner.evaluate('(() => {const heading=document.querySelector("#three h1");return {color:heading.style.color,colorPriority:heading.style.getPropertyPriority("color"),fontSize:heading.style.fontSize,fontPriority:heading.style.getPropertyPriority("font-size"),background:heading.style.backgroundColor,computedColor:getComputedStyle(heading).color}})()');
    const originalAppearance = await appearance(), originalInline = await app.locator("#three h1").getAttribute("style");
    await command({ type: "canvas-html-content-patch", pagePath: "index.html", changes: [{ id: third.id, text: "Discarded text-only edit" }] });
    await app.getByRole("heading", { name: "Discarded text-only edit", exact: true }).waitFor();
    await command({ type: "canvas-html-content-reset", pagePath: "index.html", ids: [third.id] });
    await app.getByRole("heading", { name: "Third heading", exact: true }).waitFor();
    assert.equal(await app.locator("#three h1").getAttribute("style"), originalInline, "Text-only reset never changes authored or runtime inline styles");
    assert.deepEqual(await appearance(), originalAppearance);
    await command({ type: "canvas-html-content-patch", pagePath: "index.html", changes: [{ id: third.id, text: "Discarded style edit", styles: { color: "blue", fontSize: "42px", backgroundColor: "" } }] });
    await app.getByRole("heading", { name: "Discarded style edit", exact: true }).waitFor();
    await command({ type: "canvas-html-content-reset", pagePath: "index.html", ids: [third.id] });
    await app.getByRole("heading", { name: "Third heading", exact: true }).waitFor();
    assert.deepEqual(await appearance(), originalAppearance, "Reset restores each edited inline property's original value and priority, including runtime color");
    await command({ type: "canvas-html-content-patch", pagePath: "index.html", changes: [{ id: third.id, text: "Edited third heading", styles: { color: "#123456" } }] });
    await app.getByRole("heading", { name: "Edited third heading", exact: true }).waitFor();
    assert.equal(await input.inputValue(), "Keep this session");
    assert.equal(await inner.evaluate<string>("window.runtimeToken"), token);
    assert.equal(await wrapper.locator("#canvas-html-app").getAttribute("srcdoc"), frameSource, "Editing never rewrites the active iframe source");
    assert.equal(await inner.evaluate<string>('getComputedStyle(document.querySelector("#three h1")).color'), "rgb(18, 52, 86)");
    const updatedSource = updateHtmlContent(source, third.id, { text: "Edited third heading", styles: { color: "#123456" } });
    assert.equal(getHtmlContentTargets(updatedSource).find(target => target.id === third.id)?.text, "Edited third heading");
    assert.ok(updatedSource.includes(source.slice(source.indexOf("<script>"))), "Saving patches retains every authored script byte");
    await app.getByRole("button", { name: "First tab", exact: true }).click();
    await app.getByRole("heading", { name: "First heading", exact: true }).waitFor();
    await app.getByRole("button", { name: "Third tab", exact: true }).click();
    await app.getByRole("heading", { name: "Edited third heading", exact: true }).waitFor();
    assert.equal(await input.inputValue(), "Keep this session", "Tab navigation continues to run in edit mode");
    const button = getHtmlContentTargets(source).find(target => target.text === "Second tab")!;
    await app.getByRole("button", { name: "Second tab", exact: true }).click({ modifiers: ["Alt"] });
    await page.waitForFunction(`JSON.parse(document.body.dataset.contentState ?? "{}").selectedId === ${JSON.stringify(button.id)}`);
    assert.equal(await app.locator("#three").isVisible(), true, "Alt selects a control label without navigating");
    // Text runs around nested markup remain separate, including clear and retype.
    const greeting = getHtmlContentTargets(source).find(target => target.text === "Hello ")!;
    for (const text of ["", "Welcome "]) {
      await command({ type: "canvas-html-content-patch", pagePath: "index.html", changes: [{ id: greeting.id, text }] });
      await app.locator("#three p").filter({ hasText: `${text}world!` }).waitFor();
      assert.equal(await app.locator("#three p strong").textContent(), "world");
    }
    await command({ type: "canvas-html-content-commit" });
    const savedAppearance = await appearance();
    await command({ type: "canvas-html-content-patch", pagePath: "index.html", changes: [{ id: third.id, text: "Discarded after save", styles: { color: "purple", fontSize: "44px" } }] });
    await app.getByRole("heading", { name: "Discarded after save", exact: true }).waitFor();
    await command({ type: "canvas-html-content-reset", pagePath: "index.html", ids: [third.id] });
    await app.getByRole("heading", { name: "Edited third heading", exact: true }).waitFor();
    assert.deepEqual(await appearance(), savedAppearance, "Reset after saving restores the saved baseline, not the original source");
    assert.equal(await input.inputValue(), "Keep this session");
    assert.equal(await inner.evaluate<string>("window.runtimeToken"), token);
    // Stored patches are replayed when real App navigation returns to this source file.
    await command({ type: "canvas-html-content-patch", pagePath: "index.html", changes: [{ id: third.id, text: "Draft across navigation", styles: { color: "purple" } }] });
    await app.getByRole("heading", { name: "Draft across navigation", exact: true }).waitFor();
    const detail = getHtmlContentTargets(document.files[1]!.content)[0]!;
    await command({ type: "canvas-html-content-patch", pagePath: "detail.html", changes: [{ id: detail.id, text: "Edited detail heading" }] });
    await app.getByRole("link", { name: "Details", exact: true }).click();
    await app.getByRole("heading", { name: "Edited detail heading", exact: true }).waitFor();
    await app.getByRole("link", { name: "Back to tabs", exact: true }).click();
    await app.getByRole("button", { name: "Third tab", exact: true }).click();
    await app.getByRole("heading", { name: "Draft across navigation", exact: true }).waitFor();
    await command({ type: "canvas-html-content-reset", pagePath: "index.html", ids: [third.id] });
    await app.getByRole("heading", { name: "Edited third heading", exact: true }).waitFor();
    const afterNavigation = await (await wrapper.locator("#canvas-html-app").elementHandle())!.contentFrame(); assert.ok(afterNavigation);
    assert.equal(await afterNavigation.evaluate<string>('getComputedStyle(document.querySelector("#three h1")).color'), "rgb(18, 52, 86)", "Navigation replays saved content before establishing the draft reset baseline");
    await command({ type: "canvas-html-content-patch", pagePath: "index.html", changes: [{ id: third.id, text: "Discarded from another page" }] });
    await app.getByRole("heading", { name: "Discarded from another page", exact: true }).waitFor();
    await app.getByRole("link", { name: "Details", exact: true }).click();
    await app.getByRole("heading", { name: "Edited detail heading", exact: true }).waitFor();
    await command({ type: "canvas-html-content-reset", pagePath: "index.html", ids: [third.id] });
    await app.getByRole("link", { name: "Back to tabs", exact: true }).click();
    await app.getByRole("button", { name: "Third tab", exact: true }).click();
    await app.getByRole("heading", { name: "Edited third heading", exact: true }).waitFor();
    // Runtime-replaced text is excluded rather than being written into an unrelated source range.
    const active = await (await wrapper.locator("#canvas-html-app").elementHandle())!.contentFrame(); assert.ok(active);
    await active.evaluate('document.querySelector("#three h1").textContent="Runtime replacement"');
    await page.waitForFunction(`!JSON.parse(document.body.dataset.contentState ?? "{}").ids?.includes(${JSON.stringify(third.id)})`);
    await command({ type: "canvas-html-content-patch", pagePath: "index.html", changes: [{ id: third.id, text: "Must not overwrite runtime text" }] });
    await active.evaluate("new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))");
    assert.equal(await app.locator("#three h1").textContent(), "Runtime replacement");
    assert.deepEqual(document, original); assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test("live content editing preserves selection on cleared or whitespace inline elements and reports computed styles", { timeout: 60_000 }, async () => {
  const source = `<!doctype html><html><head><style>body{font:16px Arial,sans-serif;text-align:center}.badge{font-weight:700;font-size:18px;color:rgb(22, 101, 52)}[hidden]{display:none!important}</style></head><body>
    <p><span id="badge" class="badge">Active</span> <a id="action" href="#go">Open</a></p>
    </body></html>`;
  const document: HtmlPrototypeDocument = {
    schemaVersion: 1, kind: "html", prototypeId: "live-inline", name: "Live inline", preset: "web", defaultViewport: { width: 900, height: 700 }, entrypoint: "index.html", createdAt: "2026-09-15", updatedAt: "2026-09-15",
    files: [{ path: "index.html", content: source }],
  };
  const channel = "live-inline-test";
  const rendered = renderHtmlPrototypeHtml(document, { runtimeChannel: channel, liveContentEditor: true });
  const executablePath = process.env["BROWSER_EXECUTABLE_PATH"] || undefined;
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
  try {
    const page = await browser.newPage(), errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.setContent('<!doctype html><html><body><iframe id="host" sandbox="allow-scripts allow-forms" style="width:900px;height:700px"></iframe></body></html>');
    await page.evaluate(`(() => {
      const frame = document.querySelector("#host");
      window.addEventListener("message", event => {
        if (event.source === frame.contentWindow && event.data?.channel === ${JSON.stringify(channel)} && event.data.type === "canvas-html-content-state") document.body.dataset.contentState = JSON.stringify(event.data);
      });
      frame.srcdoc = ${JSON.stringify(rendered)};
    })()`);
    const wrapper = page.frameLocator("#host"), app = wrapper.frameLocator("#canvas-html-app");
    await wrapper.locator('#canvas-html-app[data-canvas-html-ready="true"]').waitFor();
    const outer = await (await page.locator("#host").elementHandle())!.contentFrame(); assert.ok(outer);
    if (outer.childFrames().length === 0) await page.evaluate('document.querySelector("#host").srcdoc=document.querySelector("#host").srcdoc');
    const command = async (message: Record<string, unknown>) => page.evaluate(`document.querySelector("#host").contentWindow.postMessage(${JSON.stringify({ ...message, channel })},"*")`);
    const badge = getHtmlContentTargets(source).find(target => target.text === "Active")!;
    await command({ type: "canvas-html-edit-mode", enabled: true });
    await app.locator("html[data-canvas-live-editing]").waitFor();
    await app.locator("#badge").click();
    await page.waitForFunction(`JSON.parse(document.body.dataset.contentState ?? "{}").selectedId === ${JSON.stringify(badge.id)}`);
    const initialState = JSON.parse((await page.locator("body").getAttribute("data-content-state"))!);
    assert.equal(initialState.selectedElement?.fontWeight, "700");
    assert.equal(initialState.selectedElement?.fontSize, "18px");
    assert.equal(initialState.selectedElement?.color, "rgb(22, 101, 52)");
    assert.equal(initialState.selectedElement?.textAlign, "center");
    assert.deepEqual(initialState.computedStyles?.[badge.id], {
      fontWeight: "700",
      textAlign: "center",
      color: "rgb(22, 101, 52)",
      fontSize: "18px",
      backgroundColor: "rgba(0, 0, 0, 0)",
    });

    // Clearing inline <span> to empty string keeps selectedId, ids membership, and non-zero selection box.
    await command({ type: "canvas-html-content-patch", pagePath: "index.html", changes: [{ id: badge.id, text: "" }] });
    await page.waitForFunction(`JSON.parse(document.body.dataset.contentState ?? "{}").selectedElement?.text === ""`);
    const emptyState = JSON.parse((await page.locator("body").getAttribute("data-content-state"))!);
    assert.equal(emptyState.selectedId, badge.id, "Empty inline element stays selected mid-edit");
    assert.ok(emptyState.ids.includes(badge.id), "Empty selected inline element stays in editable ids");
    const box = await app.locator("#badge").boundingBox();
    assert.ok(box && box.width > 0 && box.height > 0, "Selected empty inline element renders a minimal clickable box");

    // Typing whitespace-only text also preserves selection.
    await command({ type: "canvas-html-content-patch", pagePath: "index.html", changes: [{ id: badge.id, text: "   " }] });
    await page.waitForFunction(`JSON.parse(document.body.dataset.contentState ?? "{}").selectedElement?.text === "   "`);
    const spaceState = JSON.parse((await page.locator("body").getAttribute("data-content-state"))!);
    assert.equal(spaceState.selectedId, badge.id, "Whitespace-only inline element stays selected");
    assert.ok(spaceState.ids.includes(badge.id));

    // Retyping non-empty text works without resetting.
    await command({ type: "canvas-html-content-patch", pagePath: "index.html", changes: [{ id: badge.id, text: "Restored badge" }] });
    await app.locator("#badge").filter({ hasText: "Restored badge" }).waitFor();

    // Hiding via display:none or visibility:hidden still drops editability.
    const inner = await (await wrapper.locator("#canvas-html-app").elementHandle())!.contentFrame(); assert.ok(inner);
    await inner.evaluate('document.querySelector("#badge").style.display = "none"');
    await page.waitForFunction(`JSON.parse(document.body.dataset.contentState ?? "{}").selectedId === undefined`);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
