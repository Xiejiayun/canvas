import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { inflateSync } from "node:zlib";
import { pathToFileURL } from "node:url";
import { PDFDocument } from "pdf-lib";

assert.equal(process.env.BROWSER_RUNNER_UI_ENGINE, "firefox", "The packaged production UI engine must select Firefox.");
assert.equal(process.env.BROWSER_RUNNER_NATIVE_ENGINE, "firefox", "The packaged production native engine must select Firefox explicitly.");
const directory = await mkdtemp(join(tmpdir(), "canvas-ui-smoke-"));
const token = randomUUID();
const tokenFile = join(directory, "token");
await writeFile(tokenFile, token, { mode: 0o600 });
const server = spawn(process.execPath, ["dist/index.js"], { stdio: "ignore", env: { ...process.env, BROWSER_RUNNER_TOKEN_FILE: tokenFile, HOST: "127.0.0.1", PORT: "3200", NODE_ENV: "production" } });
const closed = new Promise((resolve) => server.once("close", resolve));
const hash = (bytes) => `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
let outbound = 0;
const tripwire = createServer((request, response) => { outbound++; response.end("External resource must never be fetched"); });
tripwire.on("upgrade", (_request, socket) => { outbound++; socket.destroy(); });
await new Promise((resolve) => tripwire.listen(0, "127.0.0.1", resolve));
const tripwireUrl = `http://127.0.0.1:${tripwire.address().port}`;
const fontPath = "/usr/share/fonts/truetype/liberation/LiberationMono-Regular.ttf";
assert.ok(fontPath.startsWith("/usr/share/fonts/"));
const fontBytes = await readFile(fontPath);
assert.ok(fontBytes.length < 1_000_000, "The embedded-font smoke fixture must fit the render input budget.");
const font = fontBytes.toString("base64");
const image = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><rect width="20" height="20" fill="red"/></svg>')}`;
const fileImage = join(directory, "file-image.svg");
await writeFile(fileImage, '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><rect width="20" height="20" fill="lime"/></svg>');
const html = `<!doctype html><html><head><style>
@font-face{font-family:SmokeEmbedded;src:url(data:font/ttf;base64,${font})}
*{box-sizing:border-box}html,body{margin:0;background:#eef1f7;font-family:SmokeEmbedded,Arial,sans-serif}.canvas-render-document{display:grid;width:max-content;gap:24px;padding:24px}.canvas-render-page{position:relative;overflow:hidden;width:480px;height:320px;background:#fff}.canvas-render-page:last-child{width:601px;height:361px}.card{position:absolute;inset:32px;border-radius:18px;background:#e4e7ff;padding:32px;color:#28324a}h1{margin:0 0 12px;font-size:28px}p{margin:0;font-size:16px}.probe{position:absolute;width:20px;height:20px;right:0;top:0}
</style></head><body><main class="canvas-render-document"><section class="canvas-render-page"><div class="card"><h1>Dashboard</h1><p>Operational overview</p><img class="probe" src="${image}"></div></section><section class="canvas-render-page"><div class="card"><h1>Projects</h1><p>Durable workstreams</p></div></section></main><img width="1" height="1" src="${tripwireUrl}/image" onerror="new WebSocket('${tripwireUrl.replace('http:', 'ws:')}/socket')"><img width="1" height="1" src="file://${fileImage}"></body></html>`;
function request(source, format, options = {}) { const bytes = Buffer.from(source); return { schemaVersion: 1, renderId: `packaged-ui-${format}`, format, htmlBase64: bytes.toString("base64"), htmlBytes: bytes.length, htmlSha256: hash(bytes), pageCount: 2, viewportWidth: 649, maxOutputBytes: 5_000_000, ...options }; }
async function render(source, format, expectedStatus = 200, signal = AbortSignal.timeout(65_000), options = {}) {
  const input = request(source, format, options);
  const response = await fetch("http://127.0.0.1:3200/v1/ui-renders", { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(input), signal });
  const body = await response.json();
  assert.equal(response.status, expectedStatus, JSON.stringify(body));
  if (expectedStatus !== 200) return;
  const bytes = Buffer.from(body.base64, "base64");
  assert.equal(body.rendererVersion, "canvas-firefox-bidi-renderer@1");
  assert.equal(body.htmlSha256, input.htmlSha256); assert.equal(body.renderId, input.renderId); assert.equal(body.pageCount, input.pageCount);
  assert.equal(body.bytes, bytes.length); assert.equal(body.sha256, hash(bytes));
  return bytes;
}
// Inspect an actual lower-page pixel: dimensions alone would miss blank iframe screenshot tails.
function pngPixel(bytes, x, y) {
  const width = bytes.readUInt32BE(16), height = bytes.readUInt32BE(20);
  assert.ok(x >= 0 && x < width && y >= 0 && y < height);
  assert.equal(bytes[24], 8, "Browser screenshots must use eight-bit PNG channels.");
  assert.ok(bytes[25] === 2 || bytes[25] === 6, "Browser screenshots must use RGB or RGBA PNG colors.");
  assert.equal(bytes[28], 0, "Browser screenshots must be non-interlaced.");
  const channels = bytes[25] === 6 ? 4 : 3, chunks = [];
  for (let offset = 8; offset + 12 <= bytes.length;) {
    const length = bytes.readUInt32BE(offset);
    if (bytes.toString("ascii", offset + 4, offset + 8) === "IDAT") chunks.push(bytes.subarray(offset + 8, offset + 8 + length));
    offset += length + 12;
  }
  const decoded = inflateSync(Buffer.concat(chunks)), stride = width * channels;
  assert.equal(decoded.length, (stride + 1) * height);
  let previous = Buffer.alloc(stride);
  for (let row = 0; row <= y; row++) {
    const start = row * (stride + 1), filter = decoded[start], current = Buffer.alloc(stride);
    assert.ok(filter <= 4, "PNG row filter is supported.");
    for (let column = 0; column < stride; column++) {
      const left = column >= channels ? current[column - channels] : 0;
      const up = previous[column], upperLeft = column >= channels ? previous[column - channels] : 0;
      const prediction = left + up - upperLeft;
      const distances = [Math.abs(prediction - left), Math.abs(prediction - up), Math.abs(prediction - upperLeft)];
      const paeth = distances[0] <= distances[1] && distances[0] <= distances[2] ? left : distances[1] <= distances[2] ? up : upperLeft;
      const predictor = [0, left, up, Math.floor((left + up) / 2), paeth][filter];
      current[column] = (decoded[start + 1 + column] + predictor) & 255;
    }
    previous = current;
  }
  return [...previous.subarray(x * channels, x * channels + 3)];
}
const nativeSource = `<!doctype html><html><head><meta charset="utf-8"><style>
html,body{margin:0}body{position:relative;min-height:900px;background:#d1fae5;font:24px Arial,sans-serif}h1{margin:0;padding:24px}.tail{position:absolute;bottom:0;left:0;right:0;height:160px;background:#174d35;color:white;padding:24px;box-sizing:border-box}
</style></head><body><h1>Native packaged App</h1><div class="tail">Complete content below the initial viewport</div><script>
if(parent!==window){let escaped=false;try{void parent.document.body;escaped=true}catch{}if(escaped)throw Error("Native App escaped its opaque iframe")}
document.body.style.minHeight="1500px";
fetch(${JSON.stringify(`${tripwireUrl}/native-fetch`)}).catch(()=>{});
try{new WebSocket(${JSON.stringify(tripwireUrl.replace("http:", "ws:") + "/native-socket")})}catch{}
</script></body></html>`;
// Exercise the packaged protocol's native path without importing workspace-only source modules.
const nativeHtml = `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0}iframe{display:block;width:100%;height:844px;border:0}</style></head><body><iframe id="canvas-html-app" sandbox="allow-scripts allow-forms" title="Native packaged App"></iframe><script>(()=>{const frame=document.getElementById("canvas-html-app");frame.addEventListener("load",()=>{frame.dataset.canvasHtmlReady="true"});frame.srcdoc=${JSON.stringify(nativeSource).replaceAll("<", "\\u003c")}})();</script></body></html>`;
const nativeOptions = { renderMode: "html-app", viewportWidth: 390, viewportHeight: 844, pageCount: 1 };
async function firefoxProcesses() {
  const found = [];
  for (const pid of await readdir('/proc')) {
    if (!/^\d+$/.test(pid)) continue;
    try { if ((await readFile(`/proc/${pid}/cmdline`, 'utf8')).includes('/ms-playwright/firefox-')) found.push(pid); } catch { /* process exited */ }
  }
  return found;
}
async function firefoxLeaders() {
  const leaders = [];
  for (const pid of await firefoxProcesses()) {
    try { if ((await readFile(`/proc/${pid}/cmdline`, 'utf8')).includes('--remote-debugging-port')) leaders.push(pid); } catch { /* process exited */ }
  }
  return leaders;
}
async function zombieProcesses() {
  const zombies = [];
  for (const pid of await readdir('/proc')) {
    if (!/^\d+$/.test(pid)) continue;
    try {
      const status = await readFile(`/proc/${pid}/status`, 'utf8');
      if (/^State:\s+Z\b/m.test(status)) zombies.push({ pid, name: /^Name:\s+(.+)$/m.exec(status)?.[1], parent: /^PPid:\s+(\d+)$/m.exec(status)?.[1] });
    } catch { /* process exited */ }
  }
  return zombies;
}
try {
  let ready = false;
  for (let attempt = 0; attempt < 100; attempt++) {
    if (await fetch("http://127.0.0.1:3200/health").then((response) => response.ok).catch(() => false)) { ready = true; break; }
    if (server.exitCode !== null) throw new Error("Packaged Browser Runner exited before smoke verification.");
    await delay(100);
  }
  assert.ok(ready);
  const zombieBaseline = await zombieProcesses();
  assert.deepEqual(zombieBaseline, [], "The packaged smoke must begin with a clean process baseline.");
  const png = await render(html, "png");
  assert.deepEqual(png.subarray(0, 8), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  assert.equal(png.readUInt32BE(16), 649); assert.equal(png.readUInt32BE(20), 753);
  assert.deepEqual(await render(html, "png"), png, "PNG exports must be reproducible.");
  const pdf = await render(html, "pdf");
  assert.deepEqual(await render(html, "pdf"), pdf, "Vector PDF exports must be reproducible.");
  const parsed = await PDFDocument.load(pdf);
  assert.deepEqual(parsed.getPages().map((page) => [page.getWidth(), page.getHeight()]), [[360, 240], [450.75, 270.75]]);
  const nativePng = await render(nativeHtml, "png", 200, undefined, nativeOptions);
  assert.equal(nativePng.readUInt32BE(16), 390);
  assert.equal(nativePng.readUInt32BE(20), 1500, "Native JavaScript must execute before long-page bounds are measured.");
  assert.deepEqual(pngPixel(nativePng, 10, 1490), [23, 77, 53], "Native PNG must paint content below the initial 844-pixel viewport.");
  assert.deepEqual(await render(nativeHtml, "png", 200, undefined, nativeOptions), nativePng, "Native App PNG exports must remain reproducible.");
  const nativePdf = await render(nativeHtml, "pdf", 200, undefined, nativeOptions);
  const nativeParsed = await PDFDocument.load(nativePdf);
  assert.deepEqual(nativeParsed.getPages().map(page => [page.getWidth(), page.getHeight()]), [[292.5, 1125]], "Native PDF must retain the complete long page.");
  assert.notDeepEqual(await render(html.replace(image, "data:image/png;base64,AA=="), "png"), png, "Data images must render.");
  assert.notDeepEqual(await render(html.replace('font-family:SmokeEmbedded,Arial', 'font-family:Arial'), "png"), png, "Embedded data fonts must render.");
  assert.deepEqual(await render(html.replace(`file://${fileImage}`, 'file:///nonexistent-canvas-render.svg'), "png"), png, "Local file images must be blocked.");
  let complete = false;
  let peakRenders = 0;
  const concurrent = Promise.all([render(html, "png"), render(html, "png"), render(html, "png")]).finally(() => { complete = true; });
  while (!complete) { peakRenders = Math.max(peakRenders, (await firefoxLeaders()).length); await delay(20); }
  for (const result of await concurrent) assert.deepEqual(result, png);
  assert.ok(peakRenders > 0 && peakRenders <= 2, "The configured two-render concurrency bound must hold.");
  await render(html.replace('</body>', '<script>new WebSocket("ws://127.0.0.1:1")</script></body>'), "png", 422);
  await render(html.replace('height:361px', 'height:70000px'), "png", 422);
  const controller = new AbortController();
  const cancelled = render(html, "png", 200, controller.signal).then(() => false, () => true);
  for (let attempt = 0; attempt < 150 && (await firefoxProcesses()).length === 0; attempt++) await delay(20);
  controller.abort(); assert.equal(await cancelled, true);
  for (let attempt = 0; attempt < 250 && (await firefoxProcesses()).length > 0; attempt++) await delay(20);
  assert.deepEqual(await firefoxProcesses(), [], "Cancelled render processes must be cleaned up.");
  assert.deepEqual(await render(html, "png"), png, "The render slot must remain usable after cancellation.");
  const { verifyPackagedNativeRenderer } = await import(pathToFileURL(join(process.cwd(), 'dist/native-smoke.js')).href);
  const nativeArtifacts = await verifyPackagedNativeRenderer({ baseUrl: 'http://127.0.0.1:3200', token, tripwireUrl, servicePid: server.pid, engine: 'firefox' });
  assert.equal(outbound, 0, "HTTP and WebSocket page requests must never reach the tripwire.");
  for (let attempt = 0; attempt < 250 && (await zombieProcesses()).length > 0; attempt++) await delay(20);
  const zombiesAfterExports = await zombieProcesses();
  assert.deepEqual(zombiesAfterExports, [], "The image init must reap Firefox descendants after repeated exports and cancellation.");
  await writeFile(join(directory, "smoke.pdf"), pdf);
  console.log(JSON.stringify({ status: "passed", renderer: "canvas-firefox-bidi-renderer@1", png: { width: 649, height: 753, bytes: png.length },
    pdf: { pages: 2, bytes: pdf.length, variedPageSizes: true, fractionalPointSizes: true }, deterministic: true, dataFontsAndImages: true, externalHttpFileAndSocketBlocked: true,
    cancellationCleanup: true, zombieBaseline: zombieBaseline.length, zombiesAfterExports: zombiesAfterExports.length,
    maximumObservedConcurrentRenders: peakRenders, runtimeSandboxVerified: true, nativeArtifacts,
    nativeApp: { width: 390, height: 1500, pngBytes: nativePng.length, pdfBytes: nativePdf.length, javascriptExecuted: true, belowViewportPixelsVerified: true, opaqueFrameVerified: true } }));
} finally {
  server.kill("SIGTERM"); await closed;
  await new Promise((resolve) => tripwire.close(resolve));
  await rm(directory, { recursive: true, force: true });
}
