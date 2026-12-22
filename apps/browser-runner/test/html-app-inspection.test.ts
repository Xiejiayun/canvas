import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import test from "node:test";

import { parseHtmlAppInspection, type HtmlAppInspectionRequest } from "@societas/browser-protocol";
import { blurSubmissionFixture, inputContrastFixture } from "../../../packages/browser-protocol/test/fixtures/html-form-review.js";

import { renderHtmlPrototypeHtml, type HtmlPrototypeDocument } from "../../../packages/prototype-artifacts/src/index.js";
import { FirefoxUiRenderer } from "../src/firefox-ui-renderer.js";
import { PlaywrightUiRenderer } from "../src/ui-renderer.js";

function request(content: string, width = 390, files: HtmlPrototypeDocument["files"] = []): HtmlAppInspectionRequest {
  const document: HtmlPrototypeDocument = { schemaVersion: 1, kind: "html", prototypeId: "inspection", name: "Inspection fixture", preset: "web",
    entrypoint: "index.html", defaultViewport: { width, height: 844 }, createdAt: "2026-09-14T00:00:00.000Z", updatedAt: "2026-09-14T00:00:00.000Z",
    files: [{ path: "index.html", content }, ...files] };
  const html = Buffer.from(renderHtmlPrototypeHtml(document));
  return { schemaVersion: 1, inspectionId: "inspection-1", htmlBase64: html.toString("base64"), htmlBytes: html.length,
    htmlContentHash: `sha256:${createHash("sha256").update(html).digest("hex")}`, viewport: { width, height: 844 }, probes: [], maxOutputBytes: 5_000_000 };
}

const fixture = `<!doctype html><html lang="en"><head><title>Appointment</title><style>
*{box-sizing:border-box}body{margin:0;padding:24px;background:white;color:#172033;font:16px Arial,sans-serif}button,input{padding:14px;display:block;font:inherit}button{background:#172033;color:white;border:0;margin:16px 0}#overflow{width:600px;height:4px;background:#ccc}#result{font-size:28px}
</style></head><body><h1>Book an appointment</h1><label for="customer">Customer</label><input id="customer"><button id="book">Book</button><p id="result">Choose a time</p><div id="overflow"></div><button id="unnamed"></button><img alt="Broken fixture" src="data:image/png;base64,AA=="><script>
document.getElementById('book').addEventListener('click',()=>{document.getElementById('result').textContent='Appointment prepared for '+document.getElementById('customer').value;document.body.style.background='#d1fae5'});
if(parent===window)throw Error('Inspection removed the App sandbox');
let isolated=false;try{parent.document.body}catch{isolated=true}if(!isolated)throw Error('Inspection allowed parent access');
try{localStorage.setItem('escape','1');throw Error('Inspection allowed storage access')}catch(error){if(error.message==='Inspection allowed storage access')throw error}
</script></body></html>`;

for (const engine of ["chromium", "firefox"] as const) {
  test(`${engine} checks painted input values and placeholders without reporting hidden or uncertain text`, {
    skip: engine === "firefox" && process.platform !== "linux" ? "Firefox sandbox verification requires Linux /proc." : false,
    timeout: 60_000,
  }, async () => {
    const renderer = engine === "firefox" ? new FirefoxUiRenderer({ maximumConcurrentRenders: 1 }) : new PlaywrightUiRenderer({ maximumConcurrentRenders: 1 });
    try {
      const initial = await renderer.inspect(request(inputContrastFixture));
      assert.deepEqual(initial.findings.filter(finding => finding.code === "low_input_contrast").map(finding => finding.selector).sort(),
        ["#low-placeholder", "#low-value", "#low-area", "#painted", "#transparent"].sort());
      const result = await renderer.inspect({ ...request(inputContrastFixture), probes: [
        { type: "fill", selector: "#low-placeholder", value: "Readable" },
        { type: "fill", selector: "#live", value: "private-live" },
      ] });
      const findings = result.findings.filter(finding => finding.code === "low_input_contrast");
      assert.deepEqual(findings.map(finding => finding.selector).sort(),
        ["#low-placeholder", "#low-value", "#low-area", "#painted", "#transparent", "#live"].sort());
      assert.ok(findings.every(finding => finding.severity === "error"));
      assert.ok(findings.some(finding => finding.selector === "#low-placeholder" && /4\.30:1.*4\.5:1/.test(finding.message)));
      assert.ok(!findings.some(finding => finding.selector === "#low-placeholder" && !finding.message.startsWith("[initial]")), "A filled field no longer paints its placeholder.");
      assert.ok(findings.some(finding => finding.selector === "#live" && finding.message.startsWith("[after-probes]")), "Newly entered values are inspected after the action.");
      assert.ok(!JSON.stringify(result.findings).includes("private-"), "Findings must not copy field values.");
    } finally { await renderer.close(); }
  });

  test(`${engine} preserves blur during the first pointer submission and retains its failure after recovery`, {
    skip: engine === "firefox" && process.platform !== "linux" ? "Firefox sandbox verification requires Linux /proc." : false,
    timeout: 60_000,
  }, async () => {
    const renderer = engine === "firefox" ? new FirefoxUiRenderer({ maximumConcurrentRenders: 1 }) : new PlaywrightUiRenderer({ maximumConcurrentRenders: 1 });
    try {
      const result = await renderer.inspect({ ...request(blurSubmissionFixture), probes: [
        { type: "fill", selector: "#email", value: "invalid-email" },
        { type: "click", selector: "#submit", expect: { selector: "#result", state: "text", value: "down-before-blur" } },
        { type: "click", selector: "#submit", expect: { selector: '#email[aria-invalid="true"]:focus', state: "visible" } },
      ] });
      assert.deepEqual(result.probes.map(probe => probe.status), ["passed", "failed", "passed"]);
      assert.equal(result.probes[1]!.failureCode, undefined, "The lost first click is a real App failure.");
      assert.ok(result.findings.some(finding => finding.code === "interaction_failed"));
      assert.equal(result.screenshots.length, 4);
    } finally { await renderer.close(); }
  });

  test(`${engine} cannot select options hidden by CSS or their option group`, {
    skip: engine === "firefox" && process.platform !== "linux" ? "Firefox sandbox verification requires Linux /proc." : false,
    timeout: 60_000,
  }, async () => {
    const renderer = engine === "firefox" ? new FirefoxUiRenderer({ maximumConcurrentRenders: 1 }) : new PlaywrightUiRenderer({ maximumConcurrentRenders: 1 });
    const source = `<!doctype html><html lang="en"><head><title>Available owners</title><style>.unavailable{display:none}</style></head><body>
      <label for="owner">Owner</label><select id="owner" oninput="document.getElementById('events').textContent=Number(document.getElementById('events').textContent)+1">
      <option value="lin">Lin</option><option class="unavailable" value="css-hidden">Hidden option</option>
      <optgroup class="unavailable" label="Unavailable group"><option value="group-hidden">Hidden group</option></optgroup><option value="zhou">Zhou</option></select>
      <p id="events">0</p><p id="saved">Not saved</p><button id="save" onclick="document.getElementById('saved').textContent=document.getElementById('owner').value+' / '+document.getElementById('events').textContent">Save</button></body></html>`;
    try {
      const keyboard = await renderer.inspect({ ...request(source), probes: [{ type: "press", selector: "#owner", key: "ArrowDown", expect: { selector: "#owner", state: "value", value: "zhou" } }] });
      assert.equal(keyboard.probes[0]!.status, "passed", "Native keyboard selection skips the hidden options.");
      const attempted = await renderer.inspect({ ...request(source), probes: [
        { type: "select", selector: "#owner", value: "css-hidden" },
        { type: "select", selector: "#owner", value: "group-hidden" },
        { type: "click", selector: "#save", expect: { selector: "#saved", state: "text", value: "lin / 0" } },
      ] });
      assert.deepEqual(attempted.probes.map(probe => probe.status), ["failed", "failed", "passed"], "Rejected hidden options must not change the selected owner or emit input events.");
    } finally { await renderer.close(); }
  });

  test(`${engine} selects a native option by value, dispatches change and verifies the saved owner`, {
    skip: engine === "firefox" && process.platform !== "linux" ? "Firefox sandbox verification requires Linux /proc." : false,
    timeout: 60_000,
  }, async () => {
    const renderer = engine === "firefox" ? new FirefoxUiRenderer({ maximumConcurrentRenders: 1 }) : new PlaywrightUiRenderer({ maximumConcurrentRenders: 1 });
    const source = '<!doctype html><html lang="en"><head><title>Assign task</title></head><body><form onsubmit="event.preventDefault();document.getElementById(\'saved\').textContent=document.getElementById(\'owner\').value"><label for="owner">Owner</label><select id="owner" oninput="document.getElementById(\'inputEvent\').textContent=this.value" onchange="document.getElementById(\'chosen\').textContent=this.value"><option value="lin">Lin</option><option value="zhou">Zhou</option><option value="">Unassigned</option><option value="disabled" disabled>Disabled</option><optgroup label="Unavailable" disabled><option value="group">Group</option></optgroup><option value="hidden" hidden>Hidden</option></select><button id="save">Save</button></form><p id="chosen">lin</p><p id="inputEvent">lin</p><p id="saved">Not saved</p><select id="multiple" multiple aria-label="Multiple"><option value="lin">Lin</option></select><select id="disabled" disabled aria-label="Disabled"><option value="lin">Lin</option></select></body></html>';
    try {
      const selected = await renderer.inspect({ ...request(source), probes: [
        { type: "select", selector: "#owner", value: "zhou", expect: { selector: "#chosen", state: "text", value: "zhou" } },
        { type: "click", selector: "#save", expect: { selector: "#saved", state: "text", value: "zhou" } },
        { type: "select", selector: "#owner", value: "", expect: { selector: "#inputEvent", state: "text", value: "" } },
        { type: "press", selector: "#save", key: "Enter", expect: { selector: "#saved", state: "text", value: "" } },
      ] });
      assert.deepEqual(selected.probes.map(probe => probe.status), Array(4).fill("passed"), JSON.stringify(selected.probes));
      assert.deepEqual(selected.findings.filter(finding => finding.severity === "error"), []);
      const invalid = await renderer.inspect({ ...request(source), probes: [
        ...["Zhou", "missing", "disabled", "group", "hidden"].map(value => ({ type: "select" as const, selector: "#owner", value })),
        ...["#multiple", "#disabled", "#save"].map(selector => ({ type: "select" as const, selector, value: "lin" })),
      ] });
      assert.ok(invalid.probes.every(probe => probe.status === "failed"));
      assert.ok(invalid.findings.some(finding => finding.code === "interaction_failed"));
    } finally { await renderer.close(); }
  });

  test(`${engine} verifies real prototype outcomes and rejects dead actions or already-satisfied expectations`, {
    skip: engine === "firefox" && process.platform !== "linux" ? "Firefox sandbox verification requires Linux /proc." : false,
    timeout: 120_000,
  }, async () => {
    const renderer = engine === "firefox" ? new FirefoxUiRenderer({ maximumConcurrentRenders: 1 }) : new PlaywrightUiRenderer({ maximumConcurrentRenders: 1 });
    const source = (working: boolean) => `<!doctype html><html lang="en"><head><title>Ledger</title><style>body{font:16px Arial;padding:20px}button,input{font:inherit;padding:12px}</style></head><body><h1>Ledger</h1><button id="privacy" onclick="this.textContent='Hidden'">Hide balance</button><button id="add">Add entry</button><form id="entry" hidden><label for="amount">Amount</label><input id="amount"><button id="save">Save entry</button></form><p>Total: <span id="total">0</span></p><ul id="entries"></ul><script>${working ? `document.getElementById('add').onclick=()=>document.getElementById('entry').hidden=false;document.getElementById('entry').onsubmit=event=>{event.preventDefault();const amount=document.getElementById('amount').value;document.getElementById('total').textContent=amount;const row=document.createElement('li');row.textContent=amount;document.getElementById('entries').append(row);document.getElementById('entry').hidden=true;};` : ""}</script></body></html>`;
    try {
      const dead = await renderer.inspect({ ...request(source(false)), probes: [{ type: "click", selector: "#add", expect: { selector: "#entry", state: "visible" } }] });
      assert.equal(dead.probes[0]!.status, "failed");
      assert.equal(dead.probes[0]!.failureCode, undefined, "A dispatched action that fails its outcome remains an App failure.");
      assert.match(dead.probes[0]!.message!, /did not produce the expected/);
      const cosmetic = await renderer.inspect({ ...request(source(false)), probes: [{ type: "click", selector: "#privacy", expect: { selector: "#entry", state: "visible" } }] });
      assert.equal(cosmetic.probes[0]!.status, "failed", "A privacy response cannot satisfy the expected primary flow.");
      const saved = await renderer.inspect({ ...request(source(true)), probes: [
        { type: "click", selector: "#add", expect: { selector: "#entry", state: "visible" } },
        { type: "fill", selector: "#amount", value: "25", expect: { selector: "#amount", state: "value", value: "25" } },
        { type: "press", selector: "#save", key: "Enter", expect: { selector: "#total", state: "text", value: "25" } },
      ] });
      assert.deepEqual(saved.probes.map(probe => probe.status), ["passed", "passed", "passed"], JSON.stringify(saved.probes));
      assert.deepEqual(saved.probes[2]!.expect, { selector: "#total", state: "text", value: "25" });
      assert.ok(!saved.findings.some(finding => finding.severity === "error"), JSON.stringify(saved.findings));
      const closed = await renderer.inspect({ ...request(source(true)), probes: [
        { type: "click", selector: "#add", expect: { selector: "#entry", state: "visible" } },
        { type: "fill", selector: "#amount", value: "25" },
        { type: "click", selector: "#save", expect: { selector: "#entry", state: "hidden" } },
      ] });
      assert.equal(closed.probes[2]!.status, "passed");
      const openedLater = await renderer.inspect({ ...request(source(true).replace("document.getElementById('entry').hidden=false", "setTimeout(()=>document.getElementById('entry').hidden=false,120)")),
        probes: [{ type: "click", selector: "#add", expect: { selector: "#entry", state: "visible" } }] });
      assert.equal(openedLater.probes[0]!.status, "passed", "Outcome checks wait for a bounded asynchronous state transition.");
      const preSatisfied = await renderer.inspect({ ...request(source(false)), probes: [{ type: "click", selector: "#add", expect: { selector: "#total", state: "text", value: "0" } }] });
      assert.equal(preSatisfied.probes[0]!.status, "failed");
      assert.equal(preSatisfied.probes[0]!.failureCode, "invalid_expectation");
      assert.ok(preSatisfied.findings.some(finding => finding.code === "interaction_expectation_invalid" && finding.severity === "warning"));
      assert.match(preSatisfied.probes[0]!.message!, /already satisfied before/);
    } finally { await renderer.close(); }
  });

  test(`${engine} inspects rendered mobile/desktop DOM and executes interactions inside the opaque App`, {
    skip: engine === "firefox" && process.platform !== "linux" ? "Firefox sandbox verification requires Linux /proc." : false,
    timeout: 120_000,
  }, async () => {
    const renderer = engine === "firefox" ? new FirefoxUiRenderer({ maximumConcurrentRenders: 1 }) : new PlaywrightUiRenderer({ maximumConcurrentRenders: 1 });
    try {
      const mobile = await renderer.inspect({ ...request(fixture), probes: [{ type: "fill", selector: "#customer", value: "Alex" }, { type: "click", selector: "#book" }, { type: "press", selector: "#book", key: "Enter" }] });
      assert.deepEqual(mobile.screenshots.map(image => image.label), ["initial", "after-probe-1", "after-probe-2", "after-probes"]);
      assert.notEqual(mobile.screenshots[0]!.sha256, mobile.screenshots.at(-1)!.sha256, "A real interaction must change the rendered screen.");
      assert.ok(mobile.screenshots.every(image => image.width === 390 && image.height === 844));
      assert.deepEqual(mobile.probes.map(probe => probe.status), ["passed", "passed", "passed"]);
      assert.equal(mobile.interactiveControls, 3);
      for (const code of ["horizontal_overflow", "missing_image", "missing_accessible_name"]) assert.ok(mobile.findings.some(finding => finding.code === code), code);
      assert.ok(!mobile.findings.some(finding => finding.code === "runtime_error"), JSON.stringify(mobile.findings));
      const desktop = await renderer.inspect(request(fixture, 1280));
      assert.equal(desktop.screenshots[0]!.width, 1280);
      assert.ok(!desktop.findings.some(finding => finding.code === "horizontal_overflow"));
      const failed = await renderer.inspect({ ...request(fixture), probes: [{ type: "click", selector: "#absent" }] });
      assert.equal(failed.probes[0]!.status, "failed");
      assert.ok(failed.findings.some(finding => finding.code === "interaction_failed"));
      const navigation = await renderer.inspect({ ...request('<!doctype html><html lang="en"><head><title>First page</title></head><body><h1>First page</h1><a id="next" href="second.html">Continue</a></body></html>', 390,
        [{ path: "second.html", content: '<!doctype html><html lang="en"><head><title>Second page</title></head><body><h1>Second page</h1><button id="finish" onclick="document.body.style.background=\'pink\'">Finish</button></body></html>' }]),
        probes: [{ type: "click", selector: "#next" }, { type: "click", selector: "#finish" }] });
      assert.deepEqual(navigation.probes.map(probe => probe.status), ["passed", "passed"], JSON.stringify(navigation));
      assert.deepEqual(navigation.screenshots.map(image => image.label), ["initial", "after-probe-1", "after-probes"]);
      assert.notEqual(navigation.screenshots[0]!.sha256, navigation.screenshots[1]!.sha256);
      const controls = await renderer.inspect({ ...request('<!doctype html><html lang="en"><head><title>Control visibility</title></head><body><button disabled>Disabled</button><button aria-disabled="true">Unavailable</button><button hidden>Hidden</button><button id="done" onclick="this.remove()">Finish</button></body></html>'), probes: [{ type: "click", selector: "#done" }] });
      assert.equal(controls.interactiveControls, 1, "A disappearing action still needs its initial interaction evidence; hidden and disabled controls do not count.");
      const staticPage = await renderer.inspect(request('<!doctype html><html lang="en"><head><title>Article</title></head><body><h1>An article</h1><p>Read this content.</p></body></html>'));
      assert.equal(staticPage.interactiveControls, 0, "A genuinely static page does not require a meaningless action.");
      const transient = await renderer.inspect({ ...request('<!doctype html><html lang="en"><head><title>Temporary view</title></head><body><button id="start" onclick="document.getElementById(\'view\').style.width=\'600px\'">Start</button><button id="finish" onclick="document.getElementById(\'view\').style.width=\'auto\'">Finish</button><p id="view" style="background:lightblue">Practice transcript</p></body></html>'),
        probes: [{ type: "click", selector: "#start" }, { type: "click", selector: "#finish" }] });
      assert.ok(transient.findings.some(finding => finding.code === "horizontal_overflow" && finding.message.startsWith("[after-probe-1]")), "A temporary broken screen must remain visible in the review even after navigation clears it.");
      assert.notEqual(transient.screenshots[1]!.sha256, transient.screenshots[0]!.sha256);
      assert.notEqual(transient.screenshots[1]!.sha256, transient.screenshots[2]!.sha256);
    } finally { await renderer.close(); }
  });

  test(`${engine} reports script failures and blocks external network during App inspection`, {
    skip: engine === "firefox" && process.platform !== "linux" ? "Firefox sandbox verification requires Linux /proc." : false,
    timeout: 60_000,
  }, async () => {
    let requests = 0;
    const server = createServer((_request, response) => { requests += 1; response.end("forbidden"); });
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const renderer = engine === "firefox" ? new FirefoxUiRenderer({ maximumConcurrentRenders: 1 }) : new PlaywrightUiRenderer({ maximumConcurrentRenders: 1 });
    try {
      const source = `<!doctype html><html lang="en"><head><title>Failure</title></head><body><h1>Runtime check</h1><script>const host=['http:', '', '127.0.0.1:${address.port}'].join('/');fetch(host).catch(()=>{});setTimeout(()=>{throw Error('fixture-runtime-failure')},0)</script></body></html>`;
      const result = await renderer.inspect(request(source));
      assert.ok(result.findings.some(finding => finding.code === "runtime_error" && finding.message.includes("fixture-runtime-failure")), JSON.stringify(result.findings));
      assert.equal(requests, 0, "Inspection must never reach the listening network endpoint.");
    } finally { await renderer.close(); await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
  });
}

for (const engine of ["chromium", "firefox"] as const) test(`${engine} inspection scales real captured pixels to retain every interaction within its total image budget`, {
  timeout: 90_000, skip: engine === "firefox" && process.platform !== "linux" ? "Firefox sandbox verification requires Linux /proc." : false,
}, async () => {
  const renderer = engine === "firefox" ? new FirefoxUiRenderer({ maximumConcurrentRenders: 1 }) : new PlaywrightUiRenderer({ maximumConcurrentRenders: 1 });
  try {
    const input = request('<!doctype html><html lang="en"><head><title>Dense image</title></head><body><button id="next" onclick="this.textContent=Number(this.textContent)+1">0</button><canvas id="photo" width="1000" height="650"></canvas><script>const context=document.getElementById("photo").getContext("2d");const pixels=context.createImageData(1000,650);let seed=12345;for(let i=0;i<pixels.data.length;i+=4){seed=(seed*1664525+1013904223)>>>0;pixels.data[i]=seed&255;pixels.data[i+1]=(seed>>>8)&255;pixels.data[i+2]=(seed>>>16)&255;pixels.data[i+3]=255}context.putImageData(pixels,0,0)</script></body></html>',1280);
    const result = await renderer.inspect({ ...input, maxOutputBytes: 1_000_000, probes: [{ type: "click", selector: "#next" }, { type: "click", selector: "#next" }] });
    assert.equal(result.screenshots.length, 3);
    assert.ok(result.screenshots.reduce((total, image) => total + image.bytes, 0) <= 1_000_000);
    assert.ok(result.screenshots.every(image => image.width < input.viewport.width && image.height < input.viewport.height));
    assert.deepEqual(result.viewport, input.viewport, "The layout viewport stays independent of screenshot scaling.");

    const viewport = { width: 900, height: 914 };
    const perFrameBudget = Math.floor(8_000_000 / 9);
    const scaled = parseHtmlAppInspection(await renderer.inspect({ ...input, viewport, maxOutputBytes: perFrameBudget }));
    assert.deepEqual(scaled.viewport, viewport);
    assert.ok(scaled.screenshots[0]!.width < viewport.width * .75, "The dense fixture must require multiple resize steps.");
    assert.ok(scaled.screenshots[0]!.bytes <= perFrameBudget);
  } finally { await renderer.close(); }
});

test("Chromium inspection cancellation releases its render slot for the next App", { timeout: 20_000 }, async () => {
  const renderer = new PlaywrightUiRenderer({ maximumConcurrentRenders: 1 });
  try {
    await renderer.inspect(request(fixture));
    const controller = new AbortController();
    const pending = renderer.inspect(request('<!doctype html><html lang="en"><head><title>Pending App</title></head><body><h1>Pending</h1><script>Object.defineProperty(document,"fonts",{value:{ready:new Promise(()=>{})}})</script></body></html>'), controller.signal);
    const timer = setTimeout(() => controller.abort(), 250);
    try { await assert.rejects(pending); } finally { clearTimeout(timer); }
    const recovered = await renderer.inspect(request(fixture));
    assert.equal(recovered.screenshots.length, 1);
  } finally { await renderer.close(); }
});

test("HTML inspection rejects source drift and cancellation before browser allocation", async () => {
  for (const Renderer of [PlaywrightUiRenderer, FirefoxUiRenderer]) {
    const renderer = new Renderer({ maximumConcurrentRenders: 1 });
    try {
      await assert.rejects(renderer.inspect({ ...request(fixture), htmlContentHash: `sha256:${"a".repeat(64)}` }), /digest/u);
      await assert.rejects(renderer.inspect(request(fixture), AbortSignal.abort()), /abort/u);
    } finally { await renderer.close(); }
  }
});

test("inspection catches mobile controls and text covered by a persistent bottom dock", async () => {
  const renderer = new PlaywrightUiRenderer({ maximumConcurrentRenders: 1 });
  try {
    const result = await renderer.inspect(request('<!doctype html><html lang="en"><head><title>Mobile practice</title><style>body{margin:0;font:16px Arial;color:#111;background:white}#transcript{position:absolute;bottom:65px;left:20px;margin:0;height:20px}#primary{position:absolute;bottom:15px;left:20px;width:200px;height:44px}nav{position:fixed;z-index:10;bottom:0;left:0;right:0;height:100px;background:white}</style></head><body><h1>Practice</h1><p id="transcript">Your useful practice transcript</p><button id="primary">Finish practice</button><nav aria-label="Main">Navigation</nav></body></html>'));
    assert.ok(result.findings.some(finding => finding.code === "obscured_control" && finding.selector === "#primary"));
    assert.ok(result.findings.some(finding => finding.code === "obscured_text" && finding.selector === "#transcript"));
  } finally { await renderer.close(); }
});

test("inspection classifies post-action ambiguous expect.selector (0 -> 2+ matches) as invalid_expectation warning", { timeout: 60_000 }, async () => {
  const renderer = new PlaywrightUiRenderer({ maximumConcurrentRenders: 1 });
  try {
    const result = await renderer.inspect({
      ...request('<!doctype html><html lang="en"><head><title>Ambiguous post-action</title></head><body><button id="add" onclick="document.body.insertAdjacentHTML(\'beforeend\',\'<p class=item>One</p><p class=item>Two</p>\')">Add items</button></body></html>'),
      probes: [{ type: "click", selector: "#add", expect: { selector: ".item", state: "visible" } }],
    });
    assert.equal(result.probes[0]!.status, "failed");
    assert.equal(result.probes[0]!.failureCode, "invalid_expectation");
    assert.ok(result.findings.some(f => f.code === "interaction_expectation_invalid" && f.severity === "warning"));
    assert.ok(!result.findings.some(f => f.code === "interaction_failed"));
  } finally { await renderer.close(); }
});
