import assert from "node:assert/strict";
import test from "node:test";
import { OpenAiPrototypeGenerationProvider, type PrototypeGenerationCheckpoint } from "../src/prototype-generation-provider.js";
import { htmlAppResponse, htmlAppDocument } from "./fixtures/html-app.js";
import { htmlDesignBriefFixture } from "./fixtures/html-design.js";
import { htmlInspectorFixture } from "./fixtures/html-inspector.js";
import { htmlAppSourceHash } from "../src/html-app-quality.js";

const protocols = ["openai-responses", "openai-chat-completions"] as const;
type Protocol = typeof protocols[number];
function response(protocol: Protocol, value: unknown) {
  const text = JSON.stringify(value);
  return Response.json(protocol === "openai-responses" ? { output: [{ content: [{ type: "output_text", text }] }] } : { choices: [{ message: { content: text } }] });
}

for (const protocol of ["openai-responses", "openai-chat-completions"] as const) for (const editing of [false, true]) test(`${protocol} repairs ${editing ? "an edited" : "a new"} App without repeating unchanged files and reviews complete source`, async () => {
  const base = { ...htmlAppDocument("css-repair"), sourceFiles: [{ path: "notes.md", content: "Keep these separate handoff notes.\n" }] };
  const original = editing ? { ...base, name: "Updated community sessions" } : htmlAppResponse();
  const css = { ...original.files[1]!, content: `${original.files[1]!.content}\nh1 { font-size: 3rem; }` };
  const requests: Array<{ name: string; prompt: string; schema: unknown }> = [];
  const emitted: unknown[] = [];
  const checkpoints: PrototypeGenerationCheckpoint[] = [];
  let sources = 0, reviews = 0;
  const provider = new OpenAiPrototypeGenerationProvider({ baseUrl: "http://model.test/v1", model: "controlled-model", protocol, timeoutMs: 1000,
    htmlAppInspector: htmlInspectorFixture(),
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      const format = protocol === "openai-responses" ? body.text.format : body.response_format.json_schema;
      const content = protocol === "openai-responses" ? body.input : body.messages[1].content;
      const parts = protocol === "openai-responses" && Array.isArray(content) ? content[0]?.content : content;
      const prompt = typeof content === "string" ? content : parts.find((part: { text?: string }) => typeof part.text === "string").text;
      requests.push({ name: format.name, prompt, schema: format.schema });
      let value: unknown;
      if (format.name === "canvas_html_design_brief") value = htmlDesignBriefFixture();
      else if (format.name === "canvas_html_visual_review") {
        reviews++;
        value = { approved: reviews > 1, feedback: reviews === 1 ? "Increase the heading scale." : "Controlled review: the saved booking result is correct.", probes: reviews === 2
          ? [{ entrypoint: "index.html", width: 390, type: "click", selector: "#book", value: null, key: null, expect: { selector: "#status", state: "text", value: "Booking confirmed locally" } }] : [] };
      } else {
        sources++;
        value = sources === 1 ? original : { name: original.name, preset: original.preset, defaultViewport: original.defaultViewport, entrypoint: original.entrypoint,
          baseSourceHash: format.schema.properties.baseSourceHash?.enum?.[0] ?? "missing-base", files: [css], deletedPaths: [] };
        emitted.push(value);
      }
      const text = JSON.stringify(value);
      return Response.json(protocol === "openai-responses" ? { output: [{ content: [{ type: "output_text", text }] }] } : { choices: [{ message: { content: text } }] });
    },
  });
  const result = await provider.generate({ kind: "web", prototypeId: "css-repair", intent: "Build a working local booking prototype", now: "2026-11-03T00:00:00.000Z",
    ...(editing ? { artifactEdit: { document: base, scope: "prototype" as const, semanticObjectIds: [] } } : {}),
    onCheckpoint: async checkpoint => { checkpoints.push(structuredClone(checkpoint)); } });
  assert.deepEqual(requests.map(request => request.name), ["canvas_html_design_brief", "canvas_html_app", "canvas_html_visual_review", "canvas_html_file_repair", "canvas_html_visual_review", "canvas_html_visual_review"]);
  assert.equal(sources, 2); assert.equal(reviews, 3);
  assert.equal(result.document.kind, "html");
  if (result.document.kind !== "html") throw new Error("Expected HTML");
  assert.deepEqual(result.document.files.find(file => file.path === "index.html"), original.files[0]);
  assert.deepEqual(result.document.files.find(file => file.path === "app.js"), original.files[2]);
  assert.deepEqual(result.document.files.find(file => file.path === "styles.css"), css);
  assert.deepEqual((emitted[1] as { files: unknown[] }).files, [css]);
  const finalReview = requests.at(-1)!;
  assert.ok(finalReview.prompt.includes(JSON.stringify(original.files[2])), "Review receives the complete reconstructed JavaScript, not a CSS-only delta.");
  assert.equal(result.document.prototypeId, "css-repair");
  if (editing) {
    assert.equal(result.document.createdAt, base.createdAt);
    assert.deepEqual(result.document.sourceFiles, base.sourceFiles);
    assert.ok(!requests.find(request => request.name === "canvas_html_file_repair")!.prompt.includes(base.sourceFiles[0]!.content));
  }
  assert.ok(checkpoints.some(checkpoint => checkpoint.document?.kind === "html" && checkpoint.document.files.some(file => file.path === "app.js")));
  assert.deepEqual(checkpoints.at(-1)?.completedDocument, result.document);
  assert.equal(result.progress?.warnings?.length ?? 0, 0);
});

for (const protocol of protocols) for (const failure of ["stale", "unchanged", "dependency"] as const) test(`${protocol} rejects ${failure} repairs before publishing and retains the last draft after bounded retries`, async () => {
  const original = htmlAppResponse();
  const checkpoints: PrototypeGenerationCheckpoint[] = [];
  const previews: PrototypeGenerationCheckpoint["progress"]["pagePreview"][] = [];
  const hashes: string[] = [];
  let sources = 0, reviews = 0;
  const provider = new OpenAiPrototypeGenerationProvider({ baseUrl: "http://model.test/v1", model: "controlled-model", protocol, timeoutMs: 1000,
    htmlAppInspector: htmlInspectorFixture(),
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      const format = protocol === "openai-responses" ? body.text.format : body.response_format.json_schema;
      if (format.name === "canvas_html_design_brief") return response(protocol, htmlDesignBriefFixture());
      if (format.name === "canvas_html_visual_review") { reviews++; return response(protocol, { approved: false, feedback: "Increase heading size.", probes: [] }); }
      if (++sources === 1) return response(protocol, original);
      const hash: string = format.schema.properties.baseSourceHash.enum[0];
      hashes.push(hash);
      return response(protocol, { ...original, baseSourceHash: failure === "stale" ? `sha256:${"0".repeat(64)}` : hash, files: [], deletedPaths: failure === "dependency" ? ["app.js"] : [] });
    },
  });
  const result = await provider.generate({ kind: "web", prototypeId: "rejected-repair", intent: "Build a working local booking prototype", now: "2026-11-03T00:00:00.000Z",
    onCheckpoint: async checkpoint => { checkpoints.push(structuredClone(checkpoint)); }, onProgress: update => { if (update.pagePreview !== undefined) previews.push(update.pagePreview); } });
  assert.equal(sources, 4); assert.equal(reviews, 1);
  assert.equal(hashes.length, 3); assert.equal(new Set(hashes).size, 1);
  assert.equal(previews.length, 1, "Rejected repairs must never appear in the visible saved preview.");
  assert.equal(result.document.kind, "html");
  if (result.document.kind !== "html") throw new Error("Expected HTML");
  assert.equal(htmlAppSourceHash(result.document), hashes[0]);
  assert.deepEqual(result.document.files.filter(file => original.files.some(source => source.path === file.path)), original.files);
  assert.ok(checkpoints.filter(checkpoint => checkpoint.document !== undefined).every(checkpoint => JSON.stringify(checkpoint.document) === JSON.stringify(result.document)));
  assert.deepEqual(checkpoints.at(-1)?.completedDocument, result.document);
  assert.equal(result.progress?.steps.find(step => step.id === "review")?.status, "skipped");
  assert.ok(result.progress?.warnings?.some(warning => warning.code === "generation_visual_review_failed"));
});

for (const protocol of protocols) test(`${protocol} advances the repair base only after a validated save and materializes new managed assets`, async () => {
  const original = htmlAppResponse();
  const css = { ...original.files[1]!, content: `${original.files[1]!.content}\nh1 { font-size: 3rem; }` };
  const html = { ...original.files[0]!, content: original.files[0]!.content.replace("<h1>", '<img src="canvas-assets/icons/search.svg" alt=""><h1>') };
  const hashes: string[] = [];
  const previews: PrototypeGenerationCheckpoint["progress"]["pagePreview"][] = [];
  const repairPrompts: string[] = [];
  let sources = 0, reviews = 0;
  const provider = new OpenAiPrototypeGenerationProvider({ baseUrl: "http://model.test/v1", model: "controlled-model", protocol, timeoutMs: 1000,
    htmlAppInspector: htmlInspectorFixture(),
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      const format = protocol === "openai-responses" ? body.text.format : body.response_format.json_schema;
      if (format.name === "canvas_html_design_brief") return response(protocol, htmlDesignBriefFixture());
      if (format.name === "canvas_html_visual_review") {
        reviews++;
        return response(protocol, { approved: reviews >= 3, feedback: reviews < 3 ? "Improve the heading and add a search icon." : "Controlled fixture accepted.", probes: reviews === 3
          ? [{ entrypoint: "index.html", width: 390, type: "click", selector: "#book", value: null, key: null, expect: { selector: "#status", state: "text", value: "Booking confirmed locally" } }] : [] });
      }
      if (++sources === 1) return response(protocol, original);
      const hash: string = format.schema.properties.baseSourceHash.enum[0];
      hashes.push(hash);
      repairPrompts.push(JSON.stringify(body));
      return response(protocol, { ...original, baseSourceHash: sources === 3 ? hashes[0] : hash, files: [sources === 2 ? css : html], deletedPaths: [] });
    },
  });
  const result = await provider.generate({ kind: "web", prototypeId: "advancing-repair", intent: "Build a working local booking prototype", now: "2026-11-03T00:00:00.000Z",
    onProgress: update => { if (update.pagePreview !== undefined) previews.push(update.pagePreview); } });
  assert.equal(sources, 4); assert.equal(reviews, 4);
  assert.equal(previews.length, 3, "The stale third attempt must not replace the second saved candidate.");
  assert.notEqual(hashes[0], hashes[1]); assert.equal(hashes[1], hashes[2]);
  assert.ok(repairPrompts[2]!.includes("Improve the heading and add a search icon."), "A rejected repair must retain the rendered findings on retry.");
  assert.ok(repairPrompts[2]!.includes("does not match the saved source hash"));
  assert.equal(result.document.kind, "html");
  if (result.document.kind !== "html") throw new Error("Expected HTML");
  assert.deepEqual(result.document.files.find(file => file.path === "styles.css"), css);
  assert.deepEqual(result.document.files.find(file => file.path === "index.html"), html);
  assert.deepEqual(result.document.files.find(file => file.path === "app.js"), original.files[2]);
  assert.ok(result.document.files.some(file => file.path === "canvas-assets/icons/search.svg"));
  assert.deepEqual(result.progress?.warnings ?? [], []);
});
