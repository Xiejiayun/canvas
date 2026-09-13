import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

// Run inside the packaged image with --network none and its normal non-root user.
const directory = await mkdtemp(join(tmpdir(), "canvas-diagram-smoke-"));
const token = randomUUID();
const tokenFile = join(directory, "token");
await writeFile(tokenFile, token, { mode: 0o600 });
const server = spawn(process.execPath, ["dist/index.js"], { stdio: "ignore", env: {
  ...process.env, BROWSER_RUNNER_TOKEN_FILE: tokenFile, HOST: "127.0.0.1", PORT: "3200", NODE_ENV: "production",
} });
const closed = new Promise((resolve) => server.once("close", resolve));
const hash = (bytes) => `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180" viewBox="0 0 320 180"><defs><marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="#475569"/></marker></defs><rect x="0" y="0" width="320" height="180" fill="#ffffff"/><text x="20" y="40" font-family="WenQuanYi Zen Hei,Arial,sans-serif" font-size="20" fill="#172033">浏览器</text><path d="M 20 80 H 260" fill="none" stroke="#475569" stroke-width="2" marker-end="url(#arrow)"/></svg>';
async function render(source, expectedStatus = 200) {
  const input = Buffer.from(source);
  const request = { schemaVersion: 1, renderId: "packaged-diagram-smoke", svgBase64: input.toString("base64"), svgBytes: input.length,
    svgSha256: hash(input), widthPx: 320, heightPx: 180, maxOutputBytes: 100_000 };
  const response = await fetch("http://127.0.0.1:3200/v1/diagram-renders", {
    method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(request), signal: AbortSignal.timeout(20_000),
  });
  const body = await response.json();
  assert.equal(response.status, expectedStatus, JSON.stringify(body));
  if (expectedStatus !== 200) return;
  const png = Buffer.from(body.base64, "base64");
  assert.equal(body.renderId, request.renderId);
  assert.equal(body.svgSha256, request.svgSha256);
  assert.equal(body.rendererVersion, "canvas-librsvg-renderer@1");
  assert.equal(body.mediaType, "image/png");
  assert.equal(body.sha256, hash(png));
  assert.equal(body.bytes, png.length);
  assert.deepEqual(png.subarray(0, 8), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  assert.equal(png.readUInt32BE(16), 320);
  assert.equal(png.readUInt32BE(20), 180);
  return png;
}
try {
  let ready = false;
  for (let attempt = 0; attempt < 100; attempt++) {
    if (await fetch("http://127.0.0.1:3200/health").then((response) => response.ok).catch(() => false)) { ready = true; break; }
    if (server.exitCode !== null) throw new Error("Packaged Browser Runner exited before smoke verification.");
    await delay(100);
  }
  assert.ok(ready, "Packaged Browser Runner must start.");
  assert.equal((await fetch("http://127.0.0.1:3200/v1/diagram-renders", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).status, 401);
  const original = await render(svg);
  assert.notDeepEqual(await render(svg.replace("浏览器", "数据库")), original, "Chinese glyphs must be distinct.");
  assert.notDeepEqual(await render(svg.replace('marker-end="url(#arrow)"', "")), original, "The arrow must be rendered.");
  for (const active of ['<image href="file:///etc/passwd"/>', '<script>alert(1)</script>', '<foreignObject/>', '<!DOCTYPE svg>']) await render(svg.replace('</svg>', `${active}</svg>`), 422);
  console.log(JSON.stringify({ status: "passed", renderer: "canvas-librsvg-renderer@1", widthPx: 320, heightPx: 180,
    authenticatedHttp: true, chineseGlyphsDistinct: true, arrowsRendered: true, externalContentRejected: true }));
} finally {
  server.kill("SIGTERM");
  await closed;
  await rm(directory, { recursive: true, force: true });
}
