import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { generationImageAssetPath, parsePrototypeGenerationImages, parsePrototypeGenerationImageReferences, type PrototypeGenerationImage } from "../src/generation-images.js";
import { OpenAiPrototypeGenerationProvider, buildDocument, prototypeGenerationRequest } from "../src/prototype-generation-provider.js";
import { prepareToolWorkspace } from "../src/copilot-tool-workspace.js";
import { htmlAppResponse } from "./fixtures/html-app.js";
import { htmlDesignBriefFixture, isHtmlDesignRequest } from "./fixtures/html-design.js";

const image: PrototypeGenerationImage = { revisionId: "photo-1", name: "Portrait", role: "asset", mediaType: "image/png", width: 1, height: 1,
  base64: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=" };
const input = { kind: "web" as const, prototypeId: "photos", intent: "Use the supplied photograph in a finished page", now: "2026-09-14T00:00:00.000Z" };

test("generation image boundaries verify bytes, dimensions, MIME, duplicate pins and closed metadata", () => {
  assert.deepEqual(parsePrototypeGenerationImages([image]), [image]);
  assert.throws(() => parsePrototypeGenerationImages([{ ...image, mediaType: "image/jpeg" }]), /media type/);
  assert.throws(() => parsePrototypeGenerationImages([{ ...image, width: 10 }]), /dimensions/);
  assert.throws(() => parsePrototypeGenerationImages([{ ...image, base64: "bad" }]), /PNG, JPEG/);
  assert.throws(() => parsePrototypeGenerationImages([image, image]), /only once/);
  assert.throws(() => parsePrototypeGenerationImageReferences([{ revisionId: "photo", name: "Photo", role: "asset", base64: image.base64 }]), /unsupported/);
  assert.deepEqual(parsePrototypeGenerationImageReferences(undefined), []);
});

test("actual image assets become canonical source while reference screenshots are never pasted as the product", async (context) => {
  const source = htmlAppResponse(), path = generationImageAssetPath(image);
  source.files[0]!.content = source.files[0]!.content.replace("</main>", `<img src="${path}" alt="A supplied portrait"></main>`);
  const document = buildDocument(source, { ...input, referenceImages: [image] });
  assert.equal(document.kind, "html");
  if (document.kind !== "html") throw new Error("Expected HTML");
  assert.ok(document.files.find(file => file.path === path)?.content.includes(`data:image/png;base64,${image.base64}`));
  const replaced = buildDocument({ ...source, files: [...source.files, { path, content: '<svg xmlns="http://www.w3.org/2000/svg"><text>placeholder</text></svg>' }] }, { ...input, referenceImages: [image] });
  assert.ok(replaced.kind === "html" && replaced.files.find(file => file.path === path)?.content.includes(image.base64), "The supplied image remains authoritative even if the model fabricates a same-named file");
  assert.throws(() => buildDocument(source, { ...input, referenceImages: [{ ...image, role: "reference" }] }), /missing local file/);
  const prompt = prototypeGenerationRequest({ ...input, referenceImages: [image], referenceDocuments: [{ name: "Existing App", document }] });
  assert.ok(prompt.includes(path)); assert.ok(!prompt.includes(image.base64));
  const edited = { ...document, files: document.files.filter(file => !file.path.startsWith("canvas-assets/")) };
  edited.files = edited.files.map(file => ({ ...file, content: file.content.replace("Time for something new", "A better day") }));
  const preserved = buildDocument(edited, { ...input, artifactEdit: { document, scope: "prototype", semanticObjectIds: [] } });
  assert.deepEqual(preserved.kind === "html" ? preserved.files.find(file => file.path === path) : undefined, document.files.find(file => file.path === path));
  const directory = await mkdtemp(join(tmpdir(), "canvas-image-context-")); context.after(() => rm(directory, { recursive: true, force: true }));
  await prepareToolWorkspace(directory, join(directory, "skills"), { ...input, artifactEdit: { document, scope: "prototype", semanticObjectIds: [] }, referenceDocuments: [{ name: "Reference", document }] });
  assert.ok(!(await readFile(join(directory, "artifact.json"), "utf8")).includes(image.base64));
  assert.ok(!(await readFile(join(directory, "references/1.json"), "utf8")).includes(image.base64));
  assert.ok((await readFile(join(directory, "app", path), "utf8")).includes(image.base64));
});

for (const protocol of ["openai-responses", "openai-chat-completions"] as const) test(`${protocol} receives a real reference image on its first model request`, async () => {
  const bodies: Record<string, unknown>[] = [];
  const provider = new OpenAiPrototypeGenerationProvider({ protocol, baseUrl: "http://model.test/v1", model: "test", timeoutMs: 1000,
    fetchImpl: async (_url, init) => { const body = JSON.parse(String(init?.body)) as Record<string, unknown>; bodies.push(body); const text = JSON.stringify(isHtmlDesignRequest(body) ? htmlDesignBriefFixture() : htmlAppResponse());
      return Response.json(protocol === "openai-responses" ? { output: [{ content: [{ type: "output_text", text }] }] } : { choices: [{ message: { content: text } }] }); },
  });
  await provider.generate({ ...input, referenceImages: [{ ...image, role: "reference" }] });
  assert.equal(bodies.length, 2);
  assert.ok(isHtmlDesignRequest(bodies[0]!));
  for (const body of bodies) {
    const encoded = JSON.stringify(protocol === "openai-responses" ? body["input"] : body["messages"]);
    assert.ok(encoded.includes(`data:image/png;base64,${image.base64}`));
    assert.match(encoded, /DESIGN REFERENCE/);
  }
});
