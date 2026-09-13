import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { PDFDocument } from "pdf-lib";

assert.equal(process.env.BROWSER_RUNNER_UI_ENGINE, "firefox", "The packaged production UI engine must select Firefox.");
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
function request(source, format) { const bytes = Buffer.from(source); return { schemaVersion: 1, renderId: `packaged-ui-${format}`, format, htmlBase64: bytes.toString("base64"), htmlBytes: bytes.length, htmlSha256: hash(bytes), pageCount: 2, viewportWidth: 649, maxOutputBytes: 5_000_000 }; }
async function render(source, format, expectedStatus = 200, signal = AbortSignal.timeout(65_000)) {
  const input = request(source, format);
  const response = await fetch("http://127.0.0.1:3200/v1/ui-renders", { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(input), signal });
  const body = await response.json();
  assert.equal(response.status, expectedStatus, JSON.stringify(body));
  if (expectedStatus !== 200) return;
  const bytes = Buffer.from(body.base64, "base64");
  assert.equal(body.rendererVersion, "canvas-firefox-bidi-renderer@1");
  assert.equal(body.htmlSha256, input.htmlSha256); assert.equal(body.renderId, input.renderId); assert.equal(body.pageCount, 2);
  assert.equal(body.bytes, bytes.length); assert.equal(body.sha256, hash(bytes));
  return bytes;
}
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
  assert.equal(outbound, 0, "HTTP and WebSocket page requests must never reach the tripwire.");
  for (let attempt = 0; attempt < 250 && (await zombieProcesses()).length > 0; attempt++) await delay(20);
  const zombiesAfterExports = await zombieProcesses();
  assert.deepEqual(zombiesAfterExports, [], "The image init must reap Firefox descendants after repeated exports and cancellation.");
  await writeFile(join(directory, "smoke.pdf"), pdf);
  console.log(JSON.stringify({ status: "passed", renderer: "canvas-firefox-bidi-renderer@1", png: { width: 649, height: 753, bytes: png.length },
    pdf: { pages: 2, bytes: pdf.length, variedPageSizes: true, fractionalPointSizes: true }, deterministic: true, dataFontsAndImages: true, externalHttpFileAndSocketBlocked: true,
    cancellationCleanup: true, zombieBaseline: zombieBaseline.length, zombiesAfterExports: zombiesAfterExports.length,
    maximumObservedConcurrentRenders: peakRenders, runtimeSandboxVerified: true }));
} finally {
  server.kill("SIGTERM"); await closed;
  await new Promise((resolve) => tripwire.close(resolve));
  await rm(directory, { recursive: true, force: true });
}
