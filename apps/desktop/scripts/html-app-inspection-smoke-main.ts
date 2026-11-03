import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { appendFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { app, BrowserWindow, session } from "electron";
import { renderHtmlPrototypeHtml, type HtmlPrototypeDocument } from "@societas/prototype-artifacts";
import { ElectronHtmlAppInspector } from "../src/main/electron-html-app-inspector.js";
import { blurSubmissionFixture, inputContrastFixture } from "../../../packages/browser-protocol/test/fixtures/html-form-review.js";

const output = process.argv[2]!;
const trace = (message: string) => appendFileSync(join(output, "steps.log"), `${new Date().toISOString()} ${message}\n`);
app.setPath("userData", join(output, "electron-user-data"));
app.on("window-all-closed", () => undefined);

async function run() {
  await app.whenReady();
  trace("Electron ready");
  await session.defaultSession.cookies.set({ url: "https://canvas-inspection.invalid", name: "host_secret", value: "smoke-only-host-secret" });
  const windows: Array<{ hidden: boolean; preload: unknown; node: boolean; sandbox: boolean; isolated: boolean; separateSession: boolean; persistent: boolean }> = [];
  const cookieChecks: Promise<void>[] = [];
  let shown = 0;
  app.on("browser-window-created", (_event, window) => {
    trace(`Created inspection window ${window.id}`);
    window.webContents.on("did-finish-load", () => trace(`Loaded inspection window ${window.id}`));
    window.webContents.on("render-process-gone", (_event, details) => trace(`Renderer ended: ${details.reason}`));
    const preferences = window.webContents.getLastWebPreferences();
    windows.push({ hidden: !window.isVisible(), preload: preferences.preload, node: preferences.nodeIntegration, sandbox: preferences.sandbox,
      isolated: preferences.contextIsolation, separateSession: window.webContents.session !== session.defaultSession, persistent: window.webContents.session.isPersistent() });
    cookieChecks.push(window.webContents.session.cookies.get({}).then(cookies => { assert.deepEqual(cookies, []); }));
    window.on("show", () => { shown++; });
  });
  const fixture: HtmlPrototypeDocument = { schemaVersion: 1, kind: "html", prototypeId: "desktop-inspection", name: "Desktop inspection", preset: "web", entrypoint: "index.html",
    defaultViewport: { width: 1280, height: 800 }, createdAt: "2026-09-14", updatedAt: "2026-09-14",
    files: [
      { path: "index.html", content: `<!doctype html><html lang="en"><head><title>Priorities</title><style>body{font:18px system-ui;margin:0;padding:36px;color:#183d33;background:#f8f8f2}form{display:grid;gap:14px;max-width:400px}input,button,a{font:inherit;padding:12px}h1{font-size:42px}a{display:block}</style></head><body><h1>Clear priorities</h1><form><label for="name">Your name</label><input id="name"><label for="owner">Owner</label><select id="owner" onchange="document.querySelector('#chosen').textContent=this.value"><option value="lin">Lin</option><option value="zhou">Zhou</option><option value="">Unassigned</option><option value="disabled" disabled>Unavailable</option><option value="hidden-css" style="display:none">Hidden</option><optgroup label="Hidden group" style="display:none"><option value="hidden-group">Hidden group</option></optgroup></select><p id="chosen">lin</p><button id="submit">Save priority</button></form><a id="navigate" href="detail.html">Open detail</a><script>
      let parentBlocked=false,storageBlocked=false;try{void parent.document.cookie}catch{parentBlocked=true}try{void localStorage.length}catch{storageBlocked=true}
      if(!parentBlocked||!storageBlocked||typeof require!=='undefined'||typeof process!=='undefined'||typeof window.canvasDesktop!=='undefined')throw Error('Desktop isolation failed');
      document.querySelector('form').onsubmit=event=>{event.preventDefault();if(!event.isTrusted)throw Error('Expected native trusted input');document.querySelector('h1').textContent='Saved for '+document.querySelector('#name').value+' / '+document.querySelector('#owner').value;};
      </script></body></html>` },
      { path: "detail.html", content: '<!doctype html><html lang="en"><head><title>Details</title></head><body><h1>Priority details</h1><p>The local flow completed.</p></body></html>' },
    ] };
  const canonical = JSON.stringify(fixture), inspector = new ElectronHtmlAppInspector();
  const input = (document: HtmlPrototypeDocument, width: number) => {
    const html = renderHtmlPrototypeHtml(document);
    return { inspectionId: `desktop-${width}`, html, htmlContentHash: `sha256:${createHash("sha256").update(html).digest("hex")}`, viewport: { width, height: width === 390 ? 844 : 800 } };
  };
  const reports = [];
  for (const width of [1280, 390]) {
    trace(`Inspect ${width}px`);
    const result = await inspector.inspect({ ...input(fixture, width), probes: [{ type: "fill", selector: "#name", value: "Canvas" }, { type: "select", selector: "#owner", value: "zhou", expect: { selector: "#chosen", state: "text", value: "zhou" } }, { type: "click", selector: "#submit", expect: { selector: "h1", state: "text", value: "Saved for Canvas / zhou" } }, { type: "select", selector: "#owner", value: "", expect: { selector: "#owner", state: "value", value: "" } }, { type: "press", selector: "#name", key: "Enter", expect: { selector: "h1", state: "text", value: "Saved for Canvas /" } }, { type: "click", selector: "#navigate" }] });
    trace(`Inspected ${width}px`);
    assert.equal(result.interactiveControls, 4);
    assert.deepEqual(result.findings.filter(finding => finding.severity === "error"), []);
    assert.ok(result.probes.every(probe => probe.status === "passed"));
    assert.equal(result.screenshots.length, result.probes.length + 1);
    assert.equal(result.screenshots.at(-1)!.label, "after-probes");
    assert.notEqual(result.screenshots[0]!.sha256, result.screenshots[1]!.sha256);
    for (const image of result.screenshots) await writeFile(join(output, `${width}-${image.label}.png`), Buffer.from(image.base64, "base64"));
    reports.push({ width, probes: result.probes, screenshots: result.screenshots.map(({ label, width, height, sha256 }) => ({ label, width, height, sha256 })) });
    assert.equal(BrowserWindow.getAllWindows().length, 0);
  }
  const invalidOption = await inspector.inspect({ ...input(fixture, 390), probes: ["disabled", "hidden-css", "hidden-group"].map(value => ({ type: "select", selector: "#owner", value })) });
  assert.deepEqual(invalidOption.probes.map(probe => probe.status), ["failed", "failed", "failed"]);
  assert.ok(invalidOption.findings.some(finding => finding.code === "interaction_failed"));
  const formFixture = (content: string) => ({ ...fixture, files: [{ path: "index.html", content }] });
  const pointer = await inspector.inspect({ ...input(formFixture(blurSubmissionFixture), 390), probes: [
    { type: "fill", selector: "#email", value: "invalid-email" },
    { type: "click", selector: "#submit", expect: { selector: "#result", state: "text", value: "down-before-blur" } },
    { type: "click", selector: "#submit", expect: { selector: '#email[aria-invalid="true"]:focus', state: "visible" } },
  ] });
  await writeFile(join(output, "form-pointer.json"), JSON.stringify({ probes: pointer.probes, findings: pointer.findings }, null, 2));
  for (const image of pointer.screenshots) await writeFile(join(output, `form-pointer-${image.label}.png`), Buffer.from(image.base64, "base64"));
  assert.deepEqual(pointer.probes.map(probe => probe.status), ["passed", "failed", "passed"], "Inspection must expose the first lost pointer submission even if a second click recovers.");
  assert.equal(pointer.probes[1]!.failureCode, undefined);
  assert.ok(pointer.findings.some(finding => finding.code === "interaction_failed"));
  const contrast = await inspector.inspect(input(formFixture(inputContrastFixture), 390));
  const inputFindings = contrast.findings.filter(finding => finding.code === "low_input_contrast");
  await writeFile(join(output, "form-contrast.json"), JSON.stringify(contrast.findings, null, 2));
  assert.deepEqual(inputFindings.map(finding => finding.selector).sort(), ["#low-placeholder", "#low-value", "#low-area", "#painted", "#transparent"].sort());
  assert.ok(inputFindings.every(finding => finding.severity === "error"));
  let networkRequests = 0;
  const network = createServer((_request, response) => { networkRequests++; response.end("unexpected"); });
  await new Promise<void>(resolve => network.listen(0, "127.0.0.1", resolve));
  const address = network.address(); assert.ok(address && typeof address === "object");
  const external = `http://127.0.0.1:${address.port}/host-secret`;
  const hostile = { ...fixture, files: [{ path: "index.html", content: `<!doctype html><html lang="en"><head><title>Blocked requests</title></head><body><h1>Network boundary</h1><script>const request=new XMLHttpRequest();request.open('GET',${JSON.stringify(external)});try{request.send()}catch{};window.open(${JSON.stringify(external)});</script></body></html>` }] };
  try {
    const blocked = await inspector.inspect(input(hostile, 390));
    assert.ok(blocked.findings.some(finding => finding.code === "runtime_error"));
    assert.equal(networkRequests, 0);
  } finally { await new Promise<void>(resolve => network.close(() => resolve())); }
  const controller = new AbortController();
  const cancelling = inspector.inspect({ ...input(fixture, 1280), signal: controller.signal });
  await delay(30); controller.abort(new Error("Smoke inspection cancelled"));
  await assert.rejects(cancelling, /Smoke inspection cancelled/u);
  assert.equal(BrowserWindow.getAllWindows().length, 0);
  await cookieChecks.reduce((previous, check) => previous.then(() => check), Promise.resolve());
  assert.ok(windows.every(window => window.hidden && !window.preload && !window.node && window.sandbox && window.isolated && window.separateSession && !window.persistent));
  assert.equal(shown, 0);
  assert.equal(JSON.stringify(fixture), canonical);
  const secret = await session.defaultSession.cookies.get({ name: "host_secret" }); assert.equal(secret[0]?.value, "smoke-only-host-secret");
  return { status: "passed", electron: process.versions.electron, renderer: "canvas-electron-inspector@1", reports,
    firstPointerFailureRetained: true, inputContrastFindings: inputFindings.length,
    isolatedWindows: windows.length, visibleWindows: shown, networkRequests, cancellationClosedWindow: true, canonicalSourcePreserved: true, defaultSessionPreserved: true };
}

void run().then(async result => {
  await mkdir(output, { recursive: true }); await writeFile(join(output, "result.json"), JSON.stringify(result, null, 2)); app.exit(0);
}, async error => {
  await mkdir(output, { recursive: true }); await writeFile(join(output, "result.json"), JSON.stringify({ status: "failed", error: error instanceof Error ? error.stack : String(error) }, null, 2)); app.exit(1);
});
