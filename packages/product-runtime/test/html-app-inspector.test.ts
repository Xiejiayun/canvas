import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import type { HtmlAppInspection } from "@societas/browser-protocol";

import { HttpHtmlAppInspector } from "../src/html-app-inspector.js";

const hash = (bytes: Buffer | string) => `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
const html = "<!doctype html><html></html>";
const input = { inspectionId: "inspect-1", html, htmlContentHash: hash(html), viewport: { width: 390, height: 844 } };

function inspection(): HtmlAppInspection {
  const png = Buffer.alloc(24);
  Buffer.from([137,80,78,71,13,10,26,10]).copy(png);
  png.writeUInt32BE(390,16); png.writeUInt32BE(844,20);
  return { schemaVersion: 1, inspectionId: input.inspectionId, htmlContentHash: input.htmlContentHash, viewport: input.viewport,
    screenshots: [{ label: "initial", mediaType: "image/png", base64: png.toString("base64"), bytes: png.length, sha256: hash(png), ...input.viewport }],
    interactiveControls: 0, findings: [], probes: [], rendererVersion: "test-inspector@1" };
}

test("HTML inspector sends authenticated canonical source and verifies returned screenshot provenance", async () => {
  let result = inspection();
  const inspector = new HttpHtmlAppInspector({ baseUrl: "http://127.0.0.1:3200/", tokenFile: "runner.token", timeoutMs: 10_000,
    readToken: async () => "runner-token-with-24-characters", fetchImpl: (async (url, init) => {
      assert.equal(String(url), "http://127.0.0.1:3200/v1/html-app-inspections");
      assert.equal(new Headers(init?.headers).get("authorization"), "Bearer runner-token-with-24-characters");
      const request = JSON.parse(String(init?.body));
      assert.equal(Buffer.from(request.htmlBase64, "base64").toString(), html);
      assert.equal(request.htmlContentHash, input.htmlContentHash);
      assert.deepEqual(request.viewport, input.viewport);
      return Response.json(result);
    }) as typeof fetch });
  assert.deepEqual(await inspector.inspect(input), result);
  result = { ...inspection(), htmlContentHash: hash("different source") };
  await assert.rejects(inspector.inspect(input), /provenance/u);
  result = { ...inspection(), interactiveControls: -1 };
  await assert.rejects(inspector.inspect(input), /interactiveControls/u);
  result = inspection(); result.screenshots[0]!.sha256 = hash("wrong image");
  await assert.rejects(inspector.inspect(input), /invalid PNG/u);
  result = inspection(); const bytes = Buffer.from(result.screenshots[0]!.base64, "base64"); bytes.writeUInt32BE(391,16);
  result.screenshots[0]!.base64 = bytes.toString("base64"); result.screenshots[0]!.sha256 = hash(bytes);
  await assert.rejects(inspector.inspect(input), /dimensions/u);
});

test("HTML inspector rejects drift before fetch and bounded response overflow", async () => {
  let calls = 0;
  const inspector = new HttpHtmlAppInspector({ baseUrl: "http://127.0.0.1:3200", tokenFile: "runner.token", timeoutMs: 10_000,
    readToken: async () => "runner-token-with-24-characters", fetchImpl: (async () => {
      calls += 1;
      return new Response("oversized", { headers: { "content-length": "11000001" } });
    }) as typeof fetch });
  await assert.rejects(inspector.inspect({ ...input, html: "changed" }), /source bytes or digest/u);
  assert.equal(calls, 0);
  await assert.rejects(inspector.inspect(input), /too large/u);
});

test("HTML inspector binds the runner's verified expectation to the requested outcome", async () => {
  const expect = { selector: "#confirmation", state: "text" as const, value: "Saved" };
  const result = inspection();
  result.screenshots.push({ ...result.screenshots[0]!, label: "after-probes" });
  result.probes = [{ type: "click", selector: "#save", expect, status: "passed" }];
  const inspector = new HttpHtmlAppInspector({ baseUrl: "http://runner.test", tokenFile: "runner.token", timeoutMs: 10_000,
    readToken: async () => "runner-token-with-24-characters", fetchImpl: async (_url, init) => {
      assert.deepEqual(JSON.parse(String(init?.body)).probes[0].expect, expect);
      return Response.json(result);
    } });
  const request = { ...input, probes: [{ type: "click" as const, selector: "#save", expect }] };
  await inspector.inspect(request);
  delete result.probes[0]!.expect;
  await assert.rejects(inspector.inspect(request), /provenance/, "An older runner cannot report action-only success for an outcome assertion.");
  result.probes[0]!.expect = { selector: "#confirmation", state: "text", value: "Unrelated" };
  await assert.rejects(inspector.inspect(request), /provenance/);
});
