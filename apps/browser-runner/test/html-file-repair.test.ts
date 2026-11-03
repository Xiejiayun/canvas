import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { OpenAiPrototypeGenerationProvider, type PrototypeGenerationCheckpoint } from "../../../packages/product-runtime/src/prototype-generation-provider.js";
import { HttpHtmlAppInspector, type HtmlAppInspection } from "../../../packages/product-runtime/src/html-app-inspector.js";
import { htmlAppSourceHash } from "../../../packages/product-runtime/src/html-app-quality.js";
import { htmlAppResponse } from "../../../packages/product-runtime/test/fixtures/html-app.js";
import { htmlDesignBriefFixture } from "../../../packages/product-runtime/test/fixtures/html-design.js";
import { createBrowserRunnerServer } from "../src/server.js";
import { PlaywrightUiRenderer } from "../src/ui-renderer.js";

for (const protocol of ["openai-responses", "openai-chat-completions"] as const) test(`${protocol} repairs CSS over model HTTP and rechecks the full App through authenticated Chromium inspection`, { timeout: 90_000 }, async () => {
  const inspections: HtmlAppInspection[] = [];
  const requests: Array<{ format: string; body: Record<string, unknown> }> = [];
  const checkpoints: PrototypeGenerationCheckpoint[] = [];
  const original = htmlAppResponse();
  const css = { ...original.files[1]!, content: `${original.files[1]!.content}\nh1 { font-size: clamp(2rem, 4vw, 3.5rem); }` };
  let reviews = 0;
  let repairResponse: unknown;
  const model = createServer((request, response) => {
    void (async () => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      const format = protocol === "openai-responses" ? body.text.format : body.response_format.json_schema;
      requests.push({ format: format.name, body });
      let value: unknown = original;
      if (format.name === "canvas_html_design_brief") value = htmlDesignBriefFixture();
      else if (format.name === "canvas_html_file_repair") {
        value = { ...original, baseSourceHash: format.schema.properties.baseSourceHash.enum[0], files: [css], deletedPaths: [] };
        repairResponse = value;
      } else if (format.name === "canvas_html_visual_review") {
        reviews++;
        value = { approved: reviews > 1, feedback: reviews === 1 ? "Controlled review: increase heading size." : "Controlled review: verify the local booking outcome.", probes: reviews === 2
          ? [{ entrypoint: "index.html", width: 390, type: "click", selector: "#book", value: null, key: null, expect: { selector: "#status", state: "text", value: "Booking confirmed locally" } },
            { entrypoint: "index.html", width: 390, type: "click", selector: "#book", value: null, key: null, expect: null }] : [] };
      }
      const text = JSON.stringify(value);
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify(protocol === "openai-responses" ? { output: [{ content: [{ type: "output_text", text }] }] } : { choices: [{ message: { content: text } }] }));
    })().catch(error => { response.statusCode = 500; response.end(String(error)); });
  });
  const app = createBrowserRunnerServer({ token: "file-repair-controlled-test-token", renderer: new PlaywrightUiRenderer({ maximumConcurrentRenders: 1 }),
    manager: { async create() { throw new Error("unused"); }, async execute() { throw new Error("unused"); }, async close() { return false; }, async closeAll() {} } });
  try {
    await new Promise<void>(resolve => model.listen(0, "127.0.0.1", resolve));
    const address = model.address(); assert.ok(address && typeof address === "object");
    const runner = await app.listen({ host: "127.0.0.1", port: 0 });
    const inspector = new HttpHtmlAppInspector({ baseUrl: runner, tokenFile: "controlled-test-only", readToken: async () => "file-repair-controlled-test-token", timeoutMs: 30_000 });
    const provider = new OpenAiPrototypeGenerationProvider({ baseUrl: `http://127.0.0.1:${address.port}/v1`, model: "controlled-model", protocol, timeoutMs: 30_000,
      htmlAppInspector: { async inspect(input) { const result = await inspector.inspect(input); inspections.push(result); return result; } } });
    const result = await provider.generate({ kind: "web", prototypeId: "file-repair-http", intent: "Build a working local booking prototype", now: "2026-11-03T00:00:00.000Z",
      onCheckpoint: async checkpoint => { checkpoints.push(structuredClone(checkpoint)); } });
    assert.deepEqual(result.progress?.warnings ?? [], []);
    assert.deepEqual(requests.map(request => request.format), ["canvas_html_design_brief", "canvas_html_app", "canvas_html_visual_review", "canvas_html_file_repair", "canvas_html_visual_review", "canvas_html_visual_review"]);
    assert.deepEqual(inspections.map(inspection => inspection.viewport.width), [1280, 390, 1280, 390, 390]);
    assert.ok(inspections.every(inspection => inspection.findings.every(finding => finding.severity !== "error")), JSON.stringify(inspections.map(inspection => inspection.findings)));
    assert.notEqual(inspections[0]!.htmlContentHash, inspections[2]!.htmlContentHash);
    assert.equal(inspections[2]!.htmlContentHash, inspections[4]!.htmlContentHash);
    assert.deepEqual(inspections.at(-1)!.probes.map(probe => probe.status), ["passed", "passed"]);
    assert.ok(inspections.at(-1)!.probes[0]!.expect);
    assert.equal(result.document.kind, "html");
    if (result.document.kind !== "html") throw new Error("Expected HTML");
    assert.deepEqual(result.document.files.find(file => file.path === "styles.css"), css);
    for (const path of ["index.html", "app.js"]) assert.deepEqual(result.document.files.find(file => file.path === path), original.files.find(file => file.path === path));
    const saved = checkpoints.find(checkpoint => checkpoint.document?.kind === "html")!.document!;
    assert.equal(saved.kind, "html");
    if (saved.kind !== "html") throw new Error("Expected saved HTML");
    assert.equal((repairResponse as { baseSourceHash: string }).baseSourceHash, htmlAppSourceHash(saved));
    assert.deepEqual((repairResponse as { files: unknown[] }).files, [css]);
    assert.deepEqual(checkpoints.at(-1)?.completedDocument, result.document);
    const last = requests.at(-1)!.body;
    type ReviewPart = { type: string; text?: string; image_url?: string | { url: string } };
    const reviewContent = protocol === "openai-responses" ? (last["input"] as Array<{ content: ReviewPart[] }>)[0]!.content
      : (last["messages"] as Array<{ content: ReviewPart[] }>)[1]!.content;
    assert.ok(reviewContent.some(part => part.text?.includes(JSON.stringify(original.files[2]))), "The review receives the retained JavaScript source.");
    const mobile = inspections.at(-1)!;
    assert.notEqual(mobile.screenshots[0]!.base64, mobile.screenshots[1]!.base64);
    assert.equal(mobile.screenshots[1]!.base64, mobile.screenshots[2]!.base64);
    const imageUrls = reviewContent.filter(part => part.type === "input_image" || part.type === "image_url").map(part => typeof part.image_url === "string" ? part.image_url : part.image_url!.url);
    assert.deepEqual(imageUrls, [inspections[2]!.screenshots[0]!, ...mobile.screenshots.slice(0, 2)].map(image => `data:${image.mediaType};base64,${image.base64}`));
    assert.equal(reviewContent.filter(part => part.text?.startsWith("Image ")).length, 4);
    assert.match(reviewContent.at(-1)!.text!, /Image 4:.*after-probes.*identical.*Image 3/i);
    const fullResponseBytes = Buffer.byteLength(JSON.stringify({ ...original, files: original.files.map(file => file.path === css.path ? css : file) }));
    const repairResponseBytes = Buffer.byteLength(JSON.stringify(repairResponse));
    assert.ok(repairResponseBytes < fullResponseBytes);
    const output = fileURLToPath(new URL(`../../../output/html-file-repair-http/${protocol}/`, import.meta.url));
    await mkdir(output, { recursive: true });
    for (const [run, inspection] of inspections.entries()) for (const [index, screenshot] of inspection.screenshots.entries()) await writeFile(`${output}/${run}-${index}-${screenshot.label}.png`, Buffer.from(screenshot.base64, "base64"));
    await writeFile(`${output}/result.json`, JSON.stringify({ status: "passed", scope: "Actual model HTTP and authenticated renderer HTTP/Chromium; deterministic model responses, no inference or human acceptance.",
      fullResponseBytes, repairResponseBytes, repairResponse, requests, checkpoints, inspections, result }, null, 2));
  } finally { await Promise.all([app.close(), new Promise<void>((resolve, reject) => model.close(error => error ? reject(error) : resolve()))]); }
});
