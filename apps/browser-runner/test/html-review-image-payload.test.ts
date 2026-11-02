import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { OpenAiPrototypeGenerationProvider } from "../../../packages/product-runtime/src/prototype-generation-provider.js";
import { HttpHtmlAppInspector, type HtmlAppInspection } from "../../../packages/product-runtime/src/html-app-inspector.js";
import { htmlAppResponse } from "../../../packages/product-runtime/test/fixtures/html-app.js";
import { htmlDesignBriefFixture } from "../../../packages/product-runtime/test/fixtures/html-design.js";
import { createBrowserRunnerServer } from "../src/server.js";
import { PlaywrightUiRenderer } from "../src/ui-renderer.js";

for (const protocol of ["openai-responses", "openai-chat-completions"] as const) test(`${protocol} preserves real browser evidence while sharing repeated state pixels over HTTP`, { timeout: 90_000 }, async () => {
  const inspections: HtmlAppInspection[] = [];
  const requests: Array<{ format: string; body: Record<string, unknown> }> = [];
  const reviewParts: Array<Array<{ type: string; text?: string; image_url?: string | { url: string } }>> = [];
  const model = createServer((request, response) => {
    void (async () => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      const format = protocol === "openai-responses" ? body.text.format.name : body.response_format.json_schema.name;
      requests.push({ format, body });
      let value: unknown = format === "canvas_html_design_brief" ? htmlDesignBriefFixture() : htmlAppResponse();
      if (format === "canvas_html_visual_review") {
        reviewParts.push(protocol === "openai-responses" ? body.input[0].content : body.messages[1].content);
        value = { approved: true, feedback: "Controlled review response; real browser outcomes are asserted separately.", probes: reviewParts.length === 1 ? [
          { entrypoint: "index.html", width: 390, type: "click", selector: "#book", value: null, key: null, expect: { selector: "#status", state: "text", value: "Booking confirmed locally" } },
          { entrypoint: "index.html", width: 390, type: "click", selector: "#book", value: null, key: null, expect: null },
        ] : [] };
      }
      const text = JSON.stringify(value);
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify(protocol === "openai-responses" ? { output: [{ content: [{ type: "output_text", text }] }] } : { choices: [{ message: { content: text } }] }));
    })().catch(error => { response.statusCode = 500; response.end(String(error)); });
  });
  const app = createBrowserRunnerServer({ token: "review-image-controlled-test-token", renderer: new PlaywrightUiRenderer({ maximumConcurrentRenders: 1 }),
    manager: { async create() { throw new Error("unused"); }, async execute() { throw new Error("unused"); }, async close() { return false; }, async closeAll() {} } });
  try {
    await new Promise<void>(resolve => model.listen(0, "127.0.0.1", resolve));
    const address = model.address(); assert.ok(address && typeof address === "object");
    const runner = await app.listen({ host: "127.0.0.1", port: 0 });
    const inspector = new HttpHtmlAppInspector({ baseUrl: runner, tokenFile: "controlled-test-only", readToken: async () => "review-image-controlled-test-token", timeoutMs: 30_000 });
    const provider = new OpenAiPrototypeGenerationProvider({ baseUrl: `http://127.0.0.1:${address.port}/v1`, model: "controlled-model", protocol, timeoutMs: 30_000,
      htmlAppInspector: { async inspect(input) { const result = await inspector.inspect(input); inspections.push(result); return result; } } });
    const result = await provider.generate({ kind: "web", prototypeId: "image-http", intent: "Build a working local booking prototype", now: "2026-11-03T00:00:00.000Z" });
    assert.equal(result.progress?.warnings?.length ?? 0, 0);
    assert.deepEqual(requests.map(request => request.format), ["canvas_html_design_brief", "canvas_html_app", "canvas_html_visual_review", "canvas_html_visual_review"]);
    assert.deepEqual(inspections.map(inspection => inspection.viewport.width), [1280, 390, 390]);
    const mobile = inspections[2]!;
    assert.deepEqual(mobile.probes.map(probe => probe.status), ["passed", "passed"]);
    assert.equal(mobile.findings.filter(finding => finding.severity === "error").length, 0);
    assert.deepEqual(mobile.screenshots.map(image => image.label), ["initial", "after-probe-1", "after-probes"]);
    assert.notEqual(mobile.screenshots[0]!.base64, mobile.screenshots[1]!.base64, "The primary task changes the real screen");
    assert.equal(mobile.screenshots[1]!.base64, mobile.screenshots[2]!.base64, "Repeating the already-completed action produces identical real pixels");
    const parts = reviewParts[1]!;
    const urls = parts.filter(part => part.type === "input_image" || part.type === "image_url").map(part => typeof part.image_url === "string" ? part.image_url : part.image_url!.url);
    const evidence = [inspections[0]!.screenshots[0]!, ...mobile.screenshots];
    assert.deepEqual(urls, evidence.slice(0, 3).map(image => `data:${image.mediaType};base64,${image.base64}`), "Every distinct screenshot reaches the real model endpoint byte-for-byte");
    assert.equal(parts.filter(part => part.text?.startsWith("Image ")).length, 4);
    assert.match(parts.at(-1)!.text!, /Image 4:.*after-probes.*identical.*Image 3/i);
    assert.match(parts[0]!.text!, /"type":"click".*"status":"passed"/);
    const fullEncodedImageBytes = evidence.reduce((sum, image) => sum + Buffer.byteLength(`data:${image.mediaType};base64,${image.base64}`), 0);
    const sentEncodedImageBytes = urls.reduce((sum, url) => sum + Buffer.byteLength(url), 0);
    assert.equal(fullEncodedImageBytes - sentEncodedImageBytes, Buffer.byteLength(`data:${mobile.screenshots[2]!.mediaType};base64,${mobile.screenshots[2]!.base64}`));
    const output = fileURLToPath(new URL(`../../../output/review-image-payload-http/${protocol}/`, import.meta.url));
    await mkdir(output, { recursive: true });
    for (const [index, screenshot] of evidence.entries()) await writeFile(`${output}/${index}-${screenshot.label}.png`, Buffer.from(screenshot.base64, "base64"));
    await writeFile(`${output}/result.json`, JSON.stringify({ status: "passed", scope: "Actual model HTTP and authenticated renderer HTTP/Chromium; deterministic model responses, no inference or human acceptance.",
      fullEncodedImageBytes, sentEncodedImageBytes, omittedDuplicateBytes: fullEncodedImageBytes - sentEncodedImageBytes,
      requests, inspections }, null, 2));
  } finally { await Promise.all([app.close(), new Promise<void>((resolve, reject) => model.close(error => error ? reject(error) : resolve()))]); }
});
